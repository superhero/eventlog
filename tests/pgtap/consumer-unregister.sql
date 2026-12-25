BEGIN;
SELECT
  plan (24);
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
  pg_catalog.unnest(ARRAY['1000000000209', '1000000000210'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-unregister","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-unregister', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-unregister","aggregate":"qa-unregister","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-unregister', 'consumer registered', '1.0', '{"consumer_group_name":"qa-unregister","consumer_id":"1000000000209"}'::JSONB, NULL, '1000000000209');
CREATE TEMPORARY TABLE qa_unregister
(
  n SERIAL,
  event_id NUMERIC
);
-- d1 confirms n1 and gets n2. n3 waits, because d1 has unconfirmed work. d2 registers and
-- gets n3. Then d1 unregisters.
DO $$
DECLARE
  published NUMERIC;
  appended NUMERIC;
BEGIN
  FOR i IN 1..3 LOOP
    published := NULL;
    CALL log_insert_and_queue ('qa-unregister', '1', 'created', '1.0', '{}'::JSONB, published);
    INSERT INTO qa_unregister (event_id)
      VALUES (published);
    IF i = 1 THEN
      CALL consumers_confirm ('qa-unregister', '1000000000209', published, appended);
    END IF;
  END LOOP;
END;
$$;
CALL consumers_register ('qa-unregister', '1000000000210');
CALL consumers_unregister (' QA-Unregister ', '1000000000209');
SELECT
  results_eq ($$SELECT q.consumer_id FROM qa_unregister AS u JOIN consumer_queues AS q USING (event_id) ORDER BY u.n$$, $$VALUES ('1000000000209'::NUMERIC), (NULL), ('1000000000210'::NUMERIC)$$, 'unregistering releases unconfirmed work and keeps confirmed work; a busy consumer gets none');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM log WHERE event = 'event released' AND event_body ->> 'consumer_id' = '1000000000209'$$, ARRAY[1], 'each release is an event released');
SELECT
  ok
  (
    (
      SELECT
        consumer_offline IS NOT NULL
      FROM
        consumers
      WHERE
        consumer_id = '1000000000209'
    ), 'the consumer is offline'
  );
DO $$
DECLARE
  confirmed NUMERIC :=
  (
    SELECT
      event_id
    FROM
      qa_unregister
    WHERE
      n = 3
  );
  appended NUMERIC;
BEGIN
  CALL consumers_confirm ('qa-unregister', '1000000000210', confirmed, appended);
END;
$$;
SELECT
  results_eq ($$SELECT q.consumer_id FROM qa_unregister AS u JOIN consumer_queues AS q USING (event_id) WHERE u.n = 2$$, ARRAY['1000000000210'::NUMERIC], 'a confirmation gives the released work to the consumer');
CALL consumers_unregister ('qa-unregister', '1000000000210');
SELECT
  results_eq ($$SELECT q.consumer_id IS NULL AND q.consumer_assigned_queued_event IS NULL FROM qa_unregister AS u JOIN consumer_queues AS q USING (event_id) WHERE u.n = 2$$, ARRAY[TRUE], 'without another online consumer, unconfirmed work is released and waits');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM log WHERE event = 'event released' AND event_body ->> 'consumer_id' = '1000000000210'$$, ARRAY[1], 'the last consumer releases its unconfirmed work');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_ongoing(group_filter => 'qa-unregister')$$, $$SELECT event_id FROM qa_unregister WHERE n IN (1, 3) ORDER BY n$$, 'confirmed work of an offline consumer stays ongoing');
SELECT
  is_empty ($$SELECT 1 FROM consumer_queue_read_unconfirmed(group_filter => 'qa-unregister')$$, 'released work is not in the unconfirmed list');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unassigned(group_filter => 'qa-unregister')$$, $$SELECT event_id FROM qa_unregister WHERE n = 2$$, 'released work is in the unassigned list');
SELECT
  throws_ok
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB, NULL, %L)', 'system consumer coordination', 'qa', 'event released', jsonb_build_object
      (
        'event_id', event_id_text
        (
          (
            SELECT
            event_id
            FROM qa_unregister
            WHERE
            n = 1
          )
        ), 'consumer_group_name', 'qa-unregister', 'consumer_id', '1000000000209'
      ), '1000000000209'
    ), '55000', NULL, 'confirmed work cannot be released'
  );
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-unregister', 'consumer unregistered', '1.0', '{"consumer_group_name":"qa-unregister","consumer_id":"1000000000209"}'::JSONB, NULL)$$, '42501', NULL, 'the append entry point rejects consumer unregistered');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-unregister', 'event released', '1.0', '{"event_id":"1000000000000","consumer_group_name":"qa-unregister","consumer_id":"1000000000209"}'::JSONB, NULL)$$, '42501', NULL, 'the append entry point rejects event released');
SELECT
  ok (has_function_privilege('writer_log', 'consumers_unregister_with_retry(TEXT)', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'consumers_unregister_with_retry(TEXT)', 'EXECUTE')
    AND NOT has_function_privilege('reader_consumer_queue', 'consumers_unregister_with_retry(TEXT)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumers_unregister(TEXT,NUMERIC,NUMERIC,NUMERIC)', 'EXECUTE')
    AND has_function_privilege('writer_log', 'consumers_unregister_other_with_retry(TEXT,NUMERIC)', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'consumers_unregister_other_with_retry(TEXT,NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('reader_consumer_queue', 'consumers_unregister_other_with_retry(TEXT,NUMERIC)', 'EXECUTE'),
    'writers and publishers unregister through the entry points; the helper is private');
-- An administrator unregisters another consumer (RFC 0051). d1 registers again, and d2 is
-- the administrator's connection.
CALL consumers_register ('qa-unregister', '1000000000209');
CALL consumers_unregister ('qa-unregister', '1000000000209', NULL, '1000000000210');
SELECT
  results_eq ($$SELECT c.consumer_offline IS NOT NULL FROM consumers c WHERE c.consumer_group_name = 'qa-unregister' AND c.consumer_id = '1000000000209'$$, ARRAY[TRUE], 'another connection unregisters the consumer');
SELECT
  results_eq ($$SELECT e.connection_id FROM log e WHERE e.event = 'consumer unregistered' AND e.event_body ->> 'consumer_id' = '1000000000209' ORDER BY e.event_id DESC LIMIT 1$$, ARRAY['1000000000210'::NUMERIC], 'the event references the connection that unregistered it');
SELECT
  throws_ok ($$CALL consumers_unregister_other_with_retry ('qa-unregister', '1000000000209', NULL)$$, '55000', NULL, 'the administrator entry point refuses a consumer that is not online');
-- A NOTIFY is sent at commit, and a test never commits. Thus the tests check the payload
-- that consumers_unregister sends, and qa/consumer-unregister.js checks the delivery.
SELECT
  IS (consumers_unregistered_notification ('qa-unregister', '1000000000209', '1000000000233', '1000000000210'),
    '{"event":"consumer unregistered","event_id":"1000000000233","consumer_group_name":"qa-unregister","consumer_id":"1000000000209","connection_id":"1000000000210"}'::JSONB,
    'a consumer that another connection unregisters gets a notification object');
SELECT
  ok (consumers_unregistered_notification ('qa-unregister', '1000000000209', '1000000000233', '1000000000209') IS NULL
    AND consumers_unregistered_notification ('qa-unregister', '1000000000209', '1000000000233', NULL) IS NULL,
    'a consumer that unregisters itself gets no notification');
SELECT
  ok (NOT has_function_privilege('writer_log', 'consumers_unregistered_notification(TEXT,NUMERIC,NUMERIC,NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('public', 'consumers_unregistered_notification(TEXT,NUMERIC,NUMERIC,NUMERIC)', 'EXECUTE'),
    'the notification function is private');
-- The administrator entry point, on the test's own connection. d1 registers again and gets
-- the waiting n2. The entry point releases n2, and d2 gets it when it registers again.
CREATE TEMPORARY TABLE qa_unregister_other
(
  event_id NUMERIC
);
CALL consumers_register ('qa-unregister', '1000000000209');
SELECT
  results_eq ($$SELECT q.consumer_id FROM qa_unregister AS u JOIN consumer_queues AS q USING (event_id) WHERE u.n = 2$$, ARRAY['1000000000209'::NUMERIC], 'the stand-in consumer has unconfirmed work');
DO $$
DECLARE
  appended NUMERIC;
BEGIN
  CALL consumers_unregister_other_with_retry ('qa-unregister', '1000000000209', appended);
  INSERT INTO qa_unregister_other (event_id)
    VALUES (appended);
END;
$$;
SELECT
  results_eq ($$SELECT e.event, e.connection_id = connections_current () FROM log e WHERE e.event_id >= (SELECT event_id FROM qa_unregister_other) AND e.aggregate = 'system consumer coordination' AND e.event IN ('consumer unregistered', 'event released') AND e.event_body ->> 'consumer_id' = '1000000000209' ORDER BY e.event_id$$, $$VALUES ('consumer unregistered'::TEXT, TRUE), ('event released', TRUE)$$, 'the entry point unregisters the consumer and releases its work, with the caller''s connection');
SELECT
  results_eq ($$SELECT e.event_body ->> 'event_id' FROM log e WHERE e.event_id > (SELECT event_id FROM qa_unregister_other) AND e.event = 'event released'$$, $$SELECT event_id::TEXT FROM qa_unregister WHERE n = 2$$, 'the released work is the unconfirmed work');
SELECT
  results_eq ($$SELECT c.consumer_offline IS NOT NULL FROM consumers c WHERE c.consumer_group_name = 'qa-unregister' AND c.consumer_id = '1000000000209'$$, ARRAY[TRUE], 'the entry point puts the consumer offline');
CALL consumers_register ('qa-unregister', '1000000000210');
SELECT
  results_eq ($$SELECT q.consumer_id FROM qa_unregister AS u JOIN consumer_queues AS q USING (event_id) WHERE u.n = 2$$, ARRAY['1000000000210'::NUMERIC], 'the released work goes to another consumer');
SELECT
  finish ();
ROLLBACK;
