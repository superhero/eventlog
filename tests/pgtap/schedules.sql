BEGIN;
SELECT
  plan (33);
-- A schedule publishes a stored event at a due time, and again after each interval (RFC 0035).
-- The pacer runs it in the live path, and a test gives the run a clock. The projections read
-- no clock and create no job.
CREATE ROLE qa_schedule_writer NOLOGIN IN ROLE writer_log;
CREATE ROLE qa_schedule_publisher NOLOGIN IN ROLE publisher_log;
CREATE ROLE qa_schedule_writer_scheduler NOLOGIN IN ROLE writer_log;
GRANT scheduler_log TO qa_schedule_writer_scheduler;
CREATE ROLE qa_schedule_scheduler NOLOGIN IN ROLE publisher_log;
GRANT scheduler_log TO qa_schedule_scheduler;
-- Runs the statement as the role. Returns the SQLSTATE, or NULL if the call did not fail.
CREATE FUNCTION pg_temp.qa_as (role_name TEXT, statement TEXT)
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  state TEXT;
BEGIN
  EXECUTE pg_catalog.format('SET SESSION AUTHORIZATION %I', role_name);
  EXECUTE statement;
  RESET SESSION AUTHORIZATION;
  RETURN NULL;
EXCEPTION
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS state = returned_sqlstate;
    RETURN state;
END;
$$;
-- A time as a body stores it: UTC, with microseconds.
CREATE FUNCTION pg_temp.qa_utc (value TIMESTAMPTZ)
  RETURNS TEXT
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.to_char(pg_catalog.timezone('UTC', value), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$$;
-- The published runs of a schedule, oldest first.
CREATE FUNCTION pg_temp.qa_runs (registration NUMERIC)
  RETURNS TABLE
  (
    event_id NUMERIC,
    due_at TEXT
  )
  LANGUAGE sql
  AS $$
  SELECT
    (e.event_body ->> 'event_id')::NUMERIC,
    e.event_body ->> 'due_at'
  FROM
    log AS e
  WHERE
    e.aggregate = 'system consumer coordination'
    AND e.event = 'schedule run'
    AND (e.event_body ->> 'schedule_event_id')::NUMERIC = registration
  ORDER BY
    e.event_id;
$$;
CREATE FUNCTION pg_temp.qa_registration (schedule_name TEXT)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    s.schedule_event_id
  FROM
    schedules AS s
  WHERE
    s.schedule_name = qa_registration.schedule_name;
$$;
-- Stand-in connections are the consumers (ADR B05).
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
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
SELECT
  t.id::NUMERIC,
  a.pid,
  a.backend_start,
  SESSION_USER,
  'qa_channel_' || t.id
FROM
  pg_catalog.unnest(ARRAY['1000000000225'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-schedule","event":"created","schema":{"type":"object","required":["kind"]}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-schedule","event":"unused","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-schedule', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-schedule","aggregate":"qa-schedule","event":"created","version":"1.0"}'::JSONB);
CALL consumers_register ('qa-schedule', '1000000000225');
CREATE TEMPORARY TABLE qa_jobs AS
SELECT
  COUNT(*)::INTEGER AS count
FROM
  cron.job;
-- A schedule that missed three runs, with a deadline of 10 minutes for each run.
CALL log_insert ('system consumer coordination', 'qa-daily', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', ' QA-Daily ', 'aggregate', ' QA-Schedule', 'root', '1', 'event', 'Created', 'version', '1.0', 'body', '{"kind":"daily"}'::JSONB, 'due_at', pg_temp.qa_utc (pg_catalog.now() - INTERVAL '150 minutes'), 'interval_seconds', 3600, 'deadline_seconds', 600));
SELECT
  results_eq ($$SELECT schedule_name, aggregate, event, version, event_body, schedule_next_due_at, schedule_interval_seconds, schedule_deadline_seconds FROM schedules$$, $$VALUES ('qa-daily', 'qa-schedule', 'created', '1.0', '{"kind":"daily"}'::JSONB, pg_catalog.now() - INTERVAL '150 minutes', 3600, 600)$$, 'schedule registered stores the normalized schedule, with its first run at its due time');
CREATE TEMPORARY TABLE qa_daily AS
SELECT
  pg_temp.qa_registration ('qa-daily') AS schedule_event_id;
CREATE FUNCTION pg_temp.qa_daily ()
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    d.schedule_event_id
  FROM
    qa_daily AS d;
$$;
SELECT
  results_eq ($$SELECT event, event_body ->> 'schedule_name' FROM log WHERE event_id = (SELECT schedule_event_id FROM qa_daily)$$, $$VALUES ('schedule registered', ' QA-Daily ')$$, 'the schedule keeps its registration event');
SELECT
  is_empty ($$SELECT 1 FROM log WHERE event = 'schedule run' UNION ALL SELECT 1 FROM log WHERE aggregate = 'qa-schedule'$$, 'the registration publishes nothing, although its time has passed');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM cron.job$$, $$SELECT count FROM qa_jobs$$, 'the registration creates no job');
SELECT
  throws_ok ($$CALL schedules_run ('qa-daily', NULL)$$, '22004', NULL, 'a run needs a clock');
-- The first run.
CREATE TEMPORARY TABLE qa_first AS
SELECT
  NULL::NUMERIC AS event_id;
CREATE FUNCTION pg_temp.qa_first ()
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    f.event_id
  FROM
    qa_first AS f;
$$;
DO $$
DECLARE
  published NUMERIC;
BEGIN
  CALL schedules_run ('QA-Daily', pg_catalog.now(), published);
  UPDATE
    qa_first
  SET
    event_id = published;
END;
$$;
SELECT
  results_eq ($$SELECT aggregate, event, version, event_body FROM log WHERE event_id = (SELECT event_id FROM qa_first)$$, $$VALUES ('qa-schedule', 'created', '1.0', '{"kind":"daily"}'::JSONB)$$, 'a run publishes the stored event');
SELECT
  results_eq ($$SELECT event_body ->> 'due_at', event_body ->> 'deadline_at', event_body -> 'consumer_group_names' FROM log WHERE event = 'event queued' AND (event_body ->> 'event_id')::NUMERIC = (SELECT event_id FROM qa_first)$$, $$VALUES (pg_temp.qa_utc (pg_catalog.now() - INTERVAL '150 minutes'), pg_temp.qa_utc (pg_catalog.now() - INTERVAL '140 minutes'), '["qa-schedule"]'::JSONB)$$, 'the run is queued at its due time, with the deadline after it');
SELECT
  results_eq ($$SELECT * FROM pg_temp.qa_runs (pg_temp.qa_registration ('qa-daily'))$$, $$SELECT event_id, pg_temp.qa_utc (pg_catalog.now() - INTERVAL '150 minutes') FROM qa_first$$, 'schedule run names the schedule, the published event and its due time');
SELECT
  results_eq ($$SELECT schedule_next_due_at FROM schedules WHERE schedule_name = 'qa-daily'$$, $$VALUES (pg_catalog.now() - INTERVAL '90 minutes')$$, 'the next run is due one interval after the due time of the run, not after the time it ran');
-- The missed runs, one in each call.
DO $$
DECLARE
  published NUMERIC;
BEGIN
  FOR i IN 1..3 LOOP
    published := NULL;
    CALL schedules_run ('qa-daily', pg_catalog.now(), published);
  END LOOP;
END;
$$;
SELECT
  results_eq ($$SELECT due_at FROM pg_temp.qa_runs (pg_temp.qa_registration ('qa-daily'))$$, $$VALUES (pg_temp.qa_utc (pg_catalog.now() - INTERVAL '150 minutes')), (pg_temp.qa_utc (pg_catalog.now() - INTERVAL '90 minutes')), (pg_temp.qa_utc (pg_catalog.now() - INTERVAL '30 minutes'))$$, 'missed runs all run, in order, and a run that is not due yet does not');
SELECT
  results_eq ($$SELECT schedule_next_due_at FROM schedules WHERE schedule_name = 'qa-daily'$$, $$VALUES (pg_catalog.now() + INTERVAL '30 minutes')$$, 'the next run waits for its time');
CALL consumer_queues_step ('qa-schedule', pg_catalog.clock_timestamp());
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER, COUNT(q.consumer_expired_queued_event)::INTEGER FROM pg_temp.qa_runs (pg_temp.qa_registration ('qa-daily')) AS r JOIN consumer_queues AS q USING (event_id)$$, $$VALUES (3, 3)$$, 'the step expires the runs whose deadline has passed');
-- A replay applies stored runs: a run that is not the next one fails.
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', 'qa-daily', 'schedule run', '1.0', pg_catalog.jsonb_build_object('schedule_event_id', event_id_text (pg_temp.qa_registration ('qa-daily')), 'event_id', event_id_text (pg_temp.qa_first ()), 'due_at', pg_temp.qa_utc (pg_catalog.now() - INTERVAL '150 minutes')))$$, '55000', NULL, 'a run is applied only once');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', 'qa-daily', 'schedule run', '1.0', pg_catalog.jsonb_build_object('schedule_event_id', event_id_text (pg_temp.qa_registration ('qa-daily')), 'event_id', event_id_text (pg_temp.qa_registration ('qa-daily')), 'due_at', pg_temp.qa_utc (pg_catalog.now() + INTERVAL '30 minutes')))$$, '55000', NULL, 'a run must name the published event of the schedule');
-- A schedule without a deadline, due later.
CALL log_insert ('system consumer coordination', 'qa-hourly', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-hourly', 'aggregate', 'qa-schedule', 'root', '1', 'event', 'created', 'version', '1.0', 'body', '{"kind":"hourly"}'::JSONB, 'due_at', pg_temp.qa_utc (pg_catalog.now() + INTERVAL '1 hour'), 'interval_seconds', 60));
CREATE TEMPORARY TABLE qa_hourly AS
SELECT
  NULL::NUMERIC AS early,
  NULL::NUMERIC AS late;
DO $$
DECLARE
  published NUMERIC;
BEGIN
  CALL schedules_run ('qa-hourly', pg_catalog.now(), published);
  UPDATE
    qa_hourly
  SET
    early = published;
  published := NULL;
  CALL schedules_run ('qa-hourly', pg_catalog.now() + INTERVAL '61 minutes', published);
  UPDATE
    qa_hourly
  SET
    late = published;
END;
$$;
SELECT
  results_eq ($$SELECT early IS NULL, late IS NOT NULL FROM qa_hourly$$, $$VALUES (TRUE, TRUE)$$, 'a schedule runs only once its due time has passed');
SELECT
  results_eq ($$SELECT event_body ? 'deadline_at' FROM log WHERE event = 'event queued' AND (event_body ->> 'event_id')::NUMERIC = (SELECT late FROM qa_hourly)$$, ARRAY[FALSE], 'a run of a schedule without a deadline has no deadline');
CALL consumer_queues_step ('qa-schedule', pg_catalog.now() + INTERVAL '61 minutes');
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE event_id = (SELECT late FROM qa_hourly)$$, ARRAY['1000000000225'::NUMERIC], 'the step assigns the run after its due time');
-- Removal stops the runs, and keeps the published ones.
CALL log_insert ('system consumer coordination', 'qa-hourly', 'schedule removed', '1.0', '{"schedule_name":" QA-Hourly"}'::JSONB);
SELECT
  is_empty ($$SELECT FROM schedules WHERE schedule_name = 'qa-hourly'$$, 'schedule removed deletes the schedule');
DO $$
DECLARE
  published NUMERIC;
BEGIN
  CALL schedules_run ('qa-hourly', pg_catalog.now() + INTERVAL '1 day', published);
  IF published IS NOT NULL THEN
    RAISE EXCEPTION 'a removed schedule ran';
  END IF;
END;
$$;
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM consumer_queues WHERE event_id = (SELECT late FROM qa_hourly)$$, ARRAY[1], 'a removed schedule does not run, and its published run stays queued');
SELECT
  lives_ok ($$CALL log_insert ('system consumer coordination', 'qa-missing', 'schedule removed', '1.0', '{"schedule_name":"qa-missing"}'::JSONB)$$, 'removing a schedule that does not exist succeeds');
-- A second registration with the same name replaces the schedule.
CALL log_insert ('system consumer coordination', 'qa-daily', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-daily', 'aggregate', 'qa-schedule', 'root', '1', 'event', 'created', 'version', '1.0', 'body', '{"kind":"weekly"}'::JSONB, 'due_at', pg_temp.qa_utc (pg_catalog.now() + INTERVAL '1 day'), 'interval_seconds', 604800));
SELECT
  results_eq ($$SELECT event_body, schedule_next_due_at, schedule_interval_seconds, schedule_deadline_seconds, schedule_event_id <> (SELECT schedule_event_id FROM qa_daily) FROM schedules WHERE schedule_name = 'qa-daily'$$, $$VALUES ('{"kind":"weekly"}'::JSONB, pg_catalog.now() + INTERVAL '1 day', 604800, NULL::INTEGER, TRUE)$$, 'a second registration replaces the schedule');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', 'qa-daily', 'schedule run', '1.0', pg_catalog.jsonb_build_object('schedule_event_id', event_id_text (pg_temp.qa_daily ()), 'event_id', event_id_text (pg_temp.qa_first ()), 'due_at', pg_temp.qa_utc (pg_catalog.now() + INTERVAL '30 minutes')))$$, '55000', NULL, 'a run of a replaced registration fails');
-- What a registration rejects.
SELECT
  throws_like ($$CALL log_insert ('system consumer coordination', 'qa-bad', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-bad', 'aggregate', 'qa-schedule', 'root', '1', 'event', 'created', 'version', '9.0', 'body', '{"kind":"x"}'::JSONB, 'due_at', pg_temp.qa_utc (pg_catalog.now()), 'interval_seconds', 60))$$, '%no contract for qa-schedule/created/9.0%', 'a schedule needs a registered contract version');
SELECT
  throws_like ($$CALL log_insert ('system consumer coordination', 'qa-bad', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-bad', 'aggregate', 'qa-schedule', 'root', '1', 'event', 'created', 'version', '1.0', 'body', '{}'::JSONB, 'due_at', pg_temp.qa_utc (pg_catalog.now()), 'interval_seconds', 60))$$, '%invalid contract%', 'the stored body must satisfy its contract');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', 'qa-bad', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-bad', 'aggregate', 'system Consumer Coordination', 'root', '1', 'event', 'consumer group unpaced', 'version', '1.0', 'body', '{"consumer_group_name":"g"}'::JSONB, 'due_at', pg_temp.qa_utc (pg_catalog.now()), 'interval_seconds', 60))$$, '42501', NULL, 'a system event cannot be scheduled');
CALL log_insert ('system consumer coordination', 'qa-unused', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-unused', 'aggregate', 'qa-schedule', 'root', '1', 'event', 'unused', 'version', '1.0', 'body', '{}'::JSONB, 'due_at', pg_temp.qa_utc (pg_catalog.now() + INTERVAL '1 day'), 'interval_seconds', 60));
SELECT
  throws_ok ($$CALL log_insert ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa-schedule","event":"unused","version":"1.0"}'::JSONB)$$, '23503', NULL, 'a contract cannot be removed while a schedule uses it');
-- Who registers and removes schedules.
SELECT
  IS (pg_temp.qa_as ('qa_schedule_writer', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-writer', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-writer', 'aggregate', 'qa-schedule', 'root', '1', 'event', 'created', 'version', '1.0', 'body', '{"kind":"x"}'::JSONB, 'due_at', '2026-11-29T10:00:00Z', 'interval_seconds', 60), NULL)$$),
    '42501',
    'a writer cannot register a schedule');
SELECT
  IS (pg_temp.qa_as ('qa_schedule_writer', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-unused', 'schedule removed', '1.0', '{"schedule_name":"qa-unused"}'::JSONB, NULL)$$),
    '42501',
    'a writer cannot remove a schedule');
SELECT
  IS (pg_temp.qa_as ('qa_schedule_publisher', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-publisher', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-publisher', 'aggregate', 'qa-schedule', 'root', '1', 'event', 'created', 'version', '1.0', 'body', '{"kind":"x"}'::JSONB, 'due_at', '2026-11-29T10:00:00Z', 'interval_seconds', 60), NULL)$$),
    '42501',
    'a publisher that is not a scheduler cannot register a schedule');
SELECT
  IS (pg_temp.qa_as ('qa_schedule_writer_scheduler', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-publisher', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-publisher', 'aggregate', 'qa-schedule', 'root', '1', 'event', 'created', 'version', '1.0', 'body', '{"kind":"x"}'::JSONB, 'due_at', '2026-11-29T10:00:00Z', 'interval_seconds', 60), NULL)$$),
    '42501',
    'a scheduler that is not a publisher cannot register a schedule');
SELECT
  IS (pg_temp.qa_as ('qa_schedule_scheduler', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-publisher', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-publisher', 'aggregate', 'qa-schedule', 'root', '1', 'event', 'created', 'version', '1.0', 'body', '{"kind":"x"}'::JSONB, 'due_at', '2026-11-29T10:00:00Z', 'interval_seconds', 60), NULL)$$), NULL, 'a publisher with scheduler_log registers a schedule');
SELECT
  IS (pg_temp.qa_as ('qa_schedule_scheduler', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-publisher', 'schedule removed', '1.0', '{"schedule_name":"qa-publisher"}'::JSONB, NULL)$$), NULL, 'a publisher with scheduler_log removes a schedule');
SELECT
  ok (NOT has_function_privilege('publisher_log', 'schedules_run(TEXT,TIMESTAMPTZ,NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'schedules_run(TEXT,TIMESTAMPTZ,NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'schedule_lock(TEXT)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'on_schedule_registered(log)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'on_schedule_run(log)', 'EXECUTE'),
    'the run, the lock and the projections are private');
SELECT
  finish ();
ROLLBACK;
