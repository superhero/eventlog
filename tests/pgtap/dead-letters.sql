BEGIN;
SELECT
  plan (36);
-- A test has one connection, so the consumers are stand-in connections (ADR B05). A test
-- closes one by moving it to a process ID that is not running. d0 has the lowest ID, so it
-- is picked first while it is free.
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
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000d0', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f2'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CREATE TEMPORARY TABLE qa_dead
(
  n SERIAL,
  event_id UUID
);
CREATE PROCEDURE pg_temp.qa_publish ()
LANGUAGE plpgsql
AS $$
DECLARE
  published UUID;
BEGIN
  CALL log_insert_and_queue ('qa-dead', '1', 'created', '1.0', '{}'::JSONB, published);
  INSERT INTO qa_dead (event_id)
    VALUES (published);
END;
$$;
CREATE FUNCTION pg_temp.qa_event (n INTEGER)
  RETURNS UUID
  LANGUAGE sql
  AS $$
  SELECT
    q.event_id
  FROM
    qa_dead AS q
  WHERE
    q.n = $1;
$$;
CREATE FUNCTION pg_temp.qa_dead_letters ()
  RETURNS BIGINT
  LANGUAGE sql
  AS $$
  SELECT
    COUNT(*)
  FROM
    log AS e
  WHERE
    e.aggregate = 'system consumer coordination'
    AND e.event = 'event dead-lettered';
$$;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-dead","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-dead-a', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-dead-a","aggregate":"qa-dead","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-dead-b', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-dead-b","aggregate":"qa-dead","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-dead-a', 'consumer registered', '1.0', '{"consumer_group_name":"qa-dead-a","consumer_id":"00000000-0000-0000-0000-0000000000d0"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000d0');
CALL log_insert ('system consumer coordination', 'qa-dead-b', 'consumer registered', '1.0', '{"consumer_group_name":"qa-dead-b","consumer_id":"00000000-0000-0000-0000-0000000000d0"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000d0');
-- d0 confirms the first event in both groups, and finalizes it in group b. It gets the
-- second event in both groups, and does not confirm it. Then e1 registers in group a, where
-- it takes the second event only after d0 closes. A consumer with no confirmation is picked
-- before one that confirmed, so e1 registers after the second event.
CALL pg_temp.qa_publish ();
CALL consumers_confirm ('qa-dead-a', '00000000-0000-0000-0000-0000000000d0', pg_temp.qa_event (1));
CALL consumers_confirm ('qa-dead-b', '00000000-0000-0000-0000-0000000000d0', pg_temp.qa_event (1));
CALL log_insert ('system consumer coordination', 'qa-dead-b', 'event finalized', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (1), 'consumer_group_name', 'qa-dead-b', 'consumer_id', '00000000-0000-0000-0000-0000000000d0'), NULL, '00000000-0000-0000-0000-0000000000d0');
CALL pg_temp.qa_publish ();
CALL log_insert ('system consumer coordination', 'qa-dead-a', 'consumer registered', '1.0', '{"consumer_group_name":"qa-dead-a","consumer_id":"00000000-0000-0000-0000-0000000000e1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000e1');
SELECT
  results_eq ($$SELECT q.consumer_group_name, q.consumer_id FROM consumer_queues q WHERE q.event_id = pg_temp.qa_event (2) ORDER BY 1$$, $$VALUES ('qa-dead-a', '00000000-0000-0000-0000-0000000000d0'::UUID), ('qa-dead-b', '00000000-0000-0000-0000-0000000000d0'::UUID)$$, 'the consumer holds unconfirmed work in both groups');
UPDATE
  connections
SET
  pg_backend_pid = 0,
  pg_backend_start = 'epoch'
WHERE
  connection_id = '00000000-0000-0000-0000-0000000000d0';
CALL pg_temp.qa_publish ();
SELECT
  results_eq ($$SELECT e.event_body ->> 'consumer_group_name', (e.event_body ->> 'event_id')::UUID, (e.event_body ->> 'consumer_id')::UUID FROM log e WHERE e.event = 'event dead-lettered'$$, $$VALUES ('qa-dead-a', pg_temp.qa_event (1), '00000000-0000-0000-0000-0000000000d0'::UUID)$$, 'a closure dead-letters the confirmed work that is not finalized, and only that');
SELECT
  results_eq ($$SELECT q.consumer_group_name, q.event_id, q.consumer_id, q.consumer_dead_lettered_queued_event IS NOT NULL FROM consumer_queues q WHERE q.event_id IN (pg_temp.qa_event (1), pg_temp.qa_event (2)) ORDER BY 1, 2$$, $$VALUES ('qa-dead-a', pg_temp.qa_event (1), '00000000-0000-0000-0000-0000000000d0'::UUID, TRUE), ('qa-dead-a', pg_temp.qa_event (2), '00000000-0000-0000-0000-0000000000e1'::UUID, FALSE), ('qa-dead-b', pg_temp.qa_event (1), '00000000-0000-0000-0000-0000000000d0'::UUID, FALSE), ('qa-dead-b', pg_temp.qa_event (2), NULL::UUID, FALSE)$$, 'the dead letter keeps its consumer, finalized work is unchanged, and unconfirmed work is released');
SELECT
  is_empty ($$SELECT * FROM consumer_queue_read_ongoing (NULL, 'qa-dead-a') WHERE event_id = pg_temp.qa_event (1)$$, 'a dead letter is not in the ongoing list');
SELECT
  results_eq ($$SELECT d.event_id, d.consumer_group_name, d.consumer_id FROM consumer_queue_read_dead_letters () d WHERE d.aggregate = 'qa-dead'$$, $$VALUES (pg_temp.qa_event (1), 'qa-dead-a', '00000000-0000-0000-0000-0000000000d0'::UUID)$$, 'the dead-letter list shows it');
SELECT
  results_eq ($$SELECT d.recorded FROM consumer_queue_read_dead_letters ('qa-dead') d$$, $$SELECT l.recorded_at FROM log l WHERE l.event_id = pg_temp.qa_event (1)$$, 'the dead-letter list shows the recorded time of the event');
SELECT
  results_eq ($$SELECT d.event_id FROM consumer_queue_read_dead_letters (' QA-Dead ') d$$, $$VALUES (pg_temp.qa_event (1))$$, 'the dead-letter list filters by a normalized aggregate');
SELECT
  ok
  (
    (
      SELECT
        COUNT(*)
      FROM
        consumer_queue_read_dead_letters ('qa-dead')
    ) = 1
      AND
      (
        SELECT
          COUNT(*)
        FROM
          consumer_queue_read_dead_letters (NULL, ' QA-Dead-A ')
      ) = 1
        AND
        (
          SELECT
            COUNT(*)
          FROM
            consumer_queue_read_dead_letters (NULL, 'qa-dead-a', '00000000-0000-0000-0000-0000000000d0')
        ) = 1
          AND
          (
            SELECT
              COUNT(*)
            FROM
              consumer_queue_read_dead_letters (NULL, 'qa-dead-b')
          ) = 0
            AND
            (
              SELECT
                COUNT(*)
              FROM
                consumer_queue_read_dead_letters (NULL, 'qa-dead-a', '00000000-0000-0000-0000-0000000000e1')
            ) = 0,
              'the dead-letter list filters by aggregate, normalized group, and consumer'
  );
CALL pg_temp.qa_publish ();
SELECT
  IS (pg_temp.qa_dead_letters (), 1::BIGINT, 'a later assignment dead-letters nothing again');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-dead-a', 'event dead-lettered', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (3), 'consumer_group_name', 'qa-dead-a', 'consumer_id', '00000000-0000-0000-0000-0000000000e1'), NULL)$$, '42501', NULL, 'a client cannot append event dead-lettered');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', 'qa-dead-a', 'event dead-lettered', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (2), 'consumer_group_name', 'qa-dead-a', 'consumer_id', '00000000-0000-0000-0000-0000000000d0'))$$, '55000', NULL, 'work that another consumer holds cannot become a dead letter');
SELECT
  throws_like ($$CALL log_insert ('system consumer coordination', 'qa', 'event dead-lettered', '1.0', '{"event_id":"00000000-0000-0000-0000-000000000001"}'::JSONB)$$, '%invalid contract%', 'event dead-lettered names the event, the group and the consumer');
SELECT
  throws_ok ($$SELECT * FROM consumer_queue_read_dead_letters (row_limit => 0)$$, '22023', NULL, 'the row limit is between 1 and 10000');
SELECT
  ok (has_function_privilege('reader_consumer_queue', 'consumer_queue_read_dead_letters(TEXT,TEXT,UUID,INTEGER,BOOLEAN,TEXT,BOOLEAN)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queue_read_dead_letters(TEXT,TEXT,UUID,INTEGER,BOOLEAN,TEXT,BOOLEAN)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumer_queue_read_dead_letters(TEXT,TEXT,UUID,INTEGER,BOOLEAN,TEXT,BOOLEAN)', 'EXECUTE'),
    'only reader_consumer_queue reads the dead-letter list');
-- RFC 0036, DL3: f2 confirms the fifth event in group c, unregisters, and then its
-- connection closes. The unregister sets it offline, but its confirmed work is still not
-- finalized.
CALL log_insert ('system consumer coordination', 'qa-dead-c', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-dead-c","aggregate":"qa-dead","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-dead-c', 'consumer registered', '1.0', '{"consumer_group_name":"qa-dead-c","consumer_id":"00000000-0000-0000-0000-0000000000f2"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000f2');
CALL pg_temp.qa_publish ();
CALL consumers_confirm ('qa-dead-c', '00000000-0000-0000-0000-0000000000f2', pg_temp.qa_event (5));
CALL log_insert ('system consumer coordination', 'qa-dead-c', 'consumer unregistered', '1.0', '{"consumer_group_name":"qa-dead-c","consumer_id":"00000000-0000-0000-0000-0000000000f2"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000f2');
SELECT
  ok
  (
    (
      SELECT
        c.consumer_draining
      FROM
        consumers c
      WHERE
        c.consumer_group_name = 'qa-dead-c'
        AND c.consumer_id = '00000000-0000-0000-0000-0000000000f2'
    ),
      'a consumer that unregisters with unfinished work is draining'
  );
UPDATE
  connections
SET
  pg_backend_pid = - 1,
  pg_backend_start = 'epoch'
WHERE
  connection_id = '00000000-0000-0000-0000-0000000000f2';
CALL pg_temp.qa_publish ();
SELECT
  results_eq ($$SELECT q.consumer_dead_lettered_queued_event IS NOT NULL FROM consumer_queues q WHERE q.consumer_group_name = 'qa-dead-c' AND q.event_id = pg_temp.qa_event (5)$$, $$VALUES (TRUE)$$, 'a consumer that unregistered, then closed, has its confirmed work dead-lettered');
SELECT
  ok
  (
    NOT
    (
      SELECT
        c.consumer_draining
      FROM
        consumers c
      WHERE
        c.consumer_group_name = 'qa-dead-c'
        AND c.consumer_id = '00000000-0000-0000-0000-0000000000f2'
    ),
      'the consumer stops draining when its last work is dead-lettered'
  );
-- RFC 0029, handled: the group's service marks a dead letter as handled. e1 is an online
-- consumer of group a. Event 1 is a dead letter in group a, event 5 in group c.
CREATE FUNCTION pg_temp.qa_handled ()
  RETURNS BIGINT
  LANGUAGE sql
  AS $$
  SELECT
    COUNT(*)
  FROM
    log AS e
  WHERE
    e.aggregate = 'system consumer coordination'
    AND e.event = 'dead letter handled';
$$;
SELECT
  throws_ok ($$CALL consumers_handle_dead_letter ('qa-dead-a', '00000000-0000-0000-0000-0000000000e1', pg_temp.qa_event (2))$$, '55000', NULL, 'work that is not a dead letter cannot be handled');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-dead-a', 'dead letter handled', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (1), 'consumer_group_name', 'qa-dead-a'), NULL)$$, '42501', NULL, 'the append entry point rejects dead letter handled');
SELECT
  throws_like ($$CALL consumers_handle_dead_letter (NULL, '00000000-0000-0000-0000-0000000000e1', pg_temp.qa_event (1))$$, '%invalid contract%', 'dead letter handled names the event and the group');
SELECT
  IS (pg_temp.qa_handled (), 0::BIGINT, 'a failed handling stores no event');
CALL consumers_handle_dead_letter (' QA-Dead-A ', '00000000-0000-0000-0000-0000000000e1', pg_temp.qa_event (1));
SELECT
  results_eq ($$SELECT e.event_body, e.connection_id FROM log e WHERE e.event = 'dead letter handled'$$, $$VALUES (pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (1), 'consumer_group_name', ' QA-Dead-A '), '00000000-0000-0000-0000-0000000000e1'::UUID)$$, 'the event names the dead letter and the group, and references the handler''s connection');
SELECT
  results_eq ($$SELECT q.consumer_handled_queued_event FROM consumer_queues q WHERE q.consumer_group_name = 'qa-dead-a' AND q.event_id = pg_temp.qa_event (1)$$, $$SELECT e.recorded_at FROM log e WHERE e.event = 'dead letter handled'$$, 'the projection sets the handled time from the event');
SELECT
  results_eq ($$SELECT d.event_id FROM consumer_queue_read_dead_letters ('qa-dead') d$$, $$VALUES (pg_temp.qa_event (5))$$, 'the dead-letter list hides a handled dead letter');
SELECT
  ok
  (
    NOT EXISTS
    (
      SELECT
      FROM
        consumer_queue_read_dead_letters (NULL, 'qa-dead-a')
    )
      AND NOT EXISTS
      (
        SELECT
        FROM
          consumer_queue_read_dead_letters (NULL, 'qa-dead-a', '00000000-0000-0000-0000-0000000000d0')
      )
        AND NOT EXISTS
        (
          SELECT
          FROM
            consumer_queue_read_dead_letters ('qa-dead', 'qa-dead-a')
        )
          AND NOT EXISTS
          (
            SELECT
            FROM
              consumer_queue_read_dead_letters (consumer_filter => '00000000-0000-0000-0000-0000000000d0')
          ),
            'each filter of the dead-letter list hides a handled dead letter'
  );
SELECT
  results_eq ($$SELECT d.event_id, d.consumer_id, d.consumer_handled_queued_event IS NOT NULL FROM consumer_queue_read_dead_letters (group_filter => ' QA-Dead-A ', handled_filter => TRUE) d$$, $$VALUES (pg_temp.qa_event (1), '00000000-0000-0000-0000-0000000000d0'::UUID, TRUE)$$, 'the handled filter shows the handled dead letter, with its consumer and its handled time');
SELECT
  results_eq ($$SELECT d.event_id FROM consumer_queue_read_dead_letters ('qa-dead', handled_filter => TRUE) d UNION ALL SELECT d.event_id FROM consumer_queue_read_dead_letters (consumer_filter => '00000000-0000-0000-0000-0000000000d0', handled_filter => TRUE) d$$, $$VALUES (pg_temp.qa_event (1)), (pg_temp.qa_event (1))$$, 'the handled filter shows only handled dead letters, with the other filters too');
SELECT
  throws_ok ($$CALL consumers_handle_dead_letter ('qa-dead-a', '00000000-0000-0000-0000-0000000000e1', pg_temp.qa_event (1))$$, '55000', NULL, 'a dead letter is handled only once');
-- e1 joins group b, where event 1 was finalized, not dead-lettered.
CALL log_insert ('system consumer coordination', 'qa-dead-b', 'consumer registered', '1.0', '{"consumer_group_name":"qa-dead-b","consumer_id":"00000000-0000-0000-0000-0000000000e1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000e1');
SELECT
  throws_ok ($$CALL consumers_handle_dead_letter ('qa-dead-b', '00000000-0000-0000-0000-0000000000e1', pg_temp.qa_event (1))$$, '55000', NULL, 'a dead letter of one group is not a dead letter in another group');
SELECT
  throws_ok ($$SELECT * FROM consumer_queue_read_dead_letters (handled_filter => NULL)$$, '22023', NULL, 'the handled filter is true or false');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM pg_catalog.pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'consumer\_queues\_dead\_letters%' AND indexdef LIKE '%consumer_handled_queued_event IS NULL%'$$, ARRAY[5], 'each index of the dead-letter list leaves out handled dead letters');
-- Each connection can handle a dead letter, for example the connection of the admin portal.
-- The event references it, so the log shows who handled the dead letter (ADR B05).
SELECT
  lives_ok ($$CALL consumers_handle_dead_letter ('qa-dead-c', '00000000-0000-0000-0000-0000000000e1', pg_temp.qa_event (5))$$, 'a connection that is not a consumer of the group handles its dead letter');
SELECT
  results_eq ($$SELECT e.connection_id FROM log e WHERE e.event = 'dead letter handled' AND e.event_body ->> 'event_id' = pg_temp.qa_event (5)::TEXT$$, $$VALUES ('00000000-0000-0000-0000-0000000000e1'::UUID)$$, 'the event references the connection that handled it');
SELECT
  is_empty ($$SELECT FROM consumer_queue_read_dead_letters ('qa-dead')$$, 'the dead-letter list hides the dead letter that it handled');
SELECT
  ok (has_function_privilege('writer_log', 'consumers_handle_dead_letter_with_retry(TEXT,UUID)', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'consumers_handle_dead_letter_with_retry(TEXT,UUID)', 'EXECUTE')
    AND NOT has_function_privilege('reader_consumer_queue', 'consumers_handle_dead_letter_with_retry(TEXT,UUID)', 'EXECUTE')
    AND NOT has_function_privilege('public', 'consumers_handle_dead_letter_with_retry(TEXT,UUID)', 'EXECUTE'),
    'writers and publishers handle dead letters through the entry point');
SELECT
  ok (NOT has_function_privilege('writer_log', 'consumers_handle_dead_letter(TEXT,UUID,UUID,UUID)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumers_handle_dead_letter(TEXT,UUID,UUID,UUID)', 'EXECUTE')
    AND NOT has_function_privilege('public', 'consumers_handle_dead_letter(TEXT,UUID,UUID,UUID)', 'EXECUTE'),
    'the handle helper is private to the owner (ADR C01)');
SELECT
  finish ();
ROLLBACK;
