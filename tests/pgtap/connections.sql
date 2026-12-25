BEGIN;
SELECT
  plan (13);
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa connections","event":"created","schema":{"type":"integer"}}'::JSONB)$$, 'an append from a new connection succeeds');
SELECT
  results_eq ($$SELECT n.pg_backend_pid, n.pg_backend_start, n.pg_session_user FROM connections n JOIN log e ON e.connection_id = n.connection_id WHERE e.aggregate = 'system contract' AND e.event_body ->> 'aggregate' = 'qa connections'$$, $$SELECT a.pid, a.backend_start, SESSION_USER FROM pg_catalog.pg_stat_get_activity(pg_catalog.pg_backend_pid()) a$$, 'the event references the connection that appended it');
SELECT
  results_eq ($$SELECT e.aggregate, e.event, e.connection_id IS NULL FROM log e JOIN connections n ON n.connection_id = e.event_id WHERE n.pg_backend_pid = pg_catalog.pg_backend_pid()$$, $$VALUES ('system connection', 'connection registered', TRUE)$$, 'the connection is a connection registered event, which references no connection itself');
SELECT
  ok
  (
    (
      SELECT
        e.connection_id < e.event_id
      FROM
        log e
      WHERE
        e.aggregate = 'system contract'
        AND e.event_body ->> 'aggregate' = 'qa connections'
    ),
      'the connection registered event sorts before the first event that references it, so a replay in ID order keeps the reference'
  );
SELECT
  ok
  (
    (
      SELECT
        e.recorded_at >= c.recorded_at
      FROM
        log e
        INNER JOIN log c ON c.event_id = e.connection_id
      WHERE
        e.aggregate = 'system contract'
        AND e.event_body ->> 'aggregate' = 'qa connections'
    ),
      'the first event of a connection has a time at or after the time of its connection registered event'
  );
SELECT
  lives_ok ($$CALL log_insert('qa connections', '1', 'created', '1.0', '1'::JSONB)$$, 'a second append from the same connection succeeds');
SELECT
  results_eq ($$SELECT COUNT(DISTINCT e.connection_id) FROM log e WHERE e.aggregate = 'qa connections' OR e.event_body ->> 'aggregate' = 'qa connections'$$, ARRAY[1::BIGINT], 'later appends reuse the recorded connection');
SELECT
  results_eq ($$SELECT COUNT(*) FROM connections n WHERE n.pg_backend_pid = pg_catalog.pg_backend_pid()$$, ARRAY[1::BIGINT], 'a connection is recorded once');
SELECT
  throws_like ($$CALL log_insert_with_retry('system connection', NULL, 'connection registered', '1.0', '{"pg_backend_pid":1,"pg_backend_start":"2000-01-01T00:00:00Z"}'::JSONB, NULL)$$, '%only the system appends%', 'a client cannot append a connection registered event');
SELECT
  throws_like ($$CALL log_insert('system connection', NULL, 'connection registered', '1.0', '{"pg_backend_pid":1,"channel_token":"00000000-0000-4000-8000-000000000001"}'::JSONB)$$, '%invalid contract%', 'a connection registered event names the process ID and the start time');
SELECT
  ok (has_function_privilege('writer_log', 'connections_current()', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'connections_current()', 'EXECUTE')
    AND has_function_privilege('writer_log', 'connections_identify(NUMERIC,TEXT)', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'connections_identify(NUMERIC,TEXT)', 'EXECUTE')
    AND NOT has_table_privilege('writer_log', 'connections', 'SELECT'),
    'a client reaches only its own connection; the table is private');
SELECT
  lives_ok ($test$DO $do$
DECLARE
  first_id NUMERIC;
  second_id NUMERIC;
  channel TEXT;
BEGIN
  CALL connections_identify (first_id, channel);
  CALL connections_identify (second_id, channel);
  IF first_id IS NULL OR first_id IS DISTINCT FROM second_id OR first_id IS DISTINCT FROM connections_current () THEN
    RAISE EXCEPTION 'connections_identify returned % then %', first_id, second_id;
  END IF;
END;
$do$$test$, 'connections_identify returns the recorded connection, and the same ID again');
SELECT
  ok
  (
    (
      SELECT
        s.setconfig @> ARRAY['tcp_keepalives_idle=30', 'tcp_keepalives_interval=10', 'tcp_keepalives_count=3', 'tcp_user_timeout=60000']
      FROM
        pg_catalog.pg_db_role_setting AS s
        INNER JOIN pg_catalog.pg_database AS d ON d.oid = s.setdatabase
      WHERE
        d.datname = pg_catalog.current_database()
        AND s.setrole = 0
    ),
      'the database has keepalive defaults, so the server ends the process of a failed client'
  );
SELECT
  finish ();
ROLLBACK;
