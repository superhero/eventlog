BEGIN;
SELECT
  plan (32);
-- RFC 0057: each subscription has a recovery mode and a limit. A closed connection recovers
-- or dead-letters its unfinished work as they say. Stand-in connections are the consumers
-- (ADR B05). A test closes one by moving it to a process ID that is not running.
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
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CREATE FUNCTION pg_temp.qa_close (connection_id UUID)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  UPDATE
    connections
  SET
    pg_backend_pid = 0,
    pg_backend_start = 'epoch'::TIMESTAMPTZ + pg_catalog.hashtext($1::TEXT) * INTERVAL '1 microsecond'
  WHERE
    connections.connection_id = $1;
$$;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-recover","event":"created","schema":{"type":"object"}}'::JSONB);
-- The history is every event after this ID. The session generates both, so they are in order.
CREATE TEMPORARY TABLE qa_marker AS
SELECT
  pg_catalog.uuidv7 () AS event_id;
CREATE FUNCTION pg_temp.qa_marker ()
  RETURNS UUID
  LANGUAGE sql
  AS $$
  SELECT
    m.event_id
  FROM
    qa_marker AS m;
$$;
-- The published event with the given number in its body.
CREATE FUNCTION pg_temp.qa_event (n INTEGER)
  RETURNS UUID
  LANGUAGE sql
  AS $$
  SELECT
    e.event_id
  FROM
    log AS e
  WHERE
    e.aggregate = 'qa-recover'
    AND (e.event_body ->> 'n')::INTEGER = $1;
$$;
-- The state of one event in each group: consumer, confirmed, dead letter, recoveries.
CREATE FUNCTION pg_temp.qa_state (n INTEGER)
  RETURNS TABLE
  (
    consumer_group_name TEXT,
    consumer_id UUID,
    confirmed BOOLEAN,
    dead_lettered BOOLEAN,
    consumer_recoveries INTEGER
  )
  LANGUAGE sql
  AS $$
  SELECT
    q.consumer_group_name,
    q.consumer_id,
    q.consumer_confirmed_queued_event IS NOT NULL,
    q.consumer_dead_lettered_queued_event IS NOT NULL,
    q.consumer_recoveries
  FROM
    consumer_queues AS q
  WHERE
    q.event_id = pg_temp.qa_event ($1)
  ORDER BY
    q.consumer_group_name;
$$;
CREATE FUNCTION pg_temp.qa_confirm_all (consumer_id UUID, n INTEGER)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
DECLARE
  group_name TEXT;
  appended UUID;
BEGIN
  FOR group_name IN
    SELECT
      q.consumer_group_name
    FROM
      consumer_queues AS q
    WHERE
      q.event_id = pg_temp.qa_event (n)
      AND q.consumer_id = qa_confirm_all.consumer_id
      AND q.consumer_confirmed_queued_event IS NULL
    ORDER BY
      1
  LOOP
    appended := NULL;
    CALL consumers_confirm (group_name, consumer_id, pg_temp.qa_event (n), appended);
  END LOOP;
END;
$$;
-- Three groups get each event: qa-rec-ack with the defaults, qa-rec-no with NO_RECOVERY, and
-- qa-rec-dlq with DLQ_RECOVERY and a limit of 1.
CALL log_insert ('system consumer coordination', 'qa-rec-ack', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-ack","aggregate":"qa-recover","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-rec-no', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-no","aggregate":"qa-recover","event":"created","version":"1.0","recovery_mode":"NO_RECOVERY"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-rec-dlq', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-dlq","aggregate":"qa-recover","event":"created","version":"1.0","recovery_mode":"DLQ_RECOVERY","recovery_limit":1}'::JSONB);
SELECT
  results_eq ($$SELECT g.consumer_group_name, g.recovery_mode, g.recovery_limit FROM consumer_groups AS g WHERE g.consumer_group_name LIKE 'qa-rec-%' ORDER BY 1$$, $$VALUES ('qa-rec-ack', 'ACK_RECOVERY', 3::INTEGER), ('qa-rec-dlq', 'DLQ_RECOVERY', 1::INTEGER), ('qa-rec-no', 'NO_RECOVERY', 3::INTEGER)$$, 'a subscription without a mode or a limit gets ACK_RECOVERY and 3');
SELECT
  throws_like ($$CALL log_insert ('system consumer coordination', 'qa-rec-bad', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-bad","aggregate":"qa-recover","event":"created","version":"1.0","recovery_mode":"ack_recovery"}'::JSONB)$$, '%invalid contract%', 'the contract accepts only the three modes');
SELECT
  throws_like ($$CALL log_insert ('system consumer coordination', 'qa-rec-bad', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-bad","aggregate":"qa-recover","event":"created","version":"1.0","recovery_limit":0}'::JSONB)$$, '%invalid contract%', 'the limit is at least 1');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-rec-ack', 'event recovered', '1.0', '{"event_id":"00000000-0000-0000-0000-000000000001","consumer_group_name":"qa-rec-ack","consumer_id":"00000000-0000-0000-0000-0000000000c1"}'::JSONB, NULL)$$, '42501', NULL, 'a client cannot append event recovered');
-- c1 and c2 are consumers of each group. c1 confirms event 1, c2 gets event 2 and does not
-- confirm it, and c1 gets event 3 and does not confirm it.
CALL consumers_register ('qa-rec-ack', '00000000-0000-0000-0000-0000000000c1');
CALL consumers_register ('qa-rec-no', '00000000-0000-0000-0000-0000000000c1');
CALL consumers_register ('qa-rec-dlq', '00000000-0000-0000-0000-0000000000c1');
CALL consumers_register ('qa-rec-ack', '00000000-0000-0000-0000-0000000000c2');
CALL consumers_register ('qa-rec-no', '00000000-0000-0000-0000-0000000000c2');
CALL consumers_register ('qa-rec-dlq', '00000000-0000-0000-0000-0000000000c2');
CALL log_insert_and_queue ('qa-recover', '1', 'created', '1.0', '{"n":1}'::JSONB);
SELECT
  pg_temp.qa_confirm_all ('00000000-0000-0000-0000-0000000000c1', 1);
CALL log_insert_and_queue ('qa-recover', '1', 'created', '1.0', '{"n":2}'::JSONB);
CALL log_insert_and_queue ('qa-recover', '1', 'created', '1.0', '{"n":3}'::JSONB);
SELECT
  results_eq ($$SELECT DISTINCT s.consumer_id, s.confirmed FROM pg_temp.qa_state (3) AS s$$, $$VALUES ('00000000-0000-0000-0000-0000000000c1'::UUID, FALSE)$$, 'c1 holds event 3 unconfirmed in each group');
-- c1 closes. The next publication finds the closure in each group.
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000c1');
CALL log_insert_and_queue ('qa-recover', '1', 'created', '1.0', '{"n":4}'::JSONB);
SELECT
  results_eq ($$SELECT * FROM pg_temp.qa_state (1)$$, $$VALUES ('qa-rec-ack', '00000000-0000-0000-0000-0000000000c1'::UUID, TRUE, TRUE, 0::INTEGER), ('qa-rec-dlq', NULL::UUID, FALSE, FALSE, 1::INTEGER), ('qa-rec-no', '00000000-0000-0000-0000-0000000000c1'::UUID, TRUE, TRUE, 0::INTEGER)$$, 'confirmed work: ACK_RECOVERY and NO_RECOVERY dead-letter it, DLQ_RECOVERY recovers it without its consumer and confirmation');
SELECT
  results_eq ($$SELECT * FROM pg_temp.qa_state (3)$$, $$VALUES ('qa-rec-ack', NULL::UUID, FALSE, FALSE, 1::INTEGER), ('qa-rec-dlq', NULL::UUID, FALSE, FALSE, 1::INTEGER), ('qa-rec-no', '00000000-0000-0000-0000-0000000000c1'::UUID, FALSE, TRUE, 0::INTEGER)$$, 'unconfirmed work: ACK_RECOVERY and DLQ_RECOVERY recover it, NO_RECOVERY dead-letters it');
SELECT
  results_eq ($$SELECT e.event_body ->> 'consumer_group_name', e.event FROM log AS e WHERE e.event IN ('event recovered', 'event dead-lettered', 'event released') AND e.event_body ->> 'consumer_id' = '00000000-0000-0000-0000-0000000000c1' ORDER BY e.event_id$$, $$VALUES ('qa-rec-ack', 'event dead-lettered'), ('qa-rec-ack', 'event recovered'), ('qa-rec-dlq', 'event recovered'), ('qa-rec-dlq', 'event recovered'), ('qa-rec-no', 'event dead-lettered'), ('qa-rec-no', 'event dead-lettered')$$, 'each group records its decisions as events, confirmed work first');
SELECT
  results_eq ($$SELECT d.event_id, d.consumer_confirmed_queued_event IS NULL FROM consumer_queue_read_dead_letters (NULL, 'qa-rec-no') AS d ORDER BY 1$$, $$VALUES (pg_temp.qa_event (1), FALSE), (pg_temp.qa_event (3), TRUE)$$, 'the dead-letter list shows an unconfirmed dead letter, without a confirmation time');
SELECT
  is_empty ($$SELECT * FROM consumer_queue_read_unconfirmed (NULL, 'qa-rec-no') AS u WHERE u.event_id = pg_temp.qa_event (3)$$, 'an unconfirmed dead letter is not in the unconfirmed list');
SELECT
  results_eq ($$SELECT s.aggregate, s.dead_letters FROM statistics_read_dead_letters (1) AS s WHERE s.aggregate = 'qa-recover'$$, $$VALUES ('qa-recover', 3::BIGINT)$$, 'the statistics count each dead letter, confirmed or not');
-- c2 confirms event 2 in qa-rec-dlq, so it gets the oldest waiting work there: event 1, in its
-- place before event 3.
CALL consumers_confirm ('qa-rec-dlq', '00000000-0000-0000-0000-0000000000c2', pg_temp.qa_event (2));
SELECT
  results_eq ($$SELECT s.consumer_id, s.consumer_recoveries FROM pg_temp.qa_state (1) AS s WHERE s.consumer_group_name = 'qa-rec-dlq'$$, $$VALUES ('00000000-0000-0000-0000-0000000000c2'::UUID, 1::INTEGER)$$, 'recovered work keeps its place in the event order, and a free consumer gets it');
SELECT
  results_eq ($$SELECT e.event_body -> 'consumer_group_names', e.event_body -> 'consumer_ids' FROM log AS e WHERE e.event = 'event assigned' AND e.root = pg_temp.qa_event (1)::TEXT$$, $$VALUES ('["qa-rec-dlq"]'::JSONB, '["00000000-0000-0000-0000-0000000000c2"]'::JSONB)$$, 'an event assigned records the new consumer');
-- c2 confirms event 1, gets event 3, and closes. Both are at the limit of qa-rec-dlq.
CALL consumers_confirm ('qa-rec-dlq', '00000000-0000-0000-0000-0000000000c2', pg_temp.qa_event (1));
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000c2');
CALL log_insert_and_queue ('qa-recover', '1', 'created', '1.0', '{"n":5}'::JSONB);
SELECT
  results_eq ($$SELECT s.consumer_id, s.confirmed, s.dead_lettered, s.consumer_recoveries FROM pg_temp.qa_state (1) AS s WHERE s.consumer_group_name = 'qa-rec-dlq'$$, $$VALUES ('00000000-0000-0000-0000-0000000000c2'::UUID, TRUE, TRUE, 1::INTEGER)$$, 'after the last recovery, confirmed work becomes a dead letter');
SELECT
  results_eq ($$SELECT s.consumer_id, s.confirmed, s.dead_lettered, s.consumer_recoveries FROM pg_temp.qa_state (3) AS s WHERE s.consumer_group_name = 'qa-rec-dlq'$$, $$VALUES ('00000000-0000-0000-0000-0000000000c2'::UUID, FALSE, TRUE, 1::INTEGER)$$, 'after the last recovery, unconfirmed work becomes a dead letter');
SELECT
  results_eq ($$SELECT * FROM pg_temp.qa_state (2)$$, $$VALUES ('qa-rec-ack', NULL::UUID, FALSE, FALSE, 1::INTEGER), ('qa-rec-dlq', NULL::UUID, FALSE, FALSE, 1::INTEGER), ('qa-rec-no', '00000000-0000-0000-0000-0000000000c2'::UUID, FALSE, TRUE, 0::INTEGER)$$, 'each mode applies to the work of the other consumer too, each count for itself');
-- Several subscriptions of one group can match an event. The lowest mode and the lowest limit
-- apply. Without a match, the defaults apply.
CALL log_insert ('system consumer coordination', 'qa-rec-mixed', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-mixed","aggregate":"qa-recover","event":"created","version":"1.0","recovery_mode":"DLQ_RECOVERY","recovery_limit":5}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-rec-mixed', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-mixed","aggregate":"qa-recover","event":"*","version":"1.0","recovery_mode":"NO_RECOVERY","recovery_limit":7}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-rec-limits', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-limits","aggregate":"qa-recover","event":"created","version":"1.0","recovery_limit":4}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-rec-limits', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-limits","aggregate":"qa-recover","event":"*","version":"*","recovery_mode":"DLQ_RECOVERY","recovery_limit":2}'::JSONB);
SELECT
  results_eq ($$SELECT g.name, r.recovery_mode, r.recovery_limit FROM (VALUES ('qa-rec-mixed'), ('qa-rec-limits'), ('qa-rec-none')) AS g (name) CROSS JOIN LATERAL consumer_group_recovery (g.name, pg_temp.qa_event (1)) AS r$$, $$VALUES ('qa-rec-mixed', 'NO_RECOVERY', 5::INTEGER), ('qa-rec-limits', 'ACK_RECOVERY', 2::INTEGER), ('qa-rec-none', 'ACK_RECOVERY', 3::INTEGER)$$, 'the lowest mode and the lowest limit of the matching subscriptions apply, and the defaults without a match');
SELECT
  ok (NOT has_function_privilege('public', 'consumer_group_recovery(TEXT,UUID)', 'EXECUTE'),
    'PUBLIC cannot call the recovery lookup');
SELECT
  results_eq ($$SELECT r.recovery_mode, r.recovery_limit FROM consumer_group_recovery ('index builder', pg_temp.qa_event (1)) AS r$$, $$VALUES ('ACK_RECOVERY', NULL::INTEGER)$$, 'the index builder has no subscription, and keeps ACK_RECOVERY with no limit');
-- The contract accepts each JSON integer, also 2.0.
CALL log_insert ('system consumer coordination', 'qa-rec-int', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-int","aggregate":"qa-recover","event":"created","version":"2.*","recovery_limit":2.0}'::JSONB);
SELECT
  results_eq ($$SELECT g.recovery_limit FROM consumer_groups AS g WHERE g.consumer_group_name = 'qa-rec-int'$$, $$VALUES (2::INTEGER)$$, 'a limit of 2.0 is stored as 2');
-- A replay onto a dead letter fails: it is not released and not assigned again (ADR B02).
SELECT
  throws_ok ($$INSERT INTO log (aggregate, root, event, version, event_body) VALUES ('system consumer coordination', 'qa-rec-no', 'event released', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (3), 'consumer_group_name', 'qa-rec-no', 'consumer_id', '00000000-0000-0000-0000-0000000000c1'))$$, '55000', NULL, 'the release projection refuses a dead letter');
SELECT
  throws_ok ($$INSERT INTO log (aggregate, root, event, version, event_body) VALUES ('system consumer coordination', pg_temp.qa_event (3)::TEXT, 'event assigned', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (3), 'consumer_group_names', '["qa-rec-no"]'::JSONB, 'consumer_ids', '["00000000-0000-0000-0000-0000000000c2"]'::JSONB))$$, '55000', NULL, 'the assignment projection refuses a dead letter');
-- More stand-in connections. A closed one gave its process back, so a new one can use it.
CREATE FUNCTION pg_temp.qa_connect (connection_id UUID)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)
  SELECT
    $1,
    s.pid,
    s.backend_start,
    SESSION_USER
  FROM
    pg_catalog.pg_stat_activity AS s
  WHERE
    s.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker')
    AND NOT EXISTS
    (
      SELECT
      FROM
        connections AS c
      WHERE
        c.pg_backend_pid = s.pid
        AND c.pg_backend_start = s.backend_start
    )
  ORDER BY
    s.pid
  LIMIT 1;
$$;
-- The notifications are kept, so the test reads the attempt number that an assignment of
-- waiting work gives. The replacement is rolled back with the test.
CREATE TEMPORARY TABLE qa_notified
(
  event_id UUID,
  consumer_id UUID,
  attempt INTEGER
);
-- The entry points run as the owner, so the owner writes the rows.
GRANT INSERT ON qa_notified TO owner_log;
CREATE OR REPLACE PROCEDURE consumer_queues_notify (event_id UUID, aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, choices JSONB, attempts JSONB DEFAULT NULL)
LANGUAGE sql
AS $$
  INSERT INTO pg_temp.qa_notified (event_id, consumer_id, attempt)
  SELECT
    $1,
    n.consumer_id,
    (n.payload ->> 8)::INTEGER
  FROM
    consumer_queues_notifications ($1, $2, $3, $4, $5, $6, $7, $8) AS n;
$$;
-- qa-rec-def has the defaults. qa-rec-gone has DLQ_RECOVERY, and its subscription is removed
-- before the closure. d1 is a consumer of qa-rec-def. x is a consumer of qa-rec-mixed,
-- qa-rec-limits and qa-rec-gone.
CALL log_insert ('system consumer coordination', 'qa-rec-def', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-def","aggregate":"qa-recover","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-rec-gone', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-gone","aggregate":"qa-recover","event":"created","version":"1.0","recovery_mode":"DLQ_RECOVERY"}'::JSONB);
SELECT
  pg_temp.qa_connect ('00000000-0000-0000-0000-0000000000d1');
SELECT
  pg_temp.qa_connect ('00000000-0000-0000-0000-0000000000e1');
CALL consumers_register ('qa-rec-def', '00000000-0000-0000-0000-0000000000d1');
CALL consumers_register ('qa-rec-mixed', '00000000-0000-0000-0000-0000000000e1');
CALL consumers_register ('qa-rec-limits', '00000000-0000-0000-0000-0000000000e1');
CALL consumers_register ('qa-rec-gone', '00000000-0000-0000-0000-0000000000e1');
CALL log_insert_and_queue ('qa-recover', '1', 'created', '1.0', '{"n":10}'::JSONB);
CALL consumers_confirm ('qa-rec-limits', '00000000-0000-0000-0000-0000000000e1', pg_temp.qa_event (10));
CALL consumers_confirm ('qa-rec-gone', '00000000-0000-0000-0000-0000000000e1', pg_temp.qa_event (10));
CALL log_insert ('system consumer coordination', 'qa-rec-gone', 'consumer group subscription removed', '1.0', '{"consumer_group_name":"qa-rec-gone","aggregate":"qa-recover","event":"created","version":"1.0"}'::JSONB);
-- d1 and x close. A new consumer of qa-rec-def registers after each closure, gets the work,
-- and closes too.
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000d1');
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000e1');
SELECT
  pg_temp.qa_connect ('00000000-0000-0000-0000-0000000000d2');
CALL consumers_register ('qa-rec-def', '00000000-0000-0000-0000-0000000000d2');
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000d2');
SELECT
  pg_temp.qa_connect ('00000000-0000-0000-0000-0000000000d3');
CALL consumers_register ('qa-rec-def', '00000000-0000-0000-0000-0000000000d3');
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000d3');
SELECT
  pg_temp.qa_connect ('00000000-0000-0000-0000-0000000000d4');
CALL consumers_register ('qa-rec-def', '00000000-0000-0000-0000-0000000000d4');
SELECT
  results_eq ($$SELECT s.consumer_id, s.dead_lettered, s.consumer_recoveries FROM pg_temp.qa_state (10) AS s WHERE s.consumer_group_name = 'qa-rec-def'$$, $$VALUES ('00000000-0000-0000-0000-0000000000d4'::UUID, FALSE, 3::INTEGER)$$, 'the defaults recover unconfirmed work at each of 3 closures');
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000d4');
CALL log_insert_and_queue ('qa-recover', '1', 'created', '1.0', '{"n":11}'::JSONB);
SELECT
  results_eq ($$SELECT s.consumer_id, s.confirmed, s.dead_lettered, s.consumer_recoveries FROM pg_temp.qa_state (10) AS s WHERE s.consumer_group_name = 'qa-rec-def'$$, $$VALUES ('00000000-0000-0000-0000-0000000000d4'::UUID, FALSE, TRUE, 3::INTEGER)$$, 'after 3 recoveries, the defaults dead-letter unconfirmed work at the 4th closure');
SELECT
  results_eq ($$SELECT n.consumer_id, n.attempt FROM qa_notified AS n WHERE n.event_id = pg_temp.qa_event (10) ORDER BY n.attempt, n.consumer_id$$, $$VALUES ('00000000-0000-0000-0000-0000000000d1'::UUID, 1), ('00000000-0000-0000-0000-0000000000e1'::UUID, 1), ('00000000-0000-0000-0000-0000000000d2'::UUID, 2), ('00000000-0000-0000-0000-0000000000d3'::UUID, 3), ('00000000-0000-0000-0000-0000000000d4'::UUID, 4)$$, 'an assignment of recovered work gives the attempt number from the recovery count');
SELECT
  results_eq ($$SELECT s.consumer_group_name, s.consumer_id, s.confirmed, s.dead_lettered, s.consumer_recoveries FROM pg_temp.qa_state (10) AS s WHERE s.consumer_group_name IN ('qa-rec-mixed', 'qa-rec-limits')$$, $$VALUES ('qa-rec-limits', '00000000-0000-0000-0000-0000000000e1'::UUID, TRUE, TRUE, 0::INTEGER), ('qa-rec-mixed', '00000000-0000-0000-0000-0000000000e1'::UUID, FALSE, TRUE, 0::INTEGER)$$, 'a closure in a group with several modes applies the lowest: ACK_RECOVERY for confirmed work, NO_RECOVERY for unconfirmed work');
-- qa-rec-gone gets no more publications, so a registration finds the closure there.
SELECT
  pg_temp.qa_connect ('00000000-0000-0000-0000-0000000000e2');
CALL consumers_register ('qa-rec-gone', '00000000-0000-0000-0000-0000000000e2');
SELECT
  results_eq ($$SELECT s.consumer_id, s.confirmed, s.dead_lettered, s.consumer_recoveries FROM pg_temp.qa_state (10) AS s WHERE s.consumer_group_name = 'qa-rec-gone'$$, $$VALUES ('00000000-0000-0000-0000-0000000000e1'::UUID, TRUE, TRUE, 0::INTEGER)$$, 'after the removal of the subscription, the defaults apply: confirmed work becomes a dead letter');
-- qa-rec-late has DLQ_RECOVERY. Event 20 has a deadline in one hour, and event 21 has none.
-- e3 confirms both and closes before the deadline. No test here depends on the clock.
CALL log_insert ('system consumer coordination', 'qa-rec-late', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-rec-late","aggregate":"qa-recover","event":"created","version":"1.0","recovery_mode":"DLQ_RECOVERY"}'::JSONB);
CALL log_insert ('qa-recover', '1', 'created', '1.0', '{"n":20}'::JSONB);
CALL log_insert ('system consumer coordination', pg_temp.qa_event (20)::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', pg_temp.qa_event (20), 'aggregate', 'qa-recover', 'consumer_group_names', '["qa-rec-late"]'::JSONB, 'deadline_at', pg_catalog.to_char(pg_catalog.timezone('UTC', pg_catalog.clock_timestamp() + INTERVAL '1 hour'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
SELECT
  pg_temp.qa_connect ('00000000-0000-0000-0000-0000000000e3');
CALL consumers_register ('qa-rec-late', '00000000-0000-0000-0000-0000000000e3');
CALL log_insert_and_queue ('qa-recover', '1', 'created', '1.0', '{"n":21}'::JSONB);
CALL consumers_confirm ('qa-rec-late', '00000000-0000-0000-0000-0000000000e3', pg_temp.qa_event (20));
CALL consumers_confirm ('qa-rec-late', '00000000-0000-0000-0000-0000000000e3', pg_temp.qa_event (21));
SELECT
  pg_temp.qa_close ('00000000-0000-0000-0000-0000000000e3');
SELECT
  pg_temp.qa_connect ('00000000-0000-0000-0000-0000000000e4');
CALL consumers_register ('qa-rec-late', '00000000-0000-0000-0000-0000000000e4');
SELECT
  results_eq ($$SELECT s.consumer_id, s.confirmed, s.dead_lettered, s.consumer_recoveries FROM pg_temp.qa_state (20) AS s WHERE s.consumer_group_name = 'qa-rec-late'$$, $$VALUES ('00000000-0000-0000-0000-0000000000e3'::UUID, TRUE, TRUE, 0::INTEGER)$$, 'DLQ_RECOVERY dead-letters confirmed work that has a deadline, also before the deadline: its side effect can have started');
SELECT
  results_eq ($$SELECT s.consumer_id, s.confirmed, s.dead_lettered, s.consumer_recoveries FROM pg_temp.qa_state (21) AS s WHERE s.consumer_group_name = 'qa-rec-late'$$, $$VALUES ('00000000-0000-0000-0000-0000000000e4'::UUID, FALSE, FALSE, 1::INTEGER)$$, 'in the same closure, confirmed work without a deadline is recovered');
-- The replay: remove the history and its rows, then insert the stored events again in
-- event_id order. Each row is kept whole, so the comparison covers every column.
CREATE TEMPORARY TABLE qa_queue AS
SELECT
  q AS queued
FROM
  consumer_queues AS q
WHERE
  q.event_id > pg_temp.qa_marker ();
CREATE TEMPORARY TABLE qa_consumers AS
SELECT
  c AS registered
FROM
  consumers AS c
WHERE
  c.consumer_group_name LIKE 'qa-rec-%';
CREATE TEMPORARY TABLE qa_history AS
SELECT
  e.event_id,
  e.aggregate,
  e.root,
  e.event,
  e.version,
  e.event_body,
  e.pg_session_user,
  e.connection_id,
  e.recorded_at
FROM
  log AS e
WHERE
  e.event_id > pg_temp.qa_marker ();
DELETE FROM consumer_queues AS q
WHERE q.event_id > pg_temp.qa_marker ();
DELETE FROM consumers AS c
WHERE c.consumer_group_name LIKE 'qa-rec-%';
DELETE FROM consumer_groups AS g
WHERE g.consumer_group_name LIKE 'qa-rec-%';
DELETE FROM connections_closed AS c
WHERE c.connection_id IN ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000d4', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e3');
DELETE FROM aggregates AS a USING log AS e
WHERE e.event_id > pg_temp.qa_marker ()
  AND a.aggregate = e.aggregate
  AND a.root = e.root
  AND a.event_id = e.event_id;
DELETE FROM log AS e
WHERE e.event_id > pg_temp.qa_marker ();
DO $$
DECLARE
  replayed RECORD;
BEGIN
  FOR replayed IN
    SELECT
      h.event_id,
      h.aggregate,
      h.root,
      h.event,
      h.version,
      h.event_body,
      h.pg_session_user,
      h.connection_id,
      h.recorded_at
    FROM
      qa_history AS h
    ORDER BY
      h.event_id
  LOOP
    INSERT INTO log (event_id, aggregate, root, event, version, event_body, pg_session_user, connection_id, recorded_at)
      VALUES (replayed.event_id, replayed.aggregate, replayed.root, replayed.event, replayed.version, replayed.event_body, replayed.pg_session_user, replayed.connection_id, replayed.recorded_at);
  END LOOP;
END;
$$;
SELECT
  results_eq ($$SELECT q FROM consumer_queues AS q WHERE q.event_id > pg_temp.qa_marker () ORDER BY q.consumer_group_name, q.event_id$$, $$SELECT queued FROM qa_queue ORDER BY (queued).consumer_group_name, (queued).event_id$$, 'the replay gives the same queue: recoveries, counts and dead letters');
SELECT
  results_eq ($$SELECT c FROM consumers AS c WHERE c.consumer_group_name LIKE 'qa-rec-%' ORDER BY c.consumer_group_name, c.consumer_id$$, $$SELECT registered FROM qa_consumers ORDER BY (registered).consumer_group_name, (registered).consumer_id$$, 'the replay gives the same consumers, also their draining state');
SELECT
  results_eq ($$SELECT event_id, event FROM log WHERE event_id > pg_temp.qa_marker () ORDER BY event_id$$, $$SELECT event_id, event FROM qa_history ORDER BY event_id$$, 'the replay appends no event: no recovery is decided again');
SELECT
  finish ();
ROLLBACK;
