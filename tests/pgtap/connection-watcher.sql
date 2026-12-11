BEGIN;
SELECT
  plan (21);
-- RFC 0057, question 7: the connection watcher finds the closed consumers in each round, and
-- runs the assignment in their groups. A run here is one round (run_for zero): a longer run
-- commits after each round, and a test transaction cannot commit. qa/connections-closed.js runs
-- it for 4 seconds. Stand-in connections are the consumers (ADR B05). A test closes one by
-- moving it to a process ID that is not running.
WITH a AS
(
  SELECT
    s.pid,
    s.backend_start,
    pg_catalog.row_number() OVER (ORDER BY s.backend_type DESC, s.pid) AS n
  FROM
    pg_catalog.pg_stat_activity AS s
  WHERE
    s.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker')
)
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)
SELECT
  t.id::UUID,
  a.pid,
  a.backend_start,
  SESSION_USER
FROM
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000e4'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CREATE FUNCTION pg_temp.qa_close (connection_id UUID)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  UPDATE
    connections
  SET
    pg_backend_pid = 0,
    pg_backend_start = 'epoch'::TIMESTAMPTZ + pg_catalog.hashtext($1::TEXT) * INTERVAL '1 microsecond'
  WHERE
    connections.connection_id = $1;
$$;
CREATE FUNCTION pg_temp.qa_events ()
  RETURNS BIGINT
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.count(*)
  FROM
    log;
$$;
-- Whether the connection of this session is recorded (ADR B05).
CREATE FUNCTION pg_temp.qa_session_recorded ()
  RETURNS BOOLEAN
  LANGUAGE sql
  AS $$
  SELECT
    EXISTS
    (
      SELECT
      FROM
        connections AS c
        JOIN pg_catalog.pg_stat_activity AS a ON a.pid = c.pg_backend_pid
          AND a.backend_start = c.pg_backend_start
      WHERE
        a.pid = pg_catalog.pg_backend_pid()
    );
$$;
-- pg_prove runs each file in a new session, and nothing has appended yet. So the session has no
-- recorded connection, and an idle run here shows that the watcher does not record one, as a
-- job run with a new connection does not.
SELECT
  ok (NOT pg_temp.qa_session_recorded ()
    AND consumers_closed_groups () = '{}',
    'before its first append, the test session has no recorded connection, and the watcher finds no group');
CALL connections_watch (every => '1 second', run_for => '0');
SELECT
  ok (NOT pg_temp.qa_session_recorded (), 'an idle run does not record its connection');
SELECT
  results_eq ($$SELECT schedule, command FROM cron.job WHERE jobname = 'connection watcher'$$, $$VALUES ('* * * * *'::TEXT, 'CALL connections_watch ()'::TEXT)$$, 'the connection watcher job starts the watcher each minute, and gives no interval, so the run reads the setting');
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.pg_get_function_arguments(p.oid)
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.proname = 'connections_watch'
    ), 'IN every interval DEFAULT NULL::interval, IN run_for interval DEFAULT NULL::interval', 'a run reads the interval from the setting, and a test gives the interval and a short run'
  );
SELECT
  ok
  (
    (
      SELECT
        p.prosrc LIKE '%COALESCE(started + run_for, pg_catalog.date_trunc(''minute'', started) + INTERVAL ''59 seconds'')%'
        AND p.prosrc LIKE '%pg_catalog.pg_sleep(EXTRACT(EPOCH FROM LEAST (every, ending - pg_catalog.clock_timestamp())))%'
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.proname = 'connections_watch'
    ), 'without run_for, a run ends at second 59 of the minute in which it started, and its last sleep ends then'
  );
SELECT
  throws_ok ($$CALL connections_watch (every => '0', run_for => '0')$$, '22023', NULL, 'an interval of zero is refused, so a run cannot loop without a sleep');
SELECT
  throws_ok ($$CALL connections_watch (every => '99 milliseconds', run_for => '0')$$, '22023', NULL, 'an interval below 100 ms is refused, so a wrong value cannot make the loop use much CPU');
SELECT
  ok (NOT has_function_privilege('writer_log', 'connections_watch(INTERVAL, INTERVAL)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'connections_watch(INTERVAL, INTERVAL)', 'EXECUTE'),
    'no client role can run the watcher');
SELECT
  ok
  (
    (
      SELECT
        NOT p.prosecdef
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.proname = 'connections_watch'
    ), 'the watcher is not SECURITY DEFINER, so it can commit'
  );
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-watch","event":"created","schema":{"type":"object"}}'::JSONB);
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  VALUES ('qa-watch', 'qa-watch', 'created', '1.0');
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern, recovery_mode)
  VALUES ('qa-watch-none', 'qa-watch', 'created', '1.0', 'NO_RECOVERY');
-- Group qa-watch: e1 gets the work, then e2 registers. Group qa-watch-none: e3 gets the work.
CALL log_insert ('system consumer coordination', 'qa-watch', 'consumer registered', '1.0', '{"consumer_group_name":"qa-watch","consumer_id":"00000000-0000-0000-0000-0000000000e1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000e1');
CALL log_insert ('system consumer coordination', 'qa-watch-none', 'consumer registered', '1.0', '{"consumer_group_name":"qa-watch-none","consumer_id":"00000000-0000-0000-0000-0000000000e3"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000e3');
CALL log_insert_and_queue ('qa-watch', '1', 'created', '1.0', '{"n":1}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-watch', 'consumer registered', '1.0', '{"consumer_group_name":"qa-watch","consumer_id":"00000000-0000-0000-0000-0000000000e2"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000e2');
CREATE TEMPORARY TABLE qa_count AS
SELECT
  pg_temp.qa_events () AS events;
SELECT
  IS (consumers_closed_groups (), '{}'::TEXT[], 'with each connection open, the watcher finds no group');
CALL connections_watch (every => '1 second', run_for => '0');
SELECT
  IS
  (
    pg_temp.qa_events (),
    (
      SELECT
        c.events
      FROM
        qa_count AS c
    ),
      'an idle run appends nothing'
  );
SELECT
  IS
  (
    (
      SELECT
        q.consumer_id
      FROM
        consumer_queues AS q
      WHERE
        q.consumer_group_name = 'qa-watch'
    ), '00000000-0000-0000-0000-0000000000e1'::UUID, 'the work stays with the open consumer'
  );
-- e1 closes. No event or registration follows in the group.
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000e1');
SELECT
  IS (consumers_closed_groups (), ARRAY['qa-watch'], 'the watcher finds the group of the closed consumer');
CALL connections_watch (every => '1 second', run_for => '0');
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.count(*)
      FROM
        log AS e
      WHERE
        e.event = 'connection closed'
        AND e.event_body ->> 'connection_id' = '00000000-0000-0000-0000-0000000000e1'
    ),
      1::BIGINT,
      'a watcher run records the closure'
  );
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.count(*)
      FROM
        log AS e
      WHERE
        e.event = 'event recovered'
        AND e.event_body ->> 'consumer_id' = '00000000-0000-0000-0000-0000000000e1'
    ),
      1::BIGINT,
      'a watcher run recovers the work of the closed consumer in a quiet group (ACK_RECOVERY)'
  );
SELECT
  results_eq ($$SELECT q.consumer_id, q.consumer_recoveries FROM consumer_queues AS q WHERE q.consumer_group_name = 'qa-watch'$$, $$VALUES ('00000000-0000-0000-0000-0000000000e2'::UUID, 1)$$, 'the recovered work goes to the online consumer, as attempt 2');
SELECT
  IS (consumers_closed_groups (), '{}'::TEXT[], 'after the run, the watcher finds no group');
-- e3 closes in the group with NO_RECOVERY.
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000e3');
CALL connections_watch (every => '1 second', run_for => '0');
SELECT
  ok
  (
    (
      SELECT
        q.consumer_dead_lettered_queued_event IS NOT NULL
        AND q.consumer_id = '00000000-0000-0000-0000-0000000000e3'
      FROM
        consumer_queues AS q
      WHERE
        q.consumer_group_name = 'qa-watch-none'
    ), 'with NO_RECOVERY, a watcher run makes the work of the closed consumer a dead letter'
  );
-- Two groups with a closed consumer: the run commits before the second group, so it runs only
-- as the job, and not in a transaction block.
CALL log_insert ('system consumer coordination', 'qa-watch-none', 'consumer registered', '1.0', '{"consumer_group_name":"qa-watch-none","consumer_id":"00000000-0000-0000-0000-0000000000e4"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000e4');
CALL log_insert ('system consumer coordination', 'qa-watch', 'consumer registered', '1.0', '{"consumer_group_name":"qa-watch","consumer_id":"00000000-0000-0000-0000-0000000000e4"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000e4');
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000e4');
SELECT
  IS (consumers_closed_groups (),
    ARRAY['qa-watch', 'qa-watch-none'],
    'the groups of a closed consumer come in name order');
SELECT
  throws_ok ($$CALL connections_watch (every => '1 second', run_for => '0')$$, '2D000', NULL, 'each group is its own transaction: the run commits before the second group');
-- The run takes a transaction lock, not a session lock. So the runs above keep it until the
-- test transaction ends, and an unlock of a session lock finds none. The unlock gives a warning
-- when it finds no lock.
SET LOCAL client_min_messages = error;
SELECT
  ok
  (
    EXISTS
    (
      SELECT
      FROM
        pg_catalog.pg_locks AS l
      WHERE
        l.locktype = 'advisory'
        AND l.pid = pg_catalog.pg_backend_pid()
        AND l.classid::BIGINT = (pg_catalog.hashtext('eventlog:connection-watcher')::BIGINT & 4294967295)
        AND l.objid = 0
        AND l.objsubid = 2
    )
      AND NOT pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0),
      'the run holds a transaction lock, not a session lock, so each COMMIT and each abort releases it'
  );
SELECT
  finish ();
ROLLBACK;
