BEGIN;
SELECT
  plan (6);
-- The plan of the idempotent probe (RFC 0057, "Plan of the idempotent probe"). After five calls,
-- the plan cache of a session can keep a generic plan, which does not know the aggregate. With
-- one large root in another aggregate, the join of the old probe then read the log with no
-- index condition. The probe reads the event name with a scalar subquery, so the plan has no
-- join, and the log is read only by its key. The function now uses custom plans only (RFC 0074).
-- The statement must stay safe without this setting, so the test reads its generic plan. The
-- seed: 60,000 events on one root of one aggregate, and a few events of another.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-probe-big","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-probe","event":"once","idempotent":true,"schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-probe","event":"plain","schema":{"type":"object"}}'::JSONB);
-- The large root is inserted directly, with no triggers, so the seed is fast. The partition of
-- its aggregate exists, because the contract is registered.
SET LOCAL session_replication_role = REPLICA;
INSERT INTO log (aggregate, root, event, version, event_body)
SELECT
  'qa-probe-big',
  '1',
  'created',
  '1.0',
  '{}'::JSONB
FROM
  pg_catalog.generate_series(1, 60000);
INSERT INTO aggregates (aggregate, root, event_id)
SELECT
  l.aggregate,
  l.root,
  l.event_id
FROM
  log AS l
WHERE
  l.aggregate = 'qa-probe-big';
SET LOCAL session_replication_role = ORIGIN;
DO $$
DECLARE
  id NUMERIC;
BEGIN
  CALL log_insert ('qa-probe', 'hit', 'plain', '1.0', '{}'::JSONB, id);
  CALL log_insert ('qa-probe', 'hit', 'once', '1.0', '{}'::JSONB, id);
  CALL log_insert ('qa-probe', 'miss', 'plain', '1.0', '{}'::JSONB, id);
END;
$$;
ANALYZE log;
ANALYZE aggregates;
SET LOCAL plan_cache_mode = force_generic_plan;
-- The body of the kernel function, as a prepared statement, so its generic plan can be read.
DO $$
DECLARE
  body TEXT;
BEGIN
  SELECT
    pg_catalog.regexp_replace(p.prosrc, ';\s*$', '') INTO body
  FROM
    pg_catalog.pg_proc AS p
  WHERE
    p.oid = 'aggregate_root_event_id(TEXT,TEXT,TEXT)'::REGPROCEDURE;
  EXECUTE pg_catalog.format('PREPARE qa_probe (TEXT, TEXT, TEXT) AS %s', body);
END;
$$;
CREATE FUNCTION pg_temp.qa_probe_plan ()
  RETURNS JSONB
  LANGUAGE plpgsql
  AS $$
DECLARE
  plan JSONB;
BEGIN
  EXECUTE 'EXPLAIN (FORMAT JSON) EXECUTE qa_probe (''qa-probe'', ''hit'', ''once'')' INTO plan;
  RETURN plan;
END;
$$;
SELECT
  IS (pg_catalog.jsonb_path_query_array(pg_temp.qa_probe_plan (), '$.**."Node Type" ? (@ like_regex "Join|Nested Loop")'),
    '[]'::JSONB,
    'the generic plan of the probe has no join');
SELECT
  IS (pg_catalog.jsonb_path_query_array(pg_temp.qa_probe_plan (), '$.** ? (@."Relation Name" == "log" && !exists(@."Index Cond"))'),
    '[]'::JSONB,
    'the generic plan has no read of the log without an index condition');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_probe_plan (), '$.** ? (@."Relation Name" == "log" && exists(@."Index Cond"))'),
    'the generic plan reads the log by an index condition');
-- Seven calls of the function. Each must give the first event with the name in the root. A NULL
-- is not equal, so it is not counted.
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.count(*) FILTER
        (
          WHERE aggregate_root_event_id ('qa-probe', 'hit', 'once') =
          (
            SELECT
            l.event_id FROM log AS l WHERE l.aggregate = 'qa-probe'
            AND l.root = 'hit'
            AND l.event = 'once'
          )
        )
      FROM
        pg_catalog.generate_series(1, 7)
    ),
      7::BIGINT,
      'seven calls for a hit each give the event of the root'
  );
SELECT
  IS
  (
    aggregate_root_event_id ('qa-probe', 'hit', 'once'),
    (
      SELECT
        l.event_id
      FROM
        log AS l
      WHERE
        l.aggregate = 'qa-probe'
        AND l.root = 'hit'
        AND l.event = 'once'
    ),
      'a hit gives the event of the root'
  );
SELECT
  IS (aggregate_root_event_id ('qa-probe', 'miss', 'once'),
    NULL,
    'a miss gives NULL');
DEALLOCATE qa_probe;
SELECT
  finish ();
ROLLBACK;
