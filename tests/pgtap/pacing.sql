BEGIN;
SELECT
  plan (31);
-- A pace is a sliding window: a paced group gets at most `events` assignments in any
-- `seconds` (RFC 0035).
SELECT
  lives_ok ($$CALL contract_validate ('system consumer coordination', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-paced","events":5,"seconds":1}'::JSONB)$$, 'consumer group paced takes a group, a number of events and a number of seconds');
SELECT
  throws_like ($$CALL contract_validate ('system consumer coordination', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-paced","events":0,"seconds":1}'::JSONB)$$, '%invalid contract%', 'a pace allows at least one event');
SELECT
  throws_like ($$CALL contract_validate ('system consumer coordination', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-paced","events":1001,"seconds":1}'::JSONB)$$, '%invalid contract%', 'a pace allows at most 1000 events, so the window row stays small');
SELECT
  throws_like ($$CALL contract_validate ('system consumer coordination', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-paced","events":5,"seconds":0.5}'::JSONB)$$, '%invalid contract%', 'a pace counts whole seconds');
SELECT
  lives_ok ($$CALL contract_validate ('system consumer coordination', 'consumer group unpaced', '1.0', '{"consumer_group_name":"qa-paced"}'::JSONB)$$, 'consumer group unpaced takes only the group');
SELECT
  throws_like ($$CALL contract_validate ('system consumer coordination', 'consumer group unpaced', '1.0', '{"consumer_group_name":"qa-paced","events":5}'::JSONB)$$, '%invalid contract%', 'consumer group unpaced takes no other property');
-- The window projections. Events are appended directly, so the assignment does not decide.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-paced","event":"created","schema":{"type":"object"}}'::JSONB);
CREATE TEMPORARY TABLE qa_paced
(
  n SERIAL,
  event_id UUID
);
DO $$
DECLARE
  published UUID;
BEGIN
  FOR i IN 1..4 LOOP
    published := NULL;
    CALL log_insert ('qa-paced', '1', 'created', '1.0', '{}'::JSONB, published);
    INSERT INTO qa_paced (event_id)
      VALUES (published);
  END LOOP;
END;
$$;
CREATE FUNCTION pg_temp.qa_event (item INTEGER)
  RETURNS UUID
  LANGUAGE sql
  AS $$
  SELECT
    p.event_id
  FROM
    qa_paced AS p
  WHERE
    p.n = item;
$$;
-- The time of the last coordination event that names the given event.
CREATE FUNCTION pg_temp.qa_time (item INTEGER, event TEXT)
  RETURNS TIMESTAMPTZ
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.uuid_extract_timestamp (e.event_id)
  FROM
    log AS e
  WHERE
    e.aggregate = 'system consumer coordination'
    AND e.event = qa_time.event
    AND (e.event_body ->> 'event_id')::UUID = pg_temp.qa_event (item)
  ORDER BY
    e.event_id DESC
  LIMIT 1;
$$;
CALL log_insert ('system consumer coordination', 'qa-paced', 'consumer group paced', '1.0', '{"consumer_group_name":" QA-Paced ","events":2,"seconds":60}'::JSONB);
SELECT
  results_eq ($$SELECT consumer_group_name, pace_events, pace_seconds, pace_assigned FROM consumer_group_paces WHERE consumer_group_name = 'qa-paced'$$, $$VALUES ('qa-paced', 2, 60, '{}'::TIMESTAMPTZ[])$$, 'a paced group has a normalized row with its pace, and no times yet');
-- Event 1 waits in both groups. Event 2 is queued with a consumer in the paced group only.
CALL log_insert ('system consumer coordination', (pg_temp.qa_event (1))::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (1), 'aggregate', 'qa-paced', 'consumer_group_names', '["qa-paced","qa-plain"]'::JSONB));
SELECT
  results_eq ($$SELECT pace_assigned FROM consumer_group_paces WHERE consumer_group_name = 'qa-paced'$$, $$VALUES ('{}'::TIMESTAMPTZ[])$$, 'work that waits changes no window');
CALL log_insert ('system consumer coordination', (pg_temp.qa_event (2))::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (2), 'aggregate', 'qa-paced', 'consumer_group_names', '["qa-paced","qa-plain"]'::JSONB, 'consumer_ids', '["00000000-0000-0000-0000-0000000000a1",null]'::JSONB));
SELECT
  results_eq ($$SELECT pace_assigned FROM consumer_group_paces WHERE consumer_group_name = 'qa-paced'$$, $$SELECT ARRAY[pg_temp.qa_time (2, 'event queued')]$$, 'event queued with a consumer adds the time of its event ID to the window');
CALL log_insert ('system consumer coordination', (pg_temp.qa_event (1))::TEXT, 'event assigned', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (1), 'consumer_group_names', '["qa-paced","qa-plain"]'::JSONB, 'consumer_ids', '["00000000-0000-0000-0000-0000000000a2","00000000-0000-0000-0000-0000000000a2"]'::JSONB));
SELECT
  results_eq ($$SELECT pace_assigned FROM consumer_group_paces WHERE consumer_group_name = 'qa-paced'$$, $$SELECT ARRAY[pg_temp.qa_time (2, 'event queued'), pg_temp.qa_time (1, 'event assigned')]$$, 'event assigned adds the time of its event ID to the window');
SELECT
  is_empty ($$SELECT 1 FROM consumer_group_paces WHERE consumer_group_name = 'qa-plain'$$, 'a group that is not paced gets no row');
CALL log_insert ('system consumer coordination', (pg_temp.qa_event (3))::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (3), 'aggregate', 'qa-paced', 'consumer_group_names', '["qa-paced"]'::JSONB, 'consumer_ids', '["00000000-0000-0000-0000-0000000000a3"]'::JSONB));
SELECT
  results_eq ($$SELECT pace_assigned FROM consumer_group_paces WHERE consumer_group_name = 'qa-paced'$$, $$SELECT ARRAY[pg_temp.qa_time (1, 'event assigned'), pg_temp.qa_time (3, 'event queued')]$$, 'the window keeps only the last events times, oldest first');
CALL log_insert ('system consumer coordination', 'qa-paced', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-paced","events":1,"seconds":10}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-paced', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-paced","events":3,"seconds":10}'::JSONB);
SELECT
  results_eq ($$SELECT pace_events, pace_seconds, pace_assigned FROM consumer_group_paces WHERE consumer_group_name = 'qa-paced'$$, $$SELECT 3, 10, ARRAY[pg_temp.qa_time (3, 'event queued')]$$, 'a new pace replaces the old one, and keeps the newest times that fit it');
DO $$
DECLARE
  appended UUID;
BEGIN
  BEGIN
    CALL log_insert ('system consumer coordination', 'qa-rolled', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-rolled","events":1,"seconds":1}'::JSONB, appended);
    RAISE SQLSTATE 'ZX001';
  EXCEPTION
    WHEN SQLSTATE 'ZX001' THEN
      NULL;
  END;
END;
$$;
SELECT
  is_empty ($$SELECT 1 FROM consumer_group_paces WHERE consumer_group_name = 'qa-rolled'$$, 'a rollback removes the pace with its event');
CALL log_insert ('system consumer coordination', 'qa-paced', 'consumer group unpaced', '1.0', '{"consumer_group_name":" QA-PACED"}'::JSONB);
SELECT
  is_empty ($$SELECT 1 FROM consumer_group_paces WHERE consumer_group_name = 'qa-paced'$$, 'consumer group unpaced removes the pace');
SELECT
  lives_ok ($$CALL log_insert ('system consumer coordination', 'qa-never-paced', 'consumer group unpaced', '1.0', '{"consumer_group_name":"qa-never-paced"}'::JSONB)$$, 'unpacing a group that is not paced changes nothing');
-- The assignment respects the window. Five stand-in connections are consumers (ADR B05).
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
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-0000000000b5'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-window","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-window', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-window","aggregate":"qa-window","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-window', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-window","events":2,"seconds":60}'::JSONB);
CALL consumers_register ('qa-window', '00000000-0000-0000-0000-0000000000b1');
CALL consumers_register ('qa-window', '00000000-0000-0000-0000-0000000000b2');
CALL consumers_register ('qa-window', '00000000-0000-0000-0000-0000000000b3');
CALL consumers_register ('qa-window', '00000000-0000-0000-0000-0000000000b4');
CALL consumers_register ('qa-window', '00000000-0000-0000-0000-0000000000b5');
CREATE TEMPORARY TABLE qa_window
(
  n SERIAL,
  event_id UUID
);
CREATE PROCEDURE pg_temp.qa_publish (count INTEGER)
LANGUAGE plpgsql
AS $$
DECLARE
  published UUID;
BEGIN
  FOR i IN 1..count LOOP
    published := NULL;
    CALL log_insert_and_queue ('qa-window', '1', 'created', '1.0', '{}'::JSONB, published);
    INSERT INTO qa_window (event_id)
      VALUES (published);
  END LOOP;
END;
$$;
CREATE FUNCTION pg_temp.qa_owner (item INTEGER)
  RETURNS UUID
  LANGUAGE sql
  AS $$
  SELECT
    q.consumer_id
  FROM
    qa_window AS w
    JOIN consumer_queues AS q USING (event_id)
  WHERE
    w.n = item
    AND q.consumer_group_name = 'qa-window';
$$;
CREATE FUNCTION pg_temp.qa_window_event (item INTEGER)
  RETURNS UUID
  LANGUAGE sql
  AS $$
  SELECT
    w.event_id
  FROM
    qa_window AS w
  WHERE
    w.n = item;
$$;
CALL pg_temp.qa_publish (3);
SELECT
  results_eq ($$SELECT pg_temp.qa_owner (n) IS NOT NULL FROM qa_window ORDER BY n$$, $$VALUES (TRUE), (TRUE), (FALSE)$$, 'a quiet paced group gets its first events at once, and the third waits while three consumers are free');
SELECT
  is_empty ($$SELECT 1 FROM log WHERE event = 'event queued' AND event_body ? 'consumer_ids' AND (event_body ->> 'event_id')::UUID = (SELECT event_id FROM qa_window WHERE n = 3)$$, 'a publication counts its own choice, so the third event queued lists no consumer');
CALL consumer_queues_step ('qa-window', pg_catalog.clock_timestamp());
SELECT
  results_eq ($$SELECT pg_temp.qa_owner (3)$$, ARRAY[NULL]::UUID[], 'a step inside the window assigns nothing');
CALL consumer_queues_step ('QA-Window ', pg_catalog.clock_timestamp() + INTERVAL '61 seconds');
SELECT
  results_eq ($$SELECT pg_temp.qa_owner (3) IS NOT NULL$$, ARRAY[TRUE], 'a step after the window assigns the waiting work');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM log WHERE event = 'event assigned' AND (event_body ->> 'event_id')::UUID = (SELECT event_id FROM qa_window WHERE n = 3)$$, ARRAY[1], 'the step records its choice as event assigned');
-- b1 holds event 1. Its release does not free the window.
CALL consumers_unregister ('qa-window', '00000000-0000-0000-0000-0000000000b1');
SELECT
  results_eq ($$SELECT pg_temp.qa_owner (1)$$, ARRAY[NULL]::UUID[], 'a released assignment stays in the window, so the released work waits');
CALL consumer_queues_step ('qa-window', pg_catalog.clock_timestamp() + INTERVAL '61 seconds');
SELECT
  results_eq ($$SELECT pg_temp.qa_owner (1) IS NOT NULL$$, ARRAY[TRUE], 'the released work is assigned after the window');
-- b2 and b3 confirm, so three consumers are free, and three events wait.
DO $$
DECLARE
  appended UUID;
BEGIN
  CALL consumers_confirm ('qa-window', '00000000-0000-0000-0000-0000000000b2', pg_temp.qa_window_event (2), appended);
  appended := NULL;
  CALL consumers_confirm ('qa-window', pg_temp.qa_owner (3), pg_temp.qa_window_event (3), appended);
END;
$$;
CALL pg_temp.qa_publish (3);
SELECT
  results_eq ($$SELECT COUNT(pg_temp.qa_owner (n))::INTEGER FROM qa_window WHERE n > 3$$, ARRAY[0], 'confirmations and publications assign nothing while the window is full');
CALL consumer_queues_step ('qa-window', pg_catalog.clock_timestamp() + INTERVAL '61 seconds');
SELECT
  results_eq ($$SELECT pg_temp.qa_owner (n) IS NOT NULL FROM qa_window WHERE n > 3 ORDER BY n$$, $$VALUES (TRUE), (TRUE), (FALSE)$$, 'one step assigns at most the pace, oldest publication first');
SELECT
  throws_ok ($$CALL consumer_queues_step ('qa-window', NULL)$$, '22004', NULL, 'the step needs a clock');
-- Who paces a group (ADR C04). pacer_consumer_group adds to the role that calls the entry point.
CREATE ROLE qa_pace_writer NOLOGIN IN ROLE writer_log;
CREATE ROLE qa_pace_publisher NOLOGIN IN ROLE publisher_log;
CREATE ROLE qa_pace_writer_pacer NOLOGIN IN ROLE writer_log;
GRANT pacer_consumer_group TO qa_pace_writer_pacer;
CREATE ROLE qa_pace_publisher_pacer NOLOGIN IN ROLE publisher_log;
GRANT pacer_consumer_group TO qa_pace_publisher_pacer;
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
SELECT
  IS (pg_temp.qa_as ('qa_pace_writer', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-roles","events":1,"seconds":1}'::JSONB, NULL)$$),
    '42501',
    'a writer that is not a pacer cannot pace a group');
SELECT
  IS (pg_temp.qa_as ('qa_pace_publisher', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group unpaced', '1.0', '{"consumer_group_name":"qa-roles"}'::JSONB, NULL)$$),
    '42501',
    'a publisher that is not a pacer cannot unpace a group');
SELECT
  IS (pg_temp.qa_as ('qa_pace_writer_pacer', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-roles","events":1,"seconds":1}'::JSONB, NULL)$$), NULL, 'a writer with pacer_consumer_group paces a group');
SELECT
  IS (pg_temp.qa_as ('qa_pace_publisher_pacer', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group unpaced', '1.0', '{"consumer_group_name":"qa-roles"}'::JSONB, NULL)$$), NULL, 'a publisher with pacer_consumer_group unpaces a group');
SELECT
  ok (NOT has_function_privilege('pacer_consumer_group', 'log_insert_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)', 'EXECUTE')
    AND NOT has_function_privilege('scheduler_log', 'log_insert_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)', 'EXECUTE')
    AND NOT has_function_privilege('pacer_consumer_group', 'log_insert_and_queue_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)', 'EXECUTE')
    AND NOT has_function_privilege('scheduler_log', 'log_insert_and_queue_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)', 'EXECUTE'),
    'the pacer and scheduler roles grant nothing alone: they add to a writer or a publisher');
SELECT
  finish ();
ROLLBACK;
