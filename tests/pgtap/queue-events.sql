BEGIN;
SELECT
  plan (21);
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
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a2'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-queue-events","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-queue-b', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-queue-b","aggregate":"qa-queue-events","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-queue-a', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-queue-a","aggregate":"qa-queue-events","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-queue-a', 'consumer registered', '1.0', '{"consumer_group_name":"qa-queue-a","consumer_id":"00000000-0000-0000-0000-0000000000a1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000a1');
CREATE TEMPORARY TABLE qa_published
(
  n SERIAL,
  event_id UUID
);
DO $$
DECLARE
  published UUID;
BEGIN
  CALL log_insert_and_queue ('qa-queue-events', '1', 'created', '1.0', '{"n":1}'::JSONB, published);
  INSERT INTO qa_published (event_id)
    VALUES (published);
END;
$$;
SELECT
  results_eq ($$SELECT event_body -> 'consumer_group_names' FROM log WHERE event = 'event queued' AND (event_body ->> 'event_id')::UUID = (SELECT event_id FROM qa_published WHERE n = 1)$$, ARRAY['["qa-queue-a", "qa-queue-b"]'::JSONB], 'a publication appends event queued with every matching group, in name order');
SELECT
  results_eq ($$SELECT event_body -> 'consumer_ids' FROM log WHERE event = 'event queued' AND (event_body ->> 'event_id')::UUID = (SELECT event_id FROM qa_published WHERE n = 1)$$, ARRAY['["00000000-0000-0000-0000-0000000000a1", null]'::JSONB], 'event queued lists the consumer of each group, or null, at the same positions');
SELECT
  is_empty ($$SELECT 1 FROM log WHERE event = 'event assigned' AND (event_body ->> 'event_id')::UUID = (SELECT event_id FROM qa_published WHERE n = 1)$$, 'a publication appends no event assigned for its own event');
SELECT
  results_eq ($$SELECT consumer_group_name, consumer_id FROM consumer_queues WHERE event_id = (SELECT event_id FROM qa_published WHERE n = 1) ORDER BY consumer_group_name$$, $$VALUES ('qa-queue-a', '00000000-0000-0000-0000-0000000000a1'::UUID), ('qa-queue-b', NULL)$$, 'the projections queue both groups and assign one');
SELECT
  results_eq ($$SELECT q.consumer_assigned_queued_event = pg_catalog.uuid_extract_timestamp(e.event_id) FROM consumer_queues q JOIN log e ON e.event = 'event queued' AND (e.event_body ->> 'event_id')::UUID = q.event_id WHERE q.consumer_group_name = 'qa-queue-a'$$, ARRAY[TRUE], 'the assignment time comes from the event queued ID');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', '00000000-0000-0000-0000-000000000000', 'event queued', '1.0', '{"event_id":"00000000-0000-0000-0000-000000000000","aggregate":"qa-queue-events","consumer_group_names":["qa-queue-a","qa-queue-b"],"consumer_ids":[null]}'::JSONB)$$, '22023', NULL, 'event queued needs a consumer or null for each group');
DO $$
DECLARE
  published UUID;
BEGIN
  CALL log_insert_and_queue ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-queue-events","event":"unsubscribed","schema":{}}'::JSONB, published);
  INSERT INTO qa_published (event_id)
    VALUES (published);
END;
$$;
SELECT
  is_empty ($$SELECT 1 FROM log WHERE aggregate = 'system consumer coordination' AND event_body ->> 'event_id' = (SELECT event_id::TEXT FROM qa_published WHERE n = 2)$$, 'a publication without matching groups appends no coordination event');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', '00000000-0000-0000-0000-000000000000', 'event queued', '1.0', '{"event_id":"00000000-0000-0000-0000-000000000000","aggregate":"qa-queue-events","consumer_group_names":[]}'::JSONB, NULL)$$, '42501', NULL, 'only a publication appends event queued');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', '00000000-0000-0000-0000-000000000000', 'event assigned', '1.0', '{"event_id":"00000000-0000-0000-0000-000000000000","consumer_group_names":["qa-queue-a"],"consumer_ids":["00000000-0000-0000-0000-0000000000a1"]}'::JSONB, NULL)$$, '42501', NULL, 'only a publication appends event assigned');
SELECT
  throws_like
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB, NULL, %L)', 'system consumer coordination', 'qa', 'event finalized', jsonb_build_object
      (
        'event_id',
        (
          SELECT
            event_id
          FROM qa_published
          WHERE
            n = 1
        ), 'consumer_group_name', 'qa-queue-a', 'consumer_id', '00000000-0000-0000-0000-0000000000a1'
      ), '00000000-0000-0000-0000-0000000000a1'
    ), '%must be confirmed before it is finalized%', 'finalization before confirmation is rejected'
  );
SELECT
  throws_like
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB, NULL, %L)', 'system consumer coordination', 'qa', 'event confirmed', jsonb_build_object
      (
        'event_id',
        (
          SELECT
            event_id
          FROM qa_published
          WHERE
            n = 1
        ), 'consumer_group_name', 'qa-queue-a', 'consumer_id', '00000000-0000-0000-0000-0000000000a2'
      ), '00000000-0000-0000-0000-0000000000a2'
    ), '%is not assigned to consumer%', 'another consumer cannot confirm'
  );
SELECT
  throws_like
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB, NULL, %L)', 'system consumer coordination', 'qa', 'event confirmed', jsonb_build_object
      (
        'event_id',
        (
          SELECT
            event_id
          FROM qa_published
          WHERE
            n = 1
        ), 'consumer_group_name', 'qa-queue-b', 'consumer_id', '00000000-0000-0000-0000-0000000000a1'
      ), '00000000-0000-0000-0000-0000000000a1'
    ), '%is not assigned to consumer%', 'an unassigned group cannot be confirmed'
  );
SELECT
  throws_like
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB)', 'system consumer coordination', 'qa', 'event confirmed', jsonb_build_object
      (
        'event_id',
        (
          SELECT
            event_id
          FROM qa_published
          WHERE
            n = 1
        ), 'consumer_group_name', 'qa-queue-a', 'consumer_id', '00000000-0000-0000-0000-0000000000a1'
      )
    ), '%registered by another connection%', 'another connection cannot confirm for the consumer, even with the same login'
  );
SELECT
  lives_ok
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB, NULL, %L)', 'system consumer coordination', 'qa', 'event confirmed', jsonb_build_object
      (
        'event_id',
        (
          SELECT
            event_id
          FROM qa_published
          WHERE
            n = 1
        ), 'consumer_group_name', ' QA-Queue-A ', 'consumer_id', '00000000-0000-0000-0000-0000000000a1'
      ), '00000000-0000-0000-0000-0000000000a1'
    ), 'the assigned consumer confirms, with a normalized group name'
  );
SELECT
  results_eq ($$SELECT q.consumer_confirmed_queued_event = pg_catalog.uuid_extract_timestamp(e.event_id) FROM consumer_queues q JOIN log e ON e.event = 'event confirmed' AND (e.event_body ->> 'event_id')::UUID = q.event_id WHERE q.consumer_group_name = 'qa-queue-a'$$, ARRAY[TRUE], 'the confirmation time comes from the event ID');
SELECT
  throws_like
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB, NULL, %L)', 'system consumer coordination', 'qa', 'event confirmed', jsonb_build_object
      (
        'event_id',
        (
          SELECT
            event_id
          FROM qa_published
          WHERE
            n = 1
        ), 'consumer_group_name', 'qa-queue-a', 'consumer_id', '00000000-0000-0000-0000-0000000000a1'
      ), '00000000-0000-0000-0000-0000000000a1'
    ), '%already confirmed%', 'a second confirmation is rejected'
  );
SELECT
  lives_ok
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB, NULL, %L)', 'system consumer coordination', 'qa', 'event finalized', jsonb_build_object
      (
        'event_id',
        (
          SELECT
            event_id
          FROM qa_published
          WHERE
            n = 1
        ), 'consumer_group_name', 'qa-queue-a', 'consumer_id', '00000000-0000-0000-0000-0000000000a1'
      ), '00000000-0000-0000-0000-0000000000a1'
    ), 'the consumer finalizes after confirming'
  );
SELECT
  results_eq ($$SELECT consumer_finalized_queued_event IS NOT NULL FROM consumer_queues WHERE consumer_group_name = 'qa-queue-a' AND event_id = (SELECT event_id FROM qa_published WHERE n = 1)$$, ARRAY[TRUE], 'the projection records the finalization');
SELECT
  throws_like
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB, NULL, %L)', 'system consumer coordination', 'qa', 'event finalized', jsonb_build_object
      (
        'event_id',
        (
          SELECT
            event_id
          FROM qa_published
          WHERE
            n = 1
        ), 'consumer_group_name', 'qa-queue-a', 'consumer_id', '00000000-0000-0000-0000-0000000000a1'
      ), '00000000-0000-0000-0000-0000000000a1'
    ), '%already finalized%', 'a second finalization is rejected'
  );
SELECT
  throws_like
  (
    format
    (
      'CALL log_insert (%L, %L, %L, ''1.0'', %L::JSONB)', 'system consumer coordination', 'qa', 'event confirmed', jsonb_build_object
      (
        'event_id',
        (
          SELECT
            event_id
          FROM qa_published
          WHERE
            n = 1
        ), 'consumer_group_name', 'qa-queue-a', 'consumer_id', 'not-a-uuid'
      )
    ), '%invalid contract%', 'progress events require a consumer UUID'
  );
SELECT
  ok (NOT has_function_privilege('writer_log', 'on_event_progressed()', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'on_event_queued()', 'EXECUTE'),
    'the queue projections are private');
SELECT
  finish ();
ROLLBACK;
