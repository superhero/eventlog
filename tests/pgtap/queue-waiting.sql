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
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)
SELECT
  t.id::UUID,
  a.pid,
  a.backend_start,
  SESSION_USER
FROM
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e3'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
-- Waiting work goes to free consumers, oldest publication first (RFC 0023).
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-waiting","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-waiting', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-waiting","aggregate":"qa-waiting","event":"created","version":"1.0"}'::JSONB);
CREATE TEMPORARY TABLE qa_waiting
(
  n SERIAL,
  event_id UUID
);
CREATE FUNCTION pg_temp.qa_waiting_owner (item INTEGER)
  RETURNS UUID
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
  published UUID;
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
  is_empty ($$SELECT 1 FROM log WHERE event = 'event queued' AND event_body ? 'consumer_ids' AND (event_body ->> 'event_id')::UUID IN (SELECT event_id FROM qa_waiting)$$, 'without a free consumer, event queued has no consumer list');
CALL consumers_register ('qa-waiting', '00000000-0000-0000-0000-0000000000e1');
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting ORDER BY n$$, $$VALUES ('00000000-0000-0000-0000-0000000000e1'::UUID), (NULL), (NULL)$$, 'a registration assigns the oldest waiting work, one event');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM log WHERE event = 'event assigned' AND event_body -> 'consumer_ids' ? '00000000-0000-0000-0000-0000000000e1'$$, ARRAY[1], 'the assignment is an event assigned');
-- A free consumer and older waiting work: a new publication waits behind the older work.
DO $$
DECLARE
  published UUID;
  confirmed UUID :=
  (
    SELECT
      event_id
    FROM
      qa_waiting
    WHERE
      n = 1
  );
  appended UUID;
BEGIN
  CALL consumers_confirm ('qa-waiting', '00000000-0000-0000-0000-0000000000e1', confirmed, appended);
  CALL log_insert_and_queue ('qa-waiting', '1', 'created', '1.0', '{}'::JSONB, published);
  INSERT INTO qa_waiting (event_id)
    VALUES (published);
END;
$$;
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting WHERE n > 1 ORDER BY n$$, $$VALUES ('00000000-0000-0000-0000-0000000000e1'::UUID), (NULL), (NULL)$$, 'a confirmation assigns the next waiting work, and a new publication waits behind older work');
DO $$
DECLARE
  progress JSONB := jsonb_build_object
  (
    'event_id',
    (
      SELECT
        event_id
      FROM qa_waiting
      WHERE
        n = 1
    ), 'consumer_group_name', 'qa-waiting', 'consumer_id', '00000000-0000-0000-0000-0000000000e1'
  );
  appended UUID;
BEGIN
  CALL log_insert ('system consumer coordination', 'qa-waiting', 'event finalized', '1.0', progress, appended, '00000000-0000-0000-0000-0000000000e1');
END;
$$;
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (3)$$, ARRAY[NULL]::UUID[], 'a finalization assigns nothing');
CALL consumers_register ('qa-waiting', '00000000-0000-0000-0000-0000000000e2');
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting WHERE n > 2 ORDER BY n$$, $$VALUES ('00000000-0000-0000-0000-0000000000e2'::UUID), (NULL)$$, 'a second consumer gets the next waiting work');
CALL consumers_unregister ('qa-waiting', '00000000-0000-0000-0000-0000000000e1');
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting WHERE n > 1 ORDER BY n$$, $$VALUES (NULL::UUID), ('00000000-0000-0000-0000-0000000000e2'::UUID), (NULL)$$, 'released work waits while the other consumer is busy');
DO $$
DECLARE
  confirmed UUID :=
  (
    SELECT
      event_id
    FROM
      qa_waiting
    WHERE
      n = 3
  );
  appended UUID;
BEGIN
  CALL consumers_confirm ('qa-waiting', '00000000-0000-0000-0000-0000000000e2', confirmed, appended);
END;
$$;
SELECT
  results_eq ($$SELECT pg_temp.qa_waiting_owner (n) FROM qa_waiting WHERE n IN (2, 4) ORDER BY n$$, $$VALUES ('00000000-0000-0000-0000-0000000000e2'::UUID), (NULL)$$, 'released work keeps its place in the publication order');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-waiting', 'consumer registered', '1.0', '{"consumer_group_name":"qa-waiting","consumer_id":"00000000-0000-0000-0000-0000000000e3"}'::JSONB, NULL)$$, '42501', NULL, 'the append entry point rejects consumer registered');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-waiting', 'event confirmed', '1.0', '{"event_id":"00000000-0000-0000-0000-000000000000","consumer_group_name":"qa-waiting","consumer_id":"00000000-0000-0000-0000-0000000000e2"}'::JSONB, NULL)$$, '42501', NULL, 'the append entry point rejects event confirmed');
SELECT
  ok (has_function_privilege('writer_log', 'consumers_register_with_retry(TEXT)', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'consumers_register_with_retry(TEXT)', 'EXECUTE')
    AND has_function_privilege('writer_log', 'consumers_confirm_with_retry(TEXT,UUID)', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'consumers_confirm_with_retry(TEXT,UUID)', 'EXECUTE')
    AND NOT has_function_privilege('reader_consumer_queue', 'consumers_confirm_with_retry(TEXT,UUID)', 'EXECUTE'),
    'writers and publishers register and confirm through the entry points');
SELECT
  ok (NOT has_function_privilege('writer_log', 'consumers_register(TEXT,UUID,UUID)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumers_confirm(TEXT,UUID,UUID,UUID)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queues_assign_waiting(TEXT[],UUID,TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queues_notify(UUID,TEXT,TEXT,TEXT,TEXT,JSONB,JSONB,JSONB)', 'EXECUTE'),
    'the helpers are private');
SELECT
  finish ();
ROLLBACK;
