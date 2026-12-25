BEGIN;
SELECT
  plan (3);
-- An earlier connection had the process ID of this session and closed. Its registration is
-- the stored event, with the start time of that connection. This session has not appended yet.
SET LOCAL ROLE owner_log;
DO $$
DECLARE
  earlier JSONB;
  registered NUMERIC;
BEGIN
  SELECT
    pg_catalog.jsonb_build_object('pg_backend_pid', a.pid, 'pg_backend_start', a.backend_start - INTERVAL '1 hour', 'channel_token', pg_catalog.gen_random_uuid ()) INTO earlier
  FROM
    log_administrator.connection_starts (pg_catalog.pg_backend_pid()) AS a;
  CALL log_insert ('system connection', NULL, 'connection registered', '1.0', earlier, registered);
END;
$$;
RESET ROLE;
SELECT
  lives_ok ($$
    DO $do$
    DECLARE
      identified NUMERIC;
      channel TEXT;
    BEGIN
      CALL connections_identify(identified, channel);
      PERFORM pg_catalog.set_config('qa.identified', identified::TEXT, TRUE);
    END;
    $do$ $$, 'the new connection with the reused process ID identifies itself');
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM connections WHERE pg_backend_pid = pg_catalog.pg_backend_pid()$$, ARRAY[2::BIGINT], 'a new connection is recorded beside the earlier one');
SELECT
  results_eq ($$SELECT (l.event_body ->> 'pg_backend_start')::TIMESTAMPTZ = a.backend_start FROM log AS l CROSS JOIN pg_catalog.pg_stat_activity AS a WHERE a.pid = pg_catalog.pg_backend_pid() AND l.event_id = pg_catalog.current_setting('qa.identified')::NUMERIC AND l.event = 'connection registered'$$, ARRAY[TRUE], 'the new "connection registered" event has the start time of the new connection');
SELECT
  finish ();
ROLLBACK;
