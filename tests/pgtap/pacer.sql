BEGIN;
SELECT
  plan (22);
-- The pacer is one system job for all paced and due work (RFC 0035). One run is always active, and
-- steps the groups that need it, one group in each transaction.
SELECT
  results_eq ($$SELECT schedule, command, active FROM cron.job WHERE jobname = 'pacer'$$, $$VALUES ('1 second'::TEXT, 'CALL consumer_queues_pace ()'::TEXT, TRUE)$$, 'the pacer job starts the next run one second after a start, or at the end of a longer run');
SELECT
  ok
  (
    (
      SELECT
        p.prosrc LIKE '%consumer_queues_step_groups (pg_catalog.clock_timestamp())%'
        AND p.prosrc ~ 'started_at := pg_catalog\.clock_timestamp\(\);\s+CALL consumer_queues_step \(stepped, started_at\);'
        AND p.prosrc ~ 'started_at := pg_catalog\.clock_timestamp\(\);\s+CALL schedules_run \(running, started_at, published\);'
        AND p.prosrc ~ 'IF NOT progressed THEN\s+PERFORM\s+pg_catalog\.pg_sleep\(consumer_queues_pace_sleep \(round_at, pg_catalog\.clock_timestamp\(\)\)\);'
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.proname = 'consumer_queues_pace'
    ), 'the pacer reads the clock directly before each schedule run and each group step, gives it to them, and sleeps only after a round with no progress'
  );
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.pg_get_function_arguments(p.oid)
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.proname = 'consumer_queues_pace'
    ), 'IN run_for interval DEFAULT NULL::interval', 'the pacer runs with no end, unless a test gives a time'
  );
SELECT
  throws_ok ($$CALL consumer_queues_pace ()$$, '2D000', NULL, 'the pacer commits between steps, so it runs only as the job');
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
  pg_catalog.unnest(ARRAY['1000000000209', '1000000000210'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-pacer","event":"created","schema":{"type":"object"}}'::JSONB);
-- A paced group with a full window and waiting work.
CALL log_insert ('system consumer coordination', 'qa-pacer-paced', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-pacer-paced","aggregate":"qa-pacer","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-pacer-paced', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-pacer-paced","events":1,"seconds":60}'::JSONB);
CALL consumers_register ('qa-pacer-paced', '1000000000209');
CALL consumers_register ('qa-pacer-paced', '1000000000210');
-- An unpaced group whose work waits only for a consumer: the live path assigns it.
CALL log_insert ('system consumer coordination', 'qa-pacer-unpaced', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-pacer-unpaced","aggregate":"qa-pacer","event":"created","version":"1.0"}'::JSONB);
CALL log_insert_and_queue ('qa-pacer', '1', 'created', '1.0', '{}'::JSONB);
CALL log_insert_and_queue ('qa-pacer', '1', 'created', '1.0', '{}'::JSONB);
SELECT
  results_eq ($$SELECT consumer_group_name, COUNT(consumer_id)::INTEGER, COUNT(*)::INTEGER FROM consumer_queues WHERE consumer_group_name LIKE 'qa-pacer-%' GROUP BY 1 ORDER BY 1$$, $$VALUES ('qa-pacer-paced', 1, 2), ('qa-pacer-unpaced', 0, 2)$$, 'the paced group has a full window and waiting work, and the unpaced group no consumer');
SELECT
  is_empty ($$SELECT pg_catalog.unnest(consumer_queues_step_groups (pg_catalog.clock_timestamp())) AS consumer_group_name INTERSECT SELECT pg_catalog.unnest(ARRAY['qa-pacer-paced', 'qa-pacer-unpaced'])$$, 'a paced group with a full window, and an unpaced group, are not stepped');
-- Due work in a group without a subscription, and work with a deadline in another.
DO $$
DECLARE
  published NUMERIC;
  appended NUMERIC;
BEGIN
  CALL log_insert ('qa-pacer', '1', 'created', '1.0', '{}'::JSONB, published);
  CALL log_insert ('system consumer coordination', published::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (published), 'aggregate', 'qa-pacer', 'consumer_group_names', '["qa-pacer-due"]'::JSONB, 'due_at', pg_catalog.to_char(pg_catalog.timezone('UTC', pg_catalog.now() + INTERVAL '1 hour'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')), appended);
  published := NULL;
  appended := NULL;
  CALL log_insert ('qa-pacer', '1', 'created', '1.0', '{}'::JSONB, published);
  CALL log_insert ('system consumer coordination', published::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (published), 'aggregate', 'qa-pacer', 'consumer_group_names', '["qa-pacer-late"]'::JSONB, 'deadline_at', pg_catalog.to_char(pg_catalog.timezone('UTC', pg_catalog.now() + INTERVAL '2 hours'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')), appended);
END;
$$;
SELECT
  is_empty ($$SELECT pg_catalog.unnest(consumer_queues_step_groups (pg_catalog.clock_timestamp())) AS consumer_group_name INTERSECT SELECT pg_catalog.unnest(ARRAY['qa-pacer-due', 'qa-pacer-late'])$$, 'work that is not due, and a deadline that has not passed, are not stepped');
SELECT
  results_eq ($$SELECT consumer_group_name FROM pg_catalog.unnest(consumer_queues_step_groups (pg_catalog.clock_timestamp() + INTERVAL '61 seconds')) AS listed (consumer_group_name) WHERE consumer_group_name LIKE 'qa-pacer-%'$$, $$VALUES ('qa-pacer-paced')$$, 'a paced group is stepped when its window has room');
SELECT
  results_eq ($$SELECT consumer_group_name FROM pg_catalog.unnest(consumer_queues_step_groups (pg_catalog.now() + INTERVAL '3 hours')) AS listed (consumer_group_name) WHERE consumer_group_name LIKE 'qa-pacer-%'$$, $$VALUES ('qa-pacer-due'), ('qa-pacer-late'), ('qa-pacer-paced')$$, 'groups with due work or a passed deadline are stepped, each once, in name order');
SELECT
  ok (NOT has_function_privilege('writer_log', 'consumer_queues_step_groups(TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumer_queues_step_groups(TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queues_pace(INTERVAL)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumer_queues_pace(INTERVAL)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queues_past_deadline(TEXT,TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumer_queues_past_deadline(TEXT,TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queues_pace_pause(INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumer_queues_pace_pause(INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queues_pace_sleep(TIMESTAMPTZ,TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumer_queues_pace_sleep(TIMESTAMPTZ,TIMESTAMPTZ)', 'EXECUTE'),
    'the pacer, its list, its pause and its sleep are private');
-- The sleep after a round with no progress (RFC 0035, design T1). The clocks are arguments, so no
-- test waits. The times are read from the rows, and the clocks are set around them.
DELETE FROM consumer_queues
WHERE consumer_group_name NOT LIKE 'qa-pacer-%';
DELETE FROM schedules;
CREATE FUNCTION pg_temp.qa_sleep (at TIMESTAMPTZ, BEFORE INTERVAL, round INTERVAL DEFAULT '1 millisecond')
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.round(consumer_queues_pace_sleep (at - BEFORE - round, at - BEFORE)::NUMERIC, 3);
$$;
CREATE FUNCTION pg_temp.qa_due (group_name TEXT)
  RETURNS TIMESTAMPTZ
  LANGUAGE sql
  AS $$
  SELECT
    COALESCE(q.consumer_due_queued_event, q.consumer_deadline_queued_event)
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = $1;
$$;
SELECT
  IS (pg_temp.qa_sleep (pg_temp.qa_due ('qa-pacer-due'), '10 minutes'),
    0.100,
    'with no near time, the pacer sleeps 100 ms');
SELECT
  IS (pg_temp.qa_sleep (pg_temp.qa_due ('qa-pacer-due'), '40 milliseconds'),
    0.040,
    'the pacer sleeps until the next due time');
SELECT
  IS (pg_temp.qa_sleep (pg_temp.qa_due ('qa-pacer-late'), '40 milliseconds'),
    0.040,
    'the pacer sleeps until the next deadline');
SELECT
  IS (pg_temp.qa_sleep (pg_temp.qa_due ('qa-pacer-due'), '-5 milliseconds', '10 milliseconds'),
    0.010,
    'a time that passed during the round gives the shortest sleep, 10 ms');
SELECT
  IS (pg_temp.qa_sleep (pg_temp.qa_due ('qa-pacer-due'), '-5 milliseconds'),
    0.100,
    'work that already waited before the round gives no wake-up');
SELECT
  IS (pg_temp.qa_sleep (pace_assigned[1] + INTERVAL '60 seconds', '40 milliseconds'),
    0.040,
    'the pacer sleeps until a slot of a full window is free')
FROM
  consumer_group_paces
WHERE
  consumer_group_name = 'qa-pacer-paced';
CALL log_insert ('system consumer coordination', 'qa-pacer-sleep', 'schedule registered', '1.0', '{"schedule_name":"qa-pacer-sleep","aggregate":"qa-pacer","root":"1","event":"created","version":"1.0","body":{},"due_at":"2090-01-01T00:00:00.000000Z","interval_seconds":60}'::JSONB);
SELECT
  IS (pg_temp.qa_sleep ('2090-01-01T00:00:00Z', '40 milliseconds'),
    0.040,
    'the pacer sleeps until the next run of a schedule');
-- The pause after a failure, as a pure function: 0.2 s after the first failure, doubled after
-- each next one, at most 10 s (RFC 0035, SOP 0021). The pacer uses it for schedules and groups.
SELECT
  results_eq ($$SELECT consumer_queues_pace_pause (failures) FROM pg_catalog.generate_series(1, 9) AS failures ORDER BY failures$$, $$VALUES (INTERVAL '0.2 seconds'), (INTERVAL '0.4 seconds'), (INTERVAL '0.8 seconds'), (INTERVAL '1.6 seconds'), (INTERVAL '3.2 seconds'), (INTERVAL '6.4 seconds'), (INTERVAL '10 seconds'), (INTERVAL '10 seconds'), (INTERVAL '10 seconds')$$, 'the pause after a failure is 0.2 s, doubled after each failure, at most 10 s');
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.array_length(pg_catalog.string_to_array(p.prosrc, 'consumer_queues_pace_pause (failures)'), 1) - 1 = 2
        AND p.prosrc NOT LIKE '%2 ^ failures%'
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.proname = 'consumer_queues_pace'
    ), 'the pacer takes the pause of a failed schedule and of a failed group from the function'
  );
-- The DEBUG message of a failed try gives its start, its failure and the next time, in this
-- order. The probes parse this form (qa/pacer-tries.js, issue #23). The arguments are checked
-- too: a message that gives failed_at as the start has the same format string.
SELECT
  ok
  (
    (
      SELECT
        p.prosrc ~ $re$the pacer step of group % started at % and failed at %, try %: the next try is not before %',\s*stepped,\s*pg_catalog\.to_char\(pg_catalog\.timezone\('UTC',\s*started_at\),[^;]*?pg_catalog\.to_char\(pg_catalog\.timezone\('UTC',\s*failed_at\),[^;]*?,\s*failures,\s*pg_catalog\.to_char\(pg_catalog\.timezone\('UTC',\s*retry_at\)$re$
        AND p.prosrc ~ $re$the pacer run of schedule % started at % and failed at %, try %: the next try is not before %',\s*running,\s*pg_catalog\.to_char\(pg_catalog\.timezone\('UTC',\s*started_at\),[^;]*?pg_catalog\.to_char\(pg_catalog\.timezone\('UTC',\s*failed_at\),[^;]*?,\s*failures,\s*pg_catalog\.to_char\(pg_catalog\.timezone\('UTC',\s*retry_at\)$re$
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.proname = 'consumer_queues_pace'
    ), 'the DEBUG message of a failed try gives its start, its failure and the earliest time of the next try, in this order'
  );
-- An unpace assigns the waiting work of the group at once: the paced group has a free
-- consumer and waiting work (developer).
CALL log_insert_with_retry ('system consumer coordination', 'qa-pacer-paced', 'consumer group unpaced', '1.0', '{"consumer_group_name":"qa-pacer-paced"}'::JSONB, NULL);
SELECT
  is_empty ($$SELECT FROM consumer_group_paces WHERE consumer_group_name = 'qa-pacer-paced'$$, 'the unpace removes the pace');
SELECT
  results_eq ($$SELECT COUNT(consumer_id)::INTEGER, COUNT(*)::INTEGER FROM consumer_queues WHERE consumer_group_name = 'qa-pacer-paced'$$, $$VALUES (2, 2)$$, 'the unpace assigns the waiting work of the group at once');
SELECT
  finish ();
ROLLBACK;
