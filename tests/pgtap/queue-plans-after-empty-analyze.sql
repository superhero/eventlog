BEGIN;
SELECT
  plan (10);
-- The queue statements of the publish, confirm, finalize, assign, recovery and pacer paths keep index
-- plans when the queue grows after it was analyzed while empty (RFC 0073). PL/pgSQL keeps a
-- generic plan after five calls. A plan made while the queue has no or few pages stays until
-- the next analyze of the queue, so the test keeps one session: it makes the plans on the empty
-- queue, adds rows with no analyze, and runs each path again. Four groups get 10,000 rows of
-- history each. A fifth group, with no consumer, gets 10,000 waiting rows: a statement that
-- reads the unconfirmed work of all groups reads them. That group has a pace, for the pacer. A sixth
-- group gets 10,000 rows of due work. One of the groups with history has
-- limits (RFC 0069).
-- The counters of the transaction give the reads of the real routines, so no copy of a
-- statement can differ from the lineage. A sequential scan counts in seq_scan. An index scan
-- with the wrong index, for example with the group only, returns each entry of the group.
TRUNCATE consumer_queues;
ANALYZE consumer_queues;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-empty","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-empty-closed","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-empty-live', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-empty-live","aggregate":"qa-empty","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-empty-a', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-empty-a","aggregate":"qa-empty-closed","event":"created","version":"1.0","recovery_mode":"DLQ_RECOVERY","recovery_limit":1}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-empty-b', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-empty-b","aggregate":"qa-empty-closed","event":"created","version":"1.0","recovery_mode":"DLQ_RECOVERY","recovery_limit":1}'::JSONB);
-- A group with each limit that a pass or a confirmation reads (RFC 0069).
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-empty-limits","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-empty-limits', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-empty-limits","aggregate":"qa-empty-limits","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-empty-limits', 'consumer group limited', '1.0', '{"consumer_group_name":"qa-empty-limits","consumer_unconfirmed":2,"consumer_ongoing":1,"consumer_unfinished":3,"group_unconfirmed":3,"group_ongoing":2,"group_unfinished":3}'::JSONB);
-- The pace of the waiting group. Its window is full at the clock of the sleep, and empty at the clock
-- of the groups, so both read its waiting work.
INSERT INTO consumer_group_paces (consumer_group_name, pace_events, pace_seconds, pace_assigned)
  VALUES ('qa-empty-waiting', 1, 1, ARRAY['2026-12-25 09:59:59.05Z'::TIMESTAMPTZ]);
-- The events of the history are stored first, with no triggers. The setting removes each plan of
-- the session, so it must not change after the rounds on the empty queue.
SET LOCAL session_replication_role = REPLICA;
INSERT INTO log (aggregate, root, event, version, event_body)
SELECT
  'qa-empty',
  'history',
  'created',
  '1.0',
  '{}'::JSONB
FROM
  pg_catalog.generate_series(1, 10000);
SET LOCAL session_replication_role = origin;
CREATE TEMPORARY TABLE qa_reads
(
  round TEXT NOT NULL,
  path TEXT NOT NULL,
  scans BIGINT NOT NULL,
  entries BIGINT NOT NULL
);
-- The entries that the index scans of the queue returned in this transaction.
CREATE FUNCTION pg_temp.qa_entries ()
  RETURNS BIGINT
  LANGUAGE sql
  VOLATILE
  AS $$
  SELECT
    SUM(pg_catalog.pg_stat_get_xact_tuples_returned(i.indexrelid))::BIGINT
  FROM
    pg_catalog.pg_index AS i
  WHERE
    i.indrelid = 'consumer_queues'::REGCLASS;
$$;
-- Calls one entry of a path, and records what it read from the queue. The counters include
-- the reads of each trigger and nested routine.
CREATE FUNCTION pg_temp.qa_call (round TEXT, path TEXT, statement TEXT)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
DECLARE
  scans BIGINT := pg_catalog.pg_stat_get_xact_numscans('consumer_queues'::REGCLASS);
  entries BIGINT := pg_temp.qa_entries ();
BEGIN
  EXECUTE statement;
  scans := pg_catalog.pg_stat_get_xact_numscans('consumer_queues'::REGCLASS) - scans;
  entries := pg_temp.qa_entries () - entries;
  INSERT INTO qa_reads
    VALUES (round, path, scans, entries);
END;
$$;
-- A consumer on the process of a background worker, as in recovery-modes.sql (ADR B05).
CREATE FUNCTION pg_temp.qa_open (consumer NUMERIC, slot INTEGER)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
  SELECT
    consumer,
    a.pid,
    a.backend_start,
    SESSION_USER,
    'qa_channel_' || consumer
  FROM
  (
    SELECT
      s.pid,
      s.backend_start
    FROM
      pg_catalog.pg_stat_activity AS s
    WHERE
      s.backend_type IN ('checkpointer', 'background writer', 'walwriter')
    ORDER BY
      s.backend_type
    LIMIT 1 OFFSET slot
  ) AS a;
$$;
CREATE FUNCTION pg_temp.qa_close (consumer NUMERIC)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  UPDATE
    connections
  SET
    pg_backend_pid = 0,
    pg_backend_start = 'epoch'::TIMESTAMPTZ + pg_catalog.hashtext(consumer::TEXT) * INTERVAL '1 microsecond'
  WHERE
    connections.connection_id = consumer;
$$;
-- The unfinished events of a consumer in a group, oldest first. The test reads them between
-- the calls, so this read is not in the counts.
CREATE FUNCTION pg_temp.qa_held (group_name TEXT, consumer NUMERIC, confirmed BOOLEAN)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    q.event_id
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = group_name
    AND q.consumer_id = consumer
    AND (q.consumer_confirmed_queued_event IS NOT NULL) = confirmed
    AND q.consumer_finalized_queued_event IS NULL
    AND q.consumer_dead_lettered_queued_event IS NULL
  ORDER BY
    q.event_id
  LIMIT 1;
$$;
CREATE FUNCTION pg_temp.qa_finalize (round TEXT, path TEXT, group_name TEXT, consumer NUMERIC)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  SELECT
    pg_temp.qa_call (round, path, pg_catalog.format('CALL log_insert (''system consumer coordination'', %L, ''event finalized'', ''1.0'', pg_catalog.jsonb_build_object(''event_id'', %L::TEXT, ''consumer_group_name'', %L::TEXT, ''consumer_id'', %L::TEXT), NULL, %L::NUMERIC)', group_name, pg_temp.qa_held (group_name, consumer, TRUE), group_name, consumer, consumer));
$$;
CREATE FUNCTION pg_temp.qa_confirm (round TEXT, path TEXT, group_name TEXT, consumer NUMERIC)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  SELECT
    pg_temp.qa_call (round, path, pg_catalog.format('CALL consumers_confirm (%L, %L, %L)', group_name, consumer, pg_temp.qa_held (group_name, consumer, FALSE)));
$$;
-- The confirmation that a limit of the ongoing work refuses.
CREATE FUNCTION pg_temp.qa_refused (group_name TEXT, consumer NUMERIC, event_id NUMERIC)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
DECLARE
  appended NUMERIC;
BEGIN
  CALL consumers_confirm (group_name, consumer, event_id, appended);
  RAISE EXCEPTION 'the confirmation was not refused';
EXCEPTION
  WHEN configuration_limit_exceeded THEN
    NULL;
END;
$$;
-- One round of each path. The consumer of the first group is this session. The consumers of
-- the two other groups are new in each round, and their connections close with work.
CREATE FUNCTION pg_temp.qa_round (round TEXT, n INTEGER)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
DECLARE
  publish CONSTANT TEXT := 'CALL log_insert_and_queue (%L, ''1'', ''created'', ''1.0'', ''{}''::JSONB)';
  register CONSTANT TEXT := 'CALL consumers_register (%L, %L)';
  me NUMERIC;
  first_closed NUMERIC := 1000000000000 + n * 10;
  second_closed NUMERIC := 1000000000001 + n * 10;
  target NUMERIC;
BEGIN
  CALL connections_record (me);
  PERFORM
    pg_temp.qa_call (round, 'register', pg_catalog.format(register, 'qa-empty-live', me));
  -- From the second round on, the released work of the round before waits, and the
  -- registration assigned it.
  WHILE pg_temp.qa_held ('qa-empty-live', me, FALSE) IS NOT NULL LOOP
    PERFORM
      pg_temp.qa_confirm (round, 'confirm', 'qa-empty-live', me);
    PERFORM
      pg_temp.qa_finalize (round, 'finalize', 'qa-empty-live', me);
  END LOOP;
  PERFORM
    pg_temp.qa_call (round, 'publish', pg_catalog.format(publish, 'qa-empty'));
  PERFORM
    pg_temp.qa_call (round, 'publish that waits', pg_catalog.format(publish, 'qa-empty'));
  PERFORM
    pg_temp.qa_confirm (round, 'confirm that assigns', 'qa-empty-live', me);
  PERFORM
    pg_temp.qa_call (round, 'read groups', pg_catalog.format('SELECT consumer_queue_read_groups (%L)', pg_temp.qa_held ('qa-empty-live', me, FALSE)));
  PERFORM
    pg_temp.qa_call (round, 'unregister', pg_catalog.format('CALL consumers_unregister (''qa-empty-live'', %L)', me));
  PERFORM
    pg_temp.qa_finalize (round, 'finalize while draining', 'qa-empty-live', me);
  -- The group has no consumer now. The newest event waits, and expires.
  PERFORM
    pg_temp.qa_call (round, 'publish that waits', pg_catalog.format(publish, 'qa-empty'));
  SELECT
    MAX(q.event_id) INTO target
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = 'qa-empty-live'
    AND q.consumer_id IS NULL
    AND q.consumer_expired_queued_event IS NULL;
  PERFORM
    pg_temp.qa_call (round, 'expire', pg_catalog.format('CALL log_insert (''system consumer coordination'', ''qa-empty-live'', ''event expired'', ''1.0'', pg_catalog.jsonb_build_object(''event_id'', %L::TEXT, ''consumer_group_name'', ''qa-empty-live''))', target));
  -- The group with limits. The third event waits until a finalization frees a slot.
  PERFORM
    pg_temp.qa_call (round, 'limits: register', pg_catalog.format(register, 'qa-empty-limits', me));
  FOR i IN 1..4 LOOP
    PERFORM
      pg_temp.qa_call (round, 'limits: publish', pg_catalog.format(publish, 'qa-empty-limits'));
  END LOOP;
  PERFORM
    pg_temp.qa_confirm (round, 'limits: confirm', 'qa-empty-limits', me);
  PERFORM
    pg_temp.qa_call (round, 'limits: refused confirm', pg_catalog.format('SELECT pg_temp.qa_refused (''qa-empty-limits'', %L, %L)', me, pg_temp.qa_held ('qa-empty-limits', me, FALSE)));
  LOOP
    PERFORM
      pg_temp.qa_call (round, 'limits: finalize', pg_catalog.format('CALL consumers_finalize (''qa-empty-limits'', %L, %L)', me, pg_temp.qa_held ('qa-empty-limits', me, TRUE)));
    EXIT WHEN pg_temp.qa_held ('qa-empty-limits', me, FALSE) IS NULL;
    PERFORM
      pg_temp.qa_confirm (round, 'limits: confirm', 'qa-empty-limits', me);
  END LOOP;
  PERFORM
    pg_temp.qa_call (round, 'limits: unregister', pg_catalog.format('CALL consumers_unregister (''qa-empty-limits'', %L)', me));
  -- The first consumer closes with one confirmed and one unconfirmed event in two groups. The
  -- next publication records the closure, and recovers the work of both groups.
  PERFORM
    pg_temp.qa_open (first_closed, 0);
  PERFORM
    pg_temp.qa_call (round, 'register', pg_catalog.format(register, 'qa-empty-a', first_closed));
  PERFORM
    pg_temp.qa_call (round, 'register', pg_catalog.format(register, 'qa-empty-b', first_closed));
  PERFORM
    pg_temp.qa_call (round, 'publish', pg_catalog.format(publish, 'qa-empty-closed'));
  PERFORM
    pg_temp.qa_confirm (round, 'confirm', 'qa-empty-a', first_closed);
  PERFORM
    pg_temp.qa_confirm (round, 'confirm', 'qa-empty-b', first_closed);
  PERFORM
    pg_temp.qa_call (round, 'publish', pg_catalog.format(publish, 'qa-empty-closed'));
  PERFORM
    pg_temp.qa_close (first_closed);
  PERFORM
    pg_temp.qa_call (round, 'closure that recovers', 'SELECT consumer_queues_assign_waiting (ARRAY[''qa-empty-a''])');
  -- The second consumer gets the recovered work, with its attempt number, and closes with it.
  -- The limit is one recovery, so its work becomes dead letters.
  PERFORM
    pg_temp.qa_open (second_closed, 1);
  PERFORM
    pg_temp.qa_call (round, 'register that assigns recovered work', pg_catalog.format(register, 'qa-empty-a', second_closed));
  PERFORM
    pg_temp.qa_call (round, 'register that assigns recovered work', pg_catalog.format(register, 'qa-empty-b', second_closed));
  PERFORM
    pg_temp.qa_confirm (round, 'confirm that assigns', 'qa-empty-a', second_closed);
  PERFORM
    pg_temp.qa_confirm (round, 'confirm that assigns', 'qa-empty-b', second_closed);
  PERFORM
    pg_temp.qa_close (second_closed);
  PERFORM
    pg_temp.qa_call (round, 'closure that dead-letters', 'SELECT consumer_queues_assign_waiting (ARRAY[''qa-empty-a''])');
  SELECT
    MIN(q.event_id) INTO target
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = 'qa-empty-a'
    AND q.consumer_id = second_closed;
  PERFORM
    pg_temp.qa_call (round, 'pacer: groups', 'SELECT consumer_queues_step_groups (''2026-12-25 10:00:10Z'')');
  PERFORM
    pg_temp.qa_call (round, 'pacer: sleep', 'SELECT consumer_queues_pace_sleep (''2026-12-25 10:00Z'', ''2026-12-25 10:00Z'')');
  PERFORM
    pg_temp.qa_call (round, 'pacer: step', 'CALL consumer_queues_step (''qa-empty-due'', ''2026-12-25 10:00Z'')');
  PERFORM
    pg_temp.qa_call (round, 'handle dead letter', pg_catalog.format('CALL consumers_handle_dead_letter (''qa-empty-a'', %L, %L)', me, target));
END;
$$;
-- Eight rounds on the empty queue, so each statement has its generic plan, the rare ones too.
DO $$
BEGIN
  FOR n IN 1..8 LOOP
    PERFORM
      pg_temp.qa_round ('empty', n);
  END LOOP;
END;
$$;
-- The history: 10,000 finalized rows in each group, of the consumers of the test. The rows are
-- not analyzed.
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event)
SELECT
  g.name,
  l.event_id,
  'qa-empty',
  c.consumer_id,
  '2026-12-25 10:00Z',
  '2026-12-25 10:00Z',
  '2026-12-25 10:00Z'
FROM
  log AS l
  CROSS JOIN
  (
    VALUES ('qa-empty-live'),
      ('qa-empty-a'),
      ('qa-empty-b'),
      ('qa-empty-limits')
  ) AS g (name)
  CROSS JOIN LATERAL
  (
    SELECT
      MAX(registered.consumer_id) AS consumer_id
    FROM
      consumers AS registered
    WHERE
      registered.consumer_group_name = g.name
  ) AS c
WHERE
  l.aggregate = 'qa-empty'
  AND l.root = 'history';
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-empty-waiting',
  l.event_id,
  'qa-empty'
FROM
  log AS l
WHERE
  l.aggregate = 'qa-empty'
  AND l.root = 'history';
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_due_queued_event, consumer_deadline_queued_event)
SELECT
  'qa-empty-due',
  l.event_id,
  'qa-empty',
  '2026-12-26 10:00Z',
  '2026-12-27 10:00Z'
FROM
  log AS l
WHERE
  l.aggregate = 'qa-empty'
  AND l.root = 'history';
DO $$
BEGIN
  PERFORM
    pg_temp.qa_round ('grown', 9);
  -- The same calls with plans for their values. A plan made now reads the real size of the
  -- queue, so this shows the state of a new session.
  PERFORM
    pg_catalog.set_config('plan_cache_mode', 'force_custom_plan', TRUE);
  PERFORM
    pg_temp.qa_round ('custom', 10);
  PERFORM
    pg_catalog.set_config('plan_cache_mode', 'force_generic_plan', TRUE);
  PERFORM
    pg_temp.qa_round ('generic', 11);
  PERFORM
    pg_catalog.set_config('plan_cache_mode', 'auto', TRUE);
END;
$$;
SELECT
  results_eq ($$SELECT c.relpages, c.reltuples::INTEGER FROM pg_catalog.pg_class AS c WHERE c.oid = 'consumer_queues'::REGCLASS$$, $$VALUES (0, 0)$$, 'the queue still has the statistics of an empty queue');
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM consumer_queues AS q INNER JOIN log AS l ON l.event_id = q.event_id WHERE l.aggregate = 'qa-empty' AND l.root = 'history'$$, $$VALUES (60000::BIGINT)$$, 'the queue has 40,000 rows of history, 10,000 waiting rows and 10,000 due rows');
-- Each of the 11 rounds has the same events, so the counts below are not empty.
SELECT
  results_eq ($$SELECT l.event, pg_catalog.count(*) FROM log AS l WHERE l.aggregate = 'system consumer coordination' AND l.root LIKE 'qa-empty-%' AND l.event IN ('event released', 'event expired', 'event recovered', 'event dead-lettered', 'dead letter handled') GROUP BY 1 ORDER BY 1$$, $$VALUES ('dead letter handled', 11::BIGINT), ('event dead-lettered', 44::BIGINT), ('event expired', 11::BIGINT), ('event recovered', 44::BIGINT), ('event released', 11::BIGINT)$$, 'each round releases, expires, recovers and dead-letters work');
-- The paths of a round that read the queue with a sequential scan.
CREATE FUNCTION pg_temp.qa_scans (round TEXT)
  RETURNS JSONB
  LANGUAGE sql
  AS $$
  SELECT
    COALESCE(pg_catalog.jsonb_object_agg(scanned.path, scanned.scans), '{}')
  FROM
  (
    SELECT
      r.path,
      MAX(r.scans) AS scans
    FROM
      qa_reads AS r
    WHERE
      r.round = $1
      AND r.scans > 0
    GROUP BY
      r.path
  ) AS scanned;
$$;
-- The paths of a round that read more than 1,000 index entries. A path with the right indexes
-- reads at most about 300, most of them entries of rows that this transaction changed. A path
-- that reads its group reads the 10,000 rows of history, and one that reads the unconfirmed
-- work of all groups reads the 10,000 waiting rows.
CREATE FUNCTION pg_temp.qa_wide (round TEXT)
  RETURNS JSONB
  LANGUAGE sql
  AS $$
  SELECT
    COALESCE(pg_catalog.jsonb_object_agg(wide.path, wide.entries), '{}')
  FROM
  (
    SELECT
      r.path,
      MAX(r.entries) AS entries
    FROM
      qa_reads AS r
    WHERE
      r.round = $1
      AND r.entries > 1000
    GROUP BY
      r.path
  ) AS wide;
$$;
SELECT
  IS (pg_temp.qa_scans ('grown'),
    '{}'::JSONB,
    'with the plans of the empty queue, no path scans the queue');
SELECT
  IS (pg_temp.qa_wide ('grown'), '{}'::JSONB, 'with the plans of the empty queue, no path reads its whole group or all waiting work');
SELECT
  IS (pg_temp.qa_scans ('custom'),
    '{}'::JSONB,
    'with plans for the values of the call, no path scans the queue');
SELECT
  IS (pg_temp.qa_wide ('custom'), '{}'::JSONB, 'with plans for the values of the call, no path reads its whole group or all waiting work');
SELECT
  IS (pg_temp.qa_scans ('generic'),
    '{}'::JSONB,
    'with generic plans only, no path scans the queue');
SELECT
  IS (pg_temp.qa_wide ('generic'),
    '{}'::JSONB,
    'with generic plans only, no path reads its whole group or all waiting work');
-- At this size, the costs alone select the right plan for some of the routines. The settings make
-- the plan independent of the costs, so the test also keeps the settings.
SELECT
  is_empty ($$SELECT kept.routine FROM (VALUES ('consumer_queue_read_groups', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_attempts', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_closed_holders', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_held', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_locate', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_pace_sleep', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_past_deadline', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_step_groups', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_select_consumer', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_select_limited', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('consumer_queues_unfinished', '{enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('on_dead_letter_handled', '{enable_seqscan=off}'::TEXT[]), ('on_event_assigned', '{enable_seqscan=off}'::TEXT[]), ('on_event_dead_lettered', '{enable_seqscan=off}'::TEXT[]), ('on_event_expired', '{enable_seqscan=off}'::TEXT[]), ('on_event_progressed', '{enable_seqscan=off,enable_sort=off,enable_incremental_sort=off}'::TEXT[]), ('on_event_recovered', '{enable_seqscan=off}'::TEXT[]), ('on_event_released', '{enable_seqscan=off}'::TEXT[])) AS kept (routine, settings) LEFT JOIN pg_catalog.pg_proc AS p ON p.proname = kept.routine AND p.proconfig @> kept.settings WHERE p.oid IS NULL$$, 'each routine keeps its planner settings');
SELECT
  finish ();
ROLLBACK;
