BEGIN;
SELECT
  plan (13);
-- A test has one connection, so each consumer is a stand-in connection (ADR B05).
-- qa stand-in connections: each points at a server process, so it stays open (RFC 0026).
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
  pg_catalog.unnest(ARRAY['1000000000225', '1000000000226', '1000000000227'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
-- Waiting work goes to free consumers, oldest publication first (RFC 0023).
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-waiting","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-waiting', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-waiting","aggregate":"qa-waiting","event":"created","version":"1.0"}'::JSONB);
CREATE TEMPORARY TABLE qa_waiting
(
  n SERIAL,
  event_id NUMERIC
);
CREATE FUNCTION pg_temp.qa_waiting_owner (item INTEGER)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    q.consumer_id
  FROM
    qa_waiting AS w
    JOIN consumer_queues AS q USING (event_id)
  WHERE
    w.n = item
    AND q.consumer_group_name = 'qa-waiting';
$$;
-- Three publications while no consumer is online.
DO $$
DECLARE
  published NUMERIC;
BEGIN
  FOR i IN 1..3 LOOP
    published := NULL;
    CALL log_insert_and_queue ('qa-waiting', '1', 'created', '1.0', '{}'::JSONB, published);
    INSERT INTO qa_waiting (event_id)
      VALUES (published);
  END LOOP;
END;
$$;
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unassigned(group_filter => 'qa-waiting')$$, $$SELECT event_id FROM qa_waiting ORDER BY n$$, 'without a consumer, every publication waits');
SELECT
  is_empty ($$SELECT 1 FROM log WHERE event = 'event queued' AND event_body ? 'consumer_ids' AND (event_body ->> 'event_id')::NUMERIC IN (SELECT event_id FROM qa_waiting)$$, 'without a free consumer, event queued has no consumer list');
CALL consumers_register ('qa-waiting', '1000000000225');
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting ORDER BY n$$, $$VALUES ('1000000000225'::NUMERIC), (NULL), (NULL)$$, 'a registration assigns the oldest waiting work, one event');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM log WHERE event = 'event assigned' AND event_body -> 'consumer_ids' ? '1000000000225'$$, ARRAY[1], 'the assignment is an event assigned');
-- A free consumer and older waiting work: a new publication waits behind the older work.
DO $$
DECLARE
  published NUMERIC;
  confirmed NUMERIC :=
  (
    SELECT
      event_id
    FROM
      qa_waiting
    WHERE
      n = 1
  );
  appended NUMERIC;
BEGIN
  CALL consumers_confirm ('qa-waiting', '1000000000225', confirmed, appended);
  CALL log_insert_and_queue ('qa-waiting', '1', 'created', '1.0', '{}'::JSONB, published);
  INSERT INTO qa_waiting (event_id)
    VALUES (published);
END;
$$;
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting WHERE n > 1 ORDER BY n$$, $$VALUES ('1000000000225'::NUMERIC), (NULL), (NULL)$$, 'a confirmation assigns the next waiting work, and a new publication waits behind older work');
DO $$
DECLARE
  progress JSONB := jsonb_build_object
  (
    'event_id', event_id_text
    (
      (
        SELECT
        event_id
        FROM qa_waiting
        WHERE
        n = 1
      )
    ), 'consumer_group_name', 'qa-waiting', 'consumer_id', '1000000000225'
  );
  appended NUMERIC;
BEGIN
  CALL log_insert ('system consumer coordination', 'qa-waiting', 'event finalized', '1.0', progress, appended, '1000000000225');
END;
$$;
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (3)$$, ARRAY[NULL]::NUMERIC[], 'a finalization assigns nothing');
CALL consumers_register ('qa-waiting', '1000000000226');
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting WHERE n > 2 ORDER BY n$$, $$VALUES ('1000000000226'::NUMERIC), (NULL)$$, 'a second consumer gets the next waiting work');
CALL consumers_unregister ('qa-waiting', '1000000000225');
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting WHERE n > 1 ORDER BY n$$, $$VALUES (NULL::NUMERIC), ('1000000000226'::NUMERIC), (NULL)$$, 'released work waits while the other consumer is busy');
DO $$
DECLARE
  confirmed NUMERIC :=
  (
    SELECT
      event_id
    FROM
      qa_waiting
    WHERE
      n = 3
  );
  appended NUMERIC;
BEGIN
  CALL consumers_confirm ('qa-waiting', '1000000000226', confirmed, appended);
END;
$$;
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting WHERE n IN (2, 4) ORDER BY n$$, $$VALUES ('1000000000226'::NUMERIC), (NULL)$$, 'released work keeps its place in the publication order');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-waiting', 'consumer registered', '1.0', '{"consumer_group_name":"qa-waiting","consumer_id":"1000000000227"}'::JSONB, NULL)$$, '42501', NULL, 'the append entry point rejects consumer registered');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-waiting', 'event confirmed', '1.0', '{"event_id":"1000000000000","consumer_group_name":"qa-waiting","consumer_id":"1000000000226"}'::JSONB, NULL)$$, '42501', NULL, 'the append entry point rejects event confirmed');
SELECT
  ok (has_function_privilege('writer_log', 'consumers_register_with_retry(TEXT)', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'consumers_register_with_retry(TEXT)', 'EXECUTE')
    AND has_function_privilege('writer_log', 'consumers_confirm_with_retry(TEXT,NUMERIC)', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'consumers_confirm_with_retry(TEXT,NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('reader_consumer_queue', 'consumers_confirm_with_retry(TEXT,NUMERIC)', 'EXECUTE'),
    'writers and publishers register and confirm through the entry points');
SELECT
  ok (NOT has_function_privilege('writer_log', 'consumers_register(TEXT,NUMERIC,NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumers_confirm(TEXT,NUMERIC,NUMERIC,NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queues_assign_waiting(TEXT[],NUMERIC,TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queues_notify(NUMERIC,TEXT,TEXT,TEXT,TEXT,JSONB,JSONB,JSONB)', 'EXECUTE'),
    'the helpers are private');
SELECT
  finish ();
ROLLBACK;
