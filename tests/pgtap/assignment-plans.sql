BEGIN;
SELECT
  plan (14);
-- The assignment and the step read the indexes that were built for them, with no rows removed
-- (RFC 0035). The seed: one busy group with 95 % of the table, 18,000 assigned rows, 2,000
-- rows due tomorrow, then 5 rows whose due time has passed, and no waiting row. Nine quiet
-- groups with assigned, waiting and due rows. One late group with waiting rows, half of them
-- past their deadline. Triggers are skipped, so the seed does not depend on the projections.
SET LOCAL session_replication_role = REPLICA;
WITH seed AS
(
  SELECT
    'qa-plans-busy' AS consumer_group_name,
    n,
    '00000000-0000-0000-0000-0000000000f1'::UUID AS consumer_id,
    '2026-11-29 11:00Z'::TIMESTAMPTZ AS assigned,
    NULL::TIMESTAMPTZ AS due,
    NULL::TIMESTAMPTZ AS deadline
  FROM
    pg_catalog.generate_series(1, 18000) AS n
  UNION ALL
  SELECT
    'qa-plans-busy',
    n,
    NULL,
    NULL,
    '2026-11-30 12:00Z',
    NULL
  FROM
    pg_catalog.generate_series(18001, 20000) AS n
  UNION ALL
  SELECT
    'qa-plans-busy',
    n,
    NULL,
    NULL,
    '2026-11-29 11:59Z',
    NULL
  FROM
    pg_catalog.generate_series(20001, 20005) AS n
  UNION ALL
  SELECT
    'qa-plans-quiet-' || (n % 9),
    n,
    CASE WHEN n % 10 < 8 THEN
      '00000000-0000-0000-0000-0000000000f2'::UUID
    END,
    CASE WHEN n % 10 < 8 THEN
      '2026-11-29 11:00Z'::TIMESTAMPTZ
    END,
    CASE WHEN n % 10 = 9 THEN
      '2026-11-29 11:59Z'::TIMESTAMPTZ
    END,
    NULL
  FROM
    pg_catalog.generate_series(30001, 31000) AS n
  UNION ALL
  -- The late group's first row (40001) is before its deadline on purpose, so a waiting query
  -- stops at once, and the assertion checks the index, not the deadline filter.
  SELECT
    'qa-plans-late',
    n,
    NULL,
    NULL,
    NULL,
    CASE WHEN n % 2 = 0 THEN
      '2026-11-29 11:00Z'::TIMESTAMPTZ
    ELSE
      'infinity'
    END
  FROM
    pg_catalog.generate_series(40001, 40100) AS n
)
  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_due_queued_event, consumer_deadline_queued_event)
  SELECT
    s.consumer_group_name,
    ('00000000-0000-7000-8000-' || pg_catalog.lpad(pg_catalog.to_hex(s.n), 12, '0'))::UUID,
    'qa-plans',
    s.consumer_id,
    s.assigned,
    s.due,
    s.deadline
  FROM
    seed AS s;
SET LOCAL session_replication_role = origin;
-- ANALYZE updates reltuples and relpages in pg_class in place, so the rollback keeps them, and
-- later plan tests on consumer_queues in this database plan for this size. Its pg_statistic
-- rows are rolled back.
ANALYZE consumer_queues;
-- A statement of a routine, read from its source, with its variables as parameters $1, $2, ...
-- in the given order. So the check plans the statement that runs, not a copy.
CREATE FUNCTION pg_temp.qa_statement (called REGPROCEDURE, marker TEXT, variables TEXT[])
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  source TEXT;
  fragment TEXT;
  found TEXT;
BEGIN
  SELECT
    pg_catalog.regexp_replace(p.prosrc, '--[^\n]*', '', 'g') INTO source
  FROM
    pg_catalog.pg_proc AS p
  WHERE
    p.oid = called;
  FOR fragment IN
    SELECT
      pg_catalog.regexp_split_to_table(source, ';')
  LOOP
    IF fragment ~ marker THEN
      IF found IS NOT NULL THEN
        RAISE EXCEPTION 'marker % is in more than one statement', marker;
      END IF;
      found := pg_catalog.substring(fragment, '\mSELECT\M.*$');
      found := pg_catalog.regexp_replace(found, '\s+LOOP\M.*$', '');
      found := pg_catalog.regexp_replace(found, '\)\s+THEN\M.*$', '');
      found := pg_catalog.regexp_replace(found, '\s+INTO\s+\w+', '');
    END IF;
  END LOOP;
  IF found IS NULL THEN
    RAISE EXCEPTION 'marker % is in no statement', marker;
  END IF;
  FOR i IN 1..pg_catalog.cardinality(variables) LOOP
    found := pg_catalog.regexp_replace(found, '\m' || variables[i] || '\M', '$' || i, 'g');
  END LOOP;
  RETURN found;
END;
$$;
-- The settings of a routine, which apply to its statements during a call. The assignment and
-- the step read waiting work with one function, which turns sorting off (RFC 0036, OL1).
CREATE FUNCTION pg_temp.qa_settings (called REGPROCEDURE)
  RETURNS TEXT[]
  LANGUAGE sql
  AS $$
  SELECT
    p.proconfig
  FROM
    pg_catalog.pg_proc AS p
  WHERE
    p.oid = called;
$$;
-- The plan of a statement, prepared with typed parameters as PL/pgSQL does, and run once.
-- PL/pgSQL plans a statement with its values for the first five calls, and then may keep a
-- generic plan, so the check plans both. The settings of the routine, such as enable_sort,
-- apply during the plan, as they do in a call.
CREATE FUNCTION pg_temp.qa_plan (statement TEXT, types TEXT, arguments TEXT, mode TEXT, settings TEXT[])
  RETURNS JSONB
  LANGUAGE plpgsql
  AS $$
DECLARE
  plan JSONB;
  setting TEXT;
BEGIN
  IF EXISTS
  (
    SELECT
    FROM
      pg_catalog.pg_prepared_statements AS p
    WHERE
      p.name = 'qa_planned'
  ) THEN
    DEALLOCATE qa_planned;
  END IF;
  EXECUTE 'PREPARE qa_planned (' || types || ') AS ' || statement;
  PERFORM
    pg_catalog.set_config('plan_cache_mode', mode, TRUE);
  FOREACH setting IN ARRAY COALESCE(settings, '{}') LOOP
    PERFORM
      pg_catalog.set_config(pg_catalog.split_part(setting, '=', 1), pg_catalog.split_part(setting, '=', 2), TRUE);
  END LOOP;
  EXECUTE 'EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF, SUMMARY OFF, FORMAT JSON) EXECUTE qa_planned (' || arguments || ')' INTO plan;
  FOREACH setting IN ARRAY COALESCE(settings, '{}') LOOP
    EXECUTE pg_catalog.format('RESET %I', pg_catalog.split_part(setting, '=', 1));
  END LOOP;
  PERFORM
    pg_catalog.set_config('plan_cache_mode', 'auto', TRUE);
  RETURN plan;
END;
$$;
-- The most rows that one index scan of a plan returns.
CREATE FUNCTION pg_temp.qa_index_rows (plan JSONB)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    MAX((x #>> '{}')::NUMERIC)
  FROM
    pg_catalog.jsonb_path_query(plan, 'strict $.** ? (exists (@."Index Name"))."Actual Rows"') AS x;
$$;
-- The indexes a plan reads, its sorts, and the rows it removes after the index.
CREATE FUNCTION pg_temp.qa_shape (plan JSONB)
  RETURNS TEXT
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.concat_ws
    (
      ', ',
      (
        SELECT
          pg_catalog.string_agg(DISTINCT x #>> '{}', ' ')
        FROM pg_catalog.jsonb_path_query(plan, 'strict $.**."Index Name"') AS x
      ),
      (
        SELECT
          COUNT(*)
        FROM pg_catalog.jsonb_path_query(plan, 'strict $.**."Node Type"') AS x
        WHERE
          x #>> '{}' IN ('Sort', 'Incremental Sort')
      ) || ' sorts',
      (
          SELECT
            COALESCE(SUM((x #>> '{}')::BIGINT), 0)
        FROM pg_catalog.jsonb_path_query(plan, 'strict $.**."Rows Removed by Filter"') AS x
      ) +
      (
        SELECT
          COALESCE(SUM((x #>> '{}')::BIGINT), 0)
        FROM pg_catalog.jsonb_path_query(plan, 'strict $.**."Rows Removed by Index Recheck"') AS x
      ) || ' removed'
    );
$$;
CREATE TEMPORARY TABLE qa_statements AS
SELECT
  *
FROM
(
  VALUES ('live waiting', pg_temp.qa_statement ('consumer_queues_next_waiting(TEXT,UUID[],UUID,TIMESTAMPTZ)', 'consumer_queues AS q', ARRAY['group_name', 'chosen_events', 'before_event', 'clock']),
      'TEXT, UUID[], UUID, TIMESTAMPTZ',
      ', ''{}'', ''00000000-0000-7000-8000-ffffffffffff'', ''2026-11-29 12:00Z''',
      pg_temp.qa_settings ('consumer_queues_next_waiting(TEXT,UUID[],UUID,TIMESTAMPTZ)')),
    ('step waiting', pg_temp.qa_statement ('consumer_queues_next_waiting(TEXT,UUID[],UUID,TIMESTAMPTZ)', 'consumer_queues AS q', ARRAY['group_name', 'chosen_events', 'before_event', 'clock']),
      'TEXT, UUID[], UUID, TIMESTAMPTZ',
      ', ''{}'', ''ffffffff-ffff-ffff-ffff-ffffffffffff'', ''2026-11-29 12:00Z''',
      pg_temp.qa_settings ('consumer_queues_next_waiting(TEXT,UUID[],UUID,TIMESTAMPTZ)')),
    ('step due', pg_temp.qa_statement ('consumer_queues_next_due(TEXT,TIMESTAMPTZ,TIMESTAMPTZ,UUID,INTEGER)', 'consumer_queues AS q', ARRAY['group_name', 'clock', 'after_due', 'after_event', 'batch_size']),
      'TEXT, TIMESTAMPTZ, TIMESTAMPTZ, UUID, INTEGER',
      ', ''2026-11-29 12:00Z'', ''-infinity'', ''00000000-0000-0000-0000-000000000000'', 100',
      pg_temp.qa_settings ('consumer_queues_next_due(TEXT,TIMESTAMPTZ,TIMESTAMPTZ,UUID,INTEGER)')),
    ('step expiry', pg_temp.qa_statement ('consumer_queues_step(TEXT,TIMESTAMPTZ)', 'consumer_queues AS q', ARRAY['stepped', 'clock']),
      'TEXT, TIMESTAMPTZ',
      ', ''2026-11-29 12:00Z''',
      NULL),
    ('next due group', pg_temp.qa_statement ('consumer_queues_step_groups(TIMESTAMPTZ)', 'INTO next_group.*consumer_due_queued_event IS NOT NULL', ARRAY['visited']),
      'TEXT',
      '',
      NULL),
    ('next deadline group', pg_temp.qa_statement ('consumer_queues_step_groups(TIMESTAMPTZ)', 'INTO next_group.*consumer_deadline_queued_event IS NOT NULL', ARRAY['visited']),
      'TEXT',
      '',
      NULL),
    ('due probe', 'SELECT EXISTS (' || pg_temp.qa_statement ('consumer_queues_step_groups(TIMESTAMPTZ)', '= next_group.*consumer_due_queued_event <= clock', ARRAY['next_group', 'clock']) || ')',
      'TEXT, TIMESTAMPTZ',
      ', ''2026-11-29 12:00Z''',
      NULL),
    ('deadline probe', 'SELECT EXISTS (' || pg_temp.qa_statement ('consumer_queues_step_groups(TIMESTAMPTZ)', '= next_group.*consumer_deadline_queued_event <= clock', ARRAY['next_group', 'clock']) || ')',
      'TEXT, TIMESTAMPTZ',
      ', ''2026-11-29 12:00Z''',
      NULL)
) AS s (label, statement, types, arguments, settings);
-- Each statement for the busy, a quiet and the late group, with the values and generic.
CREATE TEMPORARY TABLE qa_shapes AS
SELECT
  s.label,
  pg_catalog.array_agg(DISTINCT pg_temp.qa_shape (pg_temp.qa_plan (s.statement, s.types, pg_catalog.quote_literal(g.name) || s.arguments, m.mode, s.settings))) AS shapes
FROM
  qa_statements AS s
  CROSS JOIN
  (
    VALUES ('qa-plans-busy'),
      ('qa-plans-quiet-1'),
      ('qa-plans-late')
  ) AS g (name)
  CROSS JOIN
  (
    VALUES ('force_custom_plan'), ('force_generic_plan')
  ) AS m (mode)
GROUP BY
  s.label;
SELECT
  IS
  (
    (
      SELECT
        shapes
      FROM
        qa_shapes
      WHERE
        label = 'live waiting'
    ), ARRAY['consumer_queues_waiting, 0 sorts, 0 removed'], 'the live assignment reads the waiting index of the group, not the unassigned work of every group'
  );
SELECT
  IS
  (
    (
      SELECT
        shapes
      FROM
        qa_shapes
      WHERE
        label = 'step waiting'
    ), ARRAY['consumer_queues_waiting, 0 sorts, 0 removed'], 'the step reads waiting work without a due time on the waiting index'
  );
SELECT
  IS
  (
    (
      SELECT
        shapes
      FROM
        qa_shapes
      WHERE
        label = 'step due'
    ), ARRAY['consumer_queues_due, 0 sorts, 0 removed'], 'the step reads due work on the due index, in its order, with no sort'
  );
-- A backlog of 20,000 passed due rows (RFC 0062). The read takes 100 rows from the due index
-- and stops, so its cost does not grow with the backlog.
-- The backlog is added after the plans above, so their statistics do not change.
SET LOCAL session_replication_role = REPLICA;
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_due_queued_event)
SELECT
  'qa-plans-backlog',
  ('00000000-0000-7000-8000-' || pg_catalog.lpad(pg_catalog.to_hex(n), 12, '0'))::UUID,
  'qa-plans',
  CASE WHEN n <= 80000 THEN
    '2026-11-29 06:00Z'::TIMESTAMPTZ + (n - 60000) * INTERVAL '1 second'
  ELSE
    '2026-11-30 12:00Z'::TIMESTAMPTZ
  END
FROM
  pg_catalog.generate_series(60001, 82000) AS n;
SET LOCAL session_replication_role = origin;
ANALYZE consumer_queues;
CREATE TEMPORARY TABLE qa_backlog AS
SELECT
  pg_temp.qa_plan (s.statement, s.types, '''qa-plans-backlog''' || s.arguments, m.mode, s.settings) AS plan
FROM
  qa_statements AS s
  CROSS JOIN
  (
    VALUES ('force_custom_plan'),
      ('force_generic_plan')
  ) AS m (mode)
WHERE
  s.label = 'step due';
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.array_agg(DISTINCT pg_temp.qa_shape (b.plan))
      FROM
        qa_backlog AS b
    ),
      ARRAY['consumer_queues_due, 0 sorts, 0 removed'],
      'with a backlog of due work, the step reads the due index in its order, with no sort'
  );
SELECT
  IS
  (
    (
      SELECT
        MAX(pg_temp.qa_index_rows (b.plan))
      FROM
        qa_backlog AS b
    ),
      100::NUMERIC,
      'with a backlog of 20,000 due rows, the read of the step takes only 100 rows from the index'
  );
SELECT
  IS
  (
    (
      SELECT
        shapes
      FROM
        qa_shapes
      WHERE
        label = 'step expiry'
    ), ARRAY['consumer_queues_deadline, 0 sorts, 0 removed'], 'the step expires work on the deadline index, oldest deadline first'
  );
SELECT
  IS
  (
    (
      SELECT
        shapes
      FROM
        qa_shapes
      WHERE
        label = 'next due group'
    ), ARRAY['consumer_queues_due, 0 sorts, 0 removed'], 'the pacer finds the next group with due work on the due index'
  );
SELECT
  IS
  (
    (
      SELECT
        shapes
      FROM
        qa_shapes
      WHERE
        label = 'next deadline group'
    ), ARRAY['consumer_queues_deadline, 0 sorts, 0 removed'], 'the pacer finds the next group with a deadline on the deadline index'
  );
SELECT
  IS
  (
    (
      SELECT
        shapes
      FROM
        qa_shapes
      WHERE
        label = 'due probe'
    ), ARRAY['consumer_queues_due, 0 sorts, 0 removed'], 'the pacer probes a group for due work on the due index'
  );
SELECT
  IS
  (
    (
      SELECT
        shapes
      FROM
        qa_shapes
      WHERE
        label = 'deadline probe'
    ), ARRAY['consumer_queues_deadline, 0 sorts, 0 removed'], 'the pacer probes a group for a passed deadline on the deadline index'
  );
-- Statistics of a drained queue (RFC 0036, OL1). The queue is analyzed while no work waits, as
-- after a quiet period, and then work waits in the busy group. A plan of the waiting read that
-- may sort then reads the unassigned work of every group, and sorts it: the estimate shows
-- almost none. Sorting is off in the function, so it reads the waiting index.
SELECT
  ok ('enable_sort=off' = ANY (pg_temp.qa_settings ('consumer_queues_next_waiting(TEXT,UUID[],UUID,TIMESTAMPTZ)')),
    'the waiting read turns sorting off');
SELECT
  ok ('enable_sort=off' = ANY (pg_temp.qa_settings ('consumer_queues_next_due(TEXT,TIMESTAMPTZ,TIMESTAMPTZ,UUID,INTEGER)')),
    'the due read turns sorting off');
SET LOCAL session_replication_role = REPLICA;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-0000000000f3',
  consumer_assigned_queued_event = '2026-11-29 11:00Z'
WHERE
  aggregate = 'qa-plans'
  AND consumer_id IS NULL;
ANALYZE consumer_queues;
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-plans-busy',
  ('00000000-0000-7000-8000-' || pg_catalog.lpad(pg_catalog.to_hex(n), 12, '0'))::UUID,
  'qa-plans'
FROM
  pg_catalog.generate_series(50001, 50200) AS n;
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_due_queued_event)
SELECT
  'qa-plans-busy',
  ('00000000-0000-7000-8000-' || pg_catalog.lpad(pg_catalog.to_hex(n), 12, '0'))::UUID,
  'qa-plans',
  '2026-11-29 11:30Z'
FROM
  pg_catalog.generate_series(50201, 50400) AS n;
SET LOCAL session_replication_role = origin;
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.array_agg(DISTINCT pg_temp.qa_shape (pg_temp.qa_plan (s.statement, s.types, '''qa-plans-busy''' || s.arguments, m.mode, s.settings)))
      FROM
        qa_statements AS s
      CROSS JOIN
      (
        VALUES ('force_custom_plan'),
          ('force_generic_plan')
      ) AS m (mode)
      WHERE
        s.label IN ('live waiting', 'step waiting')
    ),
      ARRAY['consumer_queues_waiting, 0 sorts, 0 removed'],
      'with the statistics of a drained queue, the waiting read uses the waiting index, and does not sort the waiting work'
  );
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.array_agg(DISTINCT pg_temp.qa_shape (pg_temp.qa_plan (s.statement, s.types, '''qa-plans-busy''' || s.arguments, m.mode, s.settings)))
      FROM
        qa_statements AS s
      CROSS JOIN
      (
        VALUES ('force_custom_plan'),
          ('force_generic_plan')
      ) AS m (mode)
      WHERE
        s.label = 'step due'
    ), ARRAY['consumer_queues_due, 0 sorts, 0 removed'], 'with the statistics of a drained queue, the due read uses the due index, and does not sort the due work'
  );
SELECT
  finish ();
ROLLBACK;
