BEGIN;
SELECT
  plan (94);
-- The limits of the unconfirmed, the ongoing and the unfinished work of a consumer group (RFC
-- 0069). qa_state gives the published events of a group in order: "-" waits, "a1" is assigned to
-- consumer 1, "c1" is confirmed, "f1" is finalized, and "d1" is a dead letter.
-- A test has one connection, so each consumer is a stand-in connection (ADR B05). Each points at a
-- server process, so it stays open (RFC 0026).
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
  1000000000300 + a.n,
  a.pid,
  a.backend_start,
  SESSION_USER,
  'qa_channel_' || a.n
FROM
  a
WHERE
  a.n <= 5;
CREATE PROCEDURE pg_temp.qa_group (group_name TEXT, recovery TEXT)
LANGUAGE plpgsql
AS $$
DECLARE
  appended NUMERIC;
BEGIN
  CALL log_insert ('system contract', NULL, 'contract registered', '1.0', pg_catalog.jsonb_build_object('aggregate', group_name, 'event', 'created', 'schema', '{"type":"object"}'::JSONB), appended);
  appended := NULL;
  CALL log_insert ('system consumer coordination', group_name, 'consumer group subscription registered', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'aggregate', group_name, 'event', 'created', 'version', '1.0', 'recovery_mode', recovery, 'recovery_limit', 1), appended);
END;
$$;
CREATE PROCEDURE pg_temp.qa_publish (group_name TEXT, count INTEGER)
LANGUAGE plpgsql
AS $$
DECLARE
  appended NUMERIC;
BEGIN
  FOR i IN 1..count LOOP
    appended := NULL;
    CALL log_insert_and_queue (group_name, '1', 'created', '1.0', '{}'::JSONB, appended);
  END LOOP;
END;
$$;
CREATE FUNCTION pg_temp.qa_event (group_name TEXT, item INTEGER)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    e.event_id
  FROM
    log AS e
  WHERE
    e.aggregate = group_name
  ORDER BY
    e.event_id
  LIMIT 1 OFFSET item - 1;
$$;
CREATE FUNCTION pg_temp.qa_state (group_name TEXT)
  RETURNS TEXT
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.string_agg(
      CASE WHEN q.consumer_id IS NULL THEN
        '-'
      WHEN q.consumer_dead_lettered_queued_event IS NOT NULL THEN
        'd' || q.consumer_id - 1000000000300
      WHEN q.consumer_finalized_queued_event IS NOT NULL THEN
        'f' || q.consumer_id - 1000000000300
      WHEN q.consumer_confirmed_queued_event IS NOT NULL THEN
        'c' || q.consumer_id - 1000000000300
      ELSE
        'a' || q.consumer_id - 1000000000300
      END, ' ' ORDER BY q.event_id)
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = group_name;
$$;
-- Confirms or finalizes an event as a consumer. Returns "ok", or the SQLSTATE.
CREATE FUNCTION pg_temp.qa_do (group_name TEXT, action TEXT, consumer INTEGER, item INTEGER)
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  state TEXT;
  appended NUMERIC;
BEGIN
  IF action = 'confirm' THEN
    CALL consumers_confirm (group_name, 1000000000300 + consumer, pg_temp.qa_event (group_name, item), appended);
  ELSE
    CALL consumers_finalize (group_name, 1000000000300 + consumer, pg_temp.qa_event (group_name, item), appended);
  END IF;
  RETURN 'ok';
EXCEPTION
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS state = returned_sqlstate;
    RETURN state;
END;
$$;
-- The limits go through the entry point of a client, which then runs an assignment pass.
CREATE FUNCTION pg_temp.qa_limit (group_name TEXT, limits JSONB)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
DECLARE
  appended NUMERIC;
BEGIN
  CALL log_insert_with_retry ('system consumer coordination', group_name, CASE WHEN limits IS NULL THEN
      'consumer group unlimited'
    ELSE
      'consumer group limited'
    END, '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name) || COALESCE(limits, '{}'), appended);
END;
$$;
CREATE FUNCTION pg_temp.qa_valid (limits JSONB)
  RETURNS BOOLEAN
  LANGUAGE plpgsql
  AS $$
DECLARE
  idempotent BOOLEAN;
BEGIN
  CALL contract_validate ('system consumer coordination', 'consumer group limited', '1.0', '{"consumer_group_name":"qa-limit"}'::JSONB || limits, idempotent);
  RETURN TRUE;
EXCEPTION
  WHEN OTHERS THEN
    RETURN FALSE;
END;
$$;
-- The configuration.
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.bool_and(pg_temp.qa_valid (pg_catalog.jsonb_build_object(l.name, v.value)))
      FROM
        pg_catalog.unnest('{consumer_unconfirmed,consumer_ongoing,consumer_unfinished,group_unconfirmed,group_ongoing,group_unfinished}'::TEXT[]) AS l (name)
        CROSS JOIN pg_catalog.unnest('{1,1000}'::INTEGER[]) AS v (value)
    ),
      'each limit alone is valid, from 1 to 1000'
  );
SELECT
  ok (pg_temp.qa_valid ('{"consumer_unconfirmed": 1, "consumer_ongoing": 2, "consumer_unfinished": 3, "group_unconfirmed": 4, "group_ongoing": 5, "group_unfinished": 6}'), 'all limits together are valid');
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.bool_and(NOT pg_temp.qa_valid (pg_catalog.jsonb_build_object(l.name, v.value)))
      FROM
        pg_catalog.unnest('{consumer_unconfirmed,consumer_ongoing,consumer_unfinished,group_unconfirmed,group_ongoing,group_unfinished}'::TEXT[]) AS l (name)
        CROSS JOIN pg_catalog.jsonb_array_elements('[0,-1,1001,1.5,"2",null,true]'::JSONB) AS v (value)
    ),
      'zero, a negative value, a value above 1000, a fraction, a text, a null and a Boolean are not valid for any limit'
  );
SELECT
  ok (NOT pg_temp.qa_valid ('{}'), 'an event with no limit is not valid');
SELECT
  ok (NOT pg_temp.qa_valid ('{"consumer_unfinished":2,"consumer_unfinnished":2}'), 'an unknown name is not valid');
SELECT
  throws_like ($$CALL contract_validate ('system consumer coordination', 'consumer group limited', '1.0', '{"group_unfinished":2}'::JSONB)$$, '%invalid contract%', 'the group is necessary');
-- The projection.
SELECT
  pg_temp.qa_limit ('qa-shape', '{"group_unfinished": 9}');
SELECT
  results_eq ($$SELECT consumer_group_name, limit_consumer_unconfirmed, limit_consumer_ongoing, limit_consumer_unfinished, limit_group_unconfirmed, limit_group_ongoing, limit_group_unfinished FROM structure_read_limits () AS l WHERE l.consumer_group_name = 'qa-shape'$$, $$VALUES ('qa-shape', 1, NULL::INTEGER, NULL::INTEGER, NULL::INTEGER, NULL::INTEGER, 9)$$, 'a limit that is left out is no limit, and the unconfirmed work of a consumer is then 1');
SELECT
  pg_temp.qa_limit ('qa-shape', '{"consumer_unconfirmed": 1, "consumer_ongoing": 2, "consumer_unfinished": 3, "group_unconfirmed": 4, "group_ongoing": 5, "group_unfinished": 6}');
SELECT
  results_eq ($$SELECT consumer_group_name, limit_consumer_unconfirmed, limit_consumer_ongoing, limit_consumer_unfinished, limit_group_unconfirmed, limit_group_ongoing, limit_group_unfinished FROM structure_read_limits () AS l WHERE l.consumer_group_name = 'qa-shape'$$, $$VALUES ('qa-shape', 1, 2, 3, 4, 5, 6)$$, 'a new event replaces the limits');
SELECT
  pg_temp.qa_limit ('qa-shape', '{"consumer_ongoing": 7}');
SELECT
  results_eq ($$SELECT consumer_group_name, limit_consumer_unconfirmed, limit_consumer_ongoing, limit_consumer_unfinished, limit_group_unconfirmed, limit_group_ongoing, limit_group_unfinished FROM structure_read_limits () AS l WHERE l.consumer_group_name = 'qa-shape'$$, $$VALUES ('qa-shape', 1, 7, NULL::INTEGER, NULL::INTEGER, NULL::INTEGER, NULL::INTEGER)$$, 'an event removes each earlier limit that it leaves out');
SELECT
  pg_temp.qa_limit ('qa-shape', NULL);
SELECT
  is_empty ($$SELECT 1 FROM consumer_group_limits WHERE consumer_group_name = 'qa-shape'$$, 'consumer group unlimited removes the limits');
SELECT
  lives_ok ($$SELECT pg_temp.qa_limit ('qa-shape', NULL)$$, 'a group with no limits can be unlimited');
-- Issue #25, example 1: with no limits, the confirmation of A makes B eligible.
CALL pg_temp.qa_group ('qa-one', 'DLQ_RECOVERY');
CALL consumers_register ('qa-one', 1000000000301);
CALL pg_temp.qa_publish ('qa-one', 2);
SELECT
  IS (pg_temp.qa_state ('qa-one'), 'a1 -', 'with no limits, B waits while A is unconfirmed');
SELECT
  IS (pg_temp.qa_do ('qa-one', 'confirm', 1, 1),
    'ok',
    'A is confirmed');
SELECT
  IS (pg_temp.qa_state ('qa-one'), 'c1 a1', 'the confirmation of A assigns B: one ongoing and one unconfirmed');
CALL pg_temp.qa_publish ('qa-one', 1);
SELECT
  IS (pg_temp.qa_do ('qa-one', 'finalize', 1, 1),
    'ok',
    'A is finalized');
SELECT
  IS (pg_temp.qa_state ('qa-one'), 'f1 a1 -', 'the finalization of A leaves the unconfirmed slot of B occupied, so C waits');
SELECT
  IS (pg_temp.qa_do ('qa-one', 'confirm', 1, 2),
    'ok',
    'B is confirmed');
SELECT
  IS (pg_temp.qa_state ('qa-one'), 'f1 c1 a1', 'the confirmation of B makes C eligible');
-- Issue #25, example 2: with one unfinished event, only the finalization of A makes B eligible.
CALL pg_temp.qa_group ('qa-two', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-two', '{"consumer_unfinished": 1}');
CALL consumers_register ('qa-two', 1000000000301);
CALL pg_temp.qa_publish ('qa-two', 2);
SELECT
  IS (pg_temp.qa_do ('qa-two', 'confirm', 1, 1),
    'ok',
    'A is confirmed');
SELECT
  IS (pg_temp.qa_state ('qa-two'), 'c1 -', 'the confirmation of A does not assign B');
SELECT
  IS (pg_temp.qa_do ('qa-two', 'finalize', 1, 1),
    'ok',
    'A is finalized');
SELECT
  IS (pg_temp.qa_state ('qa-two'), 'f1 a1', 'the finalization of A assigns B');
-- Each limit alone.
CALL pg_temp.qa_group ('qa-unconfirmed', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-unconfirmed', '{"consumer_unconfirmed": 2}');
CALL consumers_register ('qa-unconfirmed', 1000000000301);
CALL consumers_register ('qa-unconfirmed', 1000000000302);
CALL pg_temp.qa_publish ('qa-unconfirmed', 5);
SELECT
  IS (pg_temp.qa_state ('qa-unconfirmed'), 'a1 a2 a1 a2 -', 'consumer_unconfirmed 2 gives each consumer two events, and spreads them');
SELECT
  IS (pg_temp.qa_do ('qa-unconfirmed', 'confirm', 2, 4),
    'ok',
    'a consumer confirms its events in any order');
SELECT
  IS (pg_temp.qa_state ('qa-unconfirmed'), 'a1 a2 a1 c2 a2', 'the confirmation frees one slot');
CALL pg_temp.qa_group ('qa-fill', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-fill', '{"consumer_unconfirmed": 3}');
CALL pg_temp.qa_publish ('qa-fill', 4);
CALL consumers_register ('qa-fill', 1000000000301);
SELECT
  IS (pg_temp.qa_state ('qa-fill'), 'a1 a1 a1 -', 'one registration fills all slots of the consumer');
CALL pg_temp.qa_group ('qa-ongoing', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-ongoing', '{"consumer_ongoing": 1}');
CALL consumers_register ('qa-ongoing', 1000000000301);
CALL consumers_register ('qa-ongoing', 1000000000302);
CALL pg_temp.qa_publish ('qa-ongoing', 2);
SELECT
  IS (pg_temp.qa_do ('qa-ongoing', 'confirm', 1, 1),
    'ok',
    'the first confirmation is below consumer_ongoing 1');
CALL pg_temp.qa_publish ('qa-ongoing', 1);
SELECT
  IS (pg_temp.qa_do ('qa-ongoing', 'confirm', 1, 3),
    '53400',
    'a confirmation above consumer_ongoing fails');
SELECT
  IS (pg_temp.qa_state ('qa-ongoing'), 'c1 a2 a1', 'the refused event stays assigned to its consumer');
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.count(*)
      FROM
        log AS e
      WHERE
        e.root = 'qa-ongoing'
        AND e.event = 'event confirmed'
    ),
      1::BIGINT,
      'a refusal appends no event'
  );
SELECT
  IS (pg_temp.qa_do ('qa-ongoing', 'confirm', 2, 2),
    'ok',
    'consumer_ongoing counts each consumer alone');
SELECT
  IS (pg_temp.qa_do ('qa-ongoing', 'confirm', 1, 2),
    '55000',
    'the confirmation of the work of another consumer keeps its error, also at the limit');
SELECT
  IS (pg_temp.qa_do ('qa-ongoing', 'confirm', 1, 1),
    '55000',
    'a second confirmation keeps its error, also at the limit');
SELECT
  IS (pg_temp.qa_do ('qa-ongoing', 'finalize', 1, 1),
    'ok',
    'the consumer finalizes');
SELECT
  IS (pg_temp.qa_do ('qa-ongoing', 'confirm', 1, 3),
    'ok',
    'after the finalization, the same confirmation is admitted');
SELECT
  IS (pg_temp.qa_state ('qa-ongoing'), 'f1 c2 c1', 'the refused event is confirmed one time');
CALL pg_temp.qa_group ('qa-unfinished', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-unfinished', '{"consumer_unfinished": 2}');
CALL consumers_register ('qa-unfinished', 1000000000301);
CALL consumers_register ('qa-unfinished', 1000000000302);
CALL pg_temp.qa_publish ('qa-unfinished', 2);
SELECT
  IS (pg_temp.qa_do ('qa-unfinished', 'confirm', 1, 1),
    'ok',
    'consumer 1 confirms');
CALL pg_temp.qa_publish ('qa-unfinished', 3);
SELECT
  IS (pg_temp.qa_state ('qa-unfinished'), 'c1 a2 a1 - -', 'consumer_unfinished 2 is one ongoing and one unconfirmed event');
SELECT
  IS (pg_temp.qa_do ('qa-unfinished', 'confirm', 1, 3),
    'ok',
    'consumer 1 confirms its second event');
SELECT
  IS (pg_temp.qa_state ('qa-unfinished'), 'c1 a2 c1 - -', 'a consumer with two ongoing events gets no work');
SELECT
  IS (pg_temp.qa_do ('qa-unfinished', 'finalize', 1, 3),
    'ok',
    'consumer 1 finalizes one event');
SELECT
  IS (pg_temp.qa_state ('qa-unfinished'), 'c1 a2 f1 a1 -', 'one finalization frees one slot');
CALL pg_temp.qa_group ('qa-group-unconfirmed', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-group-unconfirmed', '{"group_unconfirmed": 2}');
CALL consumers_register ('qa-group-unconfirmed', 1000000000301);
CALL consumers_register ('qa-group-unconfirmed', 1000000000302);
CALL consumers_register ('qa-group-unconfirmed', 1000000000303);
CALL pg_temp.qa_publish ('qa-group-unconfirmed', 4);
SELECT
  IS (pg_temp.qa_state ('qa-group-unconfirmed'), 'a1 a2 - -', 'group_unconfirmed 2 leaves a free consumer without work');
SELECT
  IS (pg_temp.qa_do ('qa-group-unconfirmed', 'confirm', 1, 1),
    'ok',
    'consumer 1 confirms');
SELECT
  IS (pg_temp.qa_state ('qa-group-unconfirmed'), 'c1 a2 a3 -', 'the confirmation frees one slot of the group');
CALL pg_temp.qa_group ('qa-group-ongoing', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-group-ongoing', '{"group_ongoing": 1}');
CALL consumers_register ('qa-group-ongoing', 1000000000301);
CALL consumers_register ('qa-group-ongoing', 1000000000302);
CALL pg_temp.qa_publish ('qa-group-ongoing', 2);
SELECT
  IS (pg_temp.qa_do ('qa-group-ongoing', 'confirm', 1, 1),
    'ok',
    'consumer 1 gets the only ongoing slot of the group');
SELECT
  IS (pg_temp.qa_do ('qa-group-ongoing', 'confirm', 2, 2),
    '53400',
    'group_ongoing 1 refuses the confirmation of another consumer');
SELECT
  IS (pg_temp.qa_do ('qa-group-ongoing', 'finalize', 1, 1),
    'ok',
    'consumer 1 finalizes');
SELECT
  IS (pg_temp.qa_do ('qa-group-ongoing', 'confirm', 2, 2),
    'ok',
    'then the other consumer is admitted');
CALL pg_temp.qa_group ('qa-group-unfinished', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-group-unfinished', '{"group_unfinished": 2}');
CALL consumers_register ('qa-group-unfinished', 1000000000301);
CALL consumers_register ('qa-group-unfinished', 1000000000302);
CALL consumers_register ('qa-group-unfinished', 1000000000303);
CALL pg_temp.qa_publish ('qa-group-unfinished', 4);
SELECT
  IS (pg_temp.qa_do ('qa-group-unfinished', 'confirm', 1, 1),
    'ok',
    'consumer 1 confirms');
SELECT
  IS (pg_temp.qa_state ('qa-group-unfinished'), 'c1 a2 - -', 'the confirmation frees no slot of group_unfinished');
SELECT
  IS (pg_temp.qa_do ('qa-group-unfinished', 'finalize', 1, 1),
    'ok',
    'consumer 1 finalizes');
SELECT
  IS (pg_temp.qa_state ('qa-group-unfinished'), 'f1 a2 a3 -', 'the finalization assigns one event, and no more');
-- The group holds exactly the limit of its one consumer, and is below its own limit. The work of the
-- consumer is counted from this value on (consumer_queues_assign_waiting, consumers_confirm).
CALL pg_temp.qa_group ('qa-bound', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-bound', '{"consumer_unfinished": 1, "group_unfinished": 3}');
CALL consumers_register ('qa-bound', 1000000000301);
CALL pg_temp.qa_publish ('qa-bound', 2);
SELECT
  IS (pg_temp.qa_do ('qa-bound', 'confirm', 1, 1),
    'ok',
    'the only consumer confirms');
SELECT
  IS (pg_temp.qa_state ('qa-bound'), 'c1 -', 'a group below group_unfinished does not pass consumer_unfinished');
CALL pg_temp.qa_group ('qa-bound-ongoing', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-bound-ongoing', '{"consumer_ongoing": 1, "group_ongoing": 3}');
CALL consumers_register ('qa-bound-ongoing', 1000000000301);
CALL pg_temp.qa_publish ('qa-bound-ongoing', 2);
SELECT
  IS (pg_temp.qa_do ('qa-bound-ongoing', 'confirm', 1, 1),
    'ok',
    'the only consumer confirms its first event');
SELECT
  IS (pg_temp.qa_do ('qa-bound-ongoing', 'confirm', 1, 2),
    '53400',
    'a group below group_ongoing does not pass consumer_ongoing');
-- A change of the limits.
SELECT
  pg_temp.qa_limit ('qa-group-unfinished', '{"group_unfinished": 3}');
SELECT
  IS (pg_temp.qa_state ('qa-group-unfinished'), 'f1 a2 a3 a1', 'a higher limit assigns waiting work at once');
CALL pg_temp.qa_publish ('qa-group-unfinished', 2);
SELECT
  pg_temp.qa_limit ('qa-group-unfinished', '{"group_unfinished": 1}');
SELECT
  IS (pg_temp.qa_state ('qa-group-unfinished'), 'f1 a2 a3 a1 - -', 'a lower limit takes no work back');
SELECT
  IS (pg_temp.qa_do ('qa-group-unfinished', 'confirm', 2, 2),
    'ok',
    'work above a lower limit can be confirmed');
SELECT
  IS (pg_temp.qa_do ('qa-group-unfinished', 'finalize', 2, 2),
    'ok',
    'and finalized');
SELECT
  IS (pg_temp.qa_state ('qa-group-unfinished'), 'f1 f2 a3 a1 - -', 'the group gets no work while it is above the limit');
SELECT
  pg_temp.qa_limit ('qa-group-unfinished', NULL);
SELECT
  IS (pg_temp.qa_state ('qa-group-unfinished'), 'f1 f2 a3 a1 a2 -', 'the removal of the limits assigns waiting work at once');
-- An unregister. The ongoing work of a consumer that drains counts for the group.
CALL pg_temp.qa_group ('qa-drain', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-drain', '{"group_unfinished": 2}');
CALL consumers_register ('qa-drain', 1000000000301);
CALL consumers_register ('qa-drain', 1000000000302);
CALL pg_temp.qa_publish ('qa-drain', 4);
SELECT
  IS (pg_temp.qa_do ('qa-drain', 'confirm', 1, 1),
    'ok',
    'consumer 1 confirms');
CALL consumers_unregister ('qa-drain', 1000000000302);
SELECT
  IS (pg_temp.qa_state ('qa-drain'), 'c1 a1 - -', 'the released event uses the one slot that its release frees');
CALL consumers_unregister ('qa-drain', 1000000000301);
CALL consumers_register ('qa-drain', 1000000000303);
CALL consumers_register ('qa-drain', 1000000000304);
SELECT
  IS (pg_temp.qa_state ('qa-drain'), 'c1 a3 - -', 'the ongoing work of a consumer that drains keeps its slot');
SELECT
  IS (pg_temp.qa_do ('qa-drain', 'finalize', 1, 1),
    'ok',
    'the consumer that drains finalizes');
SELECT
  IS (pg_temp.qa_state ('qa-drain'), 'f1 a3 a4 -', 'its finalization assigns waiting work');
-- A closed connection. Each recovery and each dead letter frees its slot one time.
CREATE FUNCTION pg_temp.qa_close (consumer INTEGER)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  UPDATE
    connections
  SET
    pg_backend_pid = 0,
    pg_backend_start = 'epoch'::TIMESTAMPTZ + consumer * INTERVAL '1 microsecond'
  WHERE
    connections.connection_id = 1000000000300 + consumer;
$$;
CALL pg_temp.qa_group ('qa-closed', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-closed', '{"group_unfinished": 1}');
CALL consumers_register ('qa-closed', 1000000000301);
CALL consumers_register ('qa-closed', 1000000000302);
CALL consumers_register ('qa-closed', 1000000000303);
CALL pg_temp.qa_publish ('qa-closed', 3);
SELECT
  IS (pg_temp.qa_do ('qa-closed', 'confirm', 1, 1),
    'ok',
    'consumer 1 confirms');
SELECT
  pg_temp.qa_close (1);
SELECT
  consumer_queues_assign_waiting (ARRAY['qa-closed']);
SELECT
  IS (pg_temp.qa_state ('qa-closed'), 'a2 - -', 'the recovered event uses the slot that its recovery frees');
SELECT
  IS (pg_temp.qa_do ('qa-closed', 'confirm', 2, 1),
    'ok',
    'consumer 2 confirms the second attempt');
SELECT
  pg_temp.qa_close (2);
SELECT
  consumer_queues_assign_waiting (ARRAY['qa-closed']);
SELECT
  IS (pg_temp.qa_state ('qa-closed'), 'd2 a3 -', 'the dead letter frees one slot, for one event');
-- The limits and the pace. Neither passes the other (RFC 0035).
CALL pg_temp.qa_group ('qa-both', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-both', '{"group_unfinished": 1}');
CALL consumers_register ('qa-both', 1000000000303);
CALL consumers_register ('qa-both', 1000000000304);
CALL log_insert ('system consumer coordination', 'qa-both', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-both","events":1,"seconds":60}'::JSONB);
CALL pg_temp.qa_publish ('qa-both', 3);
SELECT
  IS (pg_temp.qa_state ('qa-both'), 'a3 - -', 'the first event uses the window and the slot');
CALL consumer_queues_step ('qa-both', pg_catalog.clock_timestamp() + INTERVAL '61 seconds');
SELECT
  IS (pg_temp.qa_state ('qa-both'), 'a3 - -', 'an expired window does not pass the limit');
SELECT
  IS (pg_temp.qa_do ('qa-both', 'confirm', 3, 1),
    'ok',
    'consumer 3 confirms');
SELECT
  IS (pg_temp.qa_do ('qa-both', 'finalize', 3, 1),
    'ok',
    'consumer 3 finalizes');
SELECT
  IS (pg_temp.qa_state ('qa-both'), 'f3 - -', 'a free slot does not pass the pace');
CALL consumer_queues_step ('qa-both', pg_catalog.clock_timestamp() + INTERVAL '61 seconds');
SELECT
  IS (pg_temp.qa_state ('qa-both'), 'f3 a4 -', 'with a free slot and an expired window, the step assigns one event');
-- Due work waits for a slot too, and only the step assigns it.
CALL pg_temp.qa_group ('qa-due', 'DLQ_RECOVERY');
SELECT
  pg_temp.qa_limit ('qa-due', '{"group_unfinished": 1}');
CALL consumers_register ('qa-due', 1000000000303);
CALL consumers_register ('qa-due', 1000000000304);
CALL pg_temp.qa_publish ('qa-due', 1);
CALL log_insert_and_queue_due ('qa-due', '1', 'created', '1.0', '{}'::JSONB, pg_catalog.now() - INTERVAL '1 minute', NULL);
CALL consumer_queues_step ('qa-due', pg_catalog.clock_timestamp());
SELECT
  IS (pg_temp.qa_state ('qa-due'), 'a3 -', 'due work does not pass the limit');
SELECT
  IS (pg_temp.qa_do ('qa-due', 'confirm', 3, 1),
    'ok',
    'consumer 3 confirms');
SELECT
  IS (pg_temp.qa_do ('qa-due', 'finalize', 3, 1),
    'ok',
    'consumer 3 finalizes');
CALL consumer_queues_step ('qa-due', pg_catalog.clock_timestamp());
SELECT
  IS (pg_temp.qa_state ('qa-due'), 'f3 a4', 'the next step assigns the due work');
-- All limits together, on 400 random transitions of three consumers, in two groups. In the second
-- group each consumer has one unconfirmed event at most, so a pass can use the consumer choice of a
-- group with no limits, but only while no consumer can be at its unfinished limit. After each transition,
-- no limit is exceeded, the counts of the log and of the queue are equal, and no event waits while a
-- consumer is eligible. The seed makes the run the same each time.
CREATE PROCEDURE pg_temp.qa_walk_group (group_name TEXT, limits JSONB)
LANGUAGE plpgsql
AS $$
DECLARE
  appended NUMERIC;
BEGIN
  CALL pg_temp.qa_group (group_name, 'DLQ_RECOVERY');
  PERFORM
    pg_temp.qa_limit (group_name, limits);
  FOR consumer IN 3..5 LOOP
    appended := NULL;
    CALL consumers_register (group_name, 1000000000300 + consumer, appended);
  END LOOP;
END;
$$;
CALL pg_temp.qa_walk_group ('qa-walk', '{"consumer_unconfirmed": 2, "consumer_ongoing": 2, "consumer_unfinished": 3, "group_unconfirmed": 4, "group_ongoing": 4, "group_unfinished": 6}');
CALL pg_temp.qa_walk_group ('qa-walk-one', '{"consumer_unconfirmed": 1, "consumer_ongoing": 2, "consumer_unfinished": 2, "group_unconfirmed": 2, "group_ongoing": 5, "group_unfinished": 5}');
CREATE FUNCTION pg_temp.qa_walk (group_name TEXT)
  RETURNS TABLE
  (
    problems TEXT[],
    refused BIGINT,
    finalized BIGINT
  )
  LANGUAGE plpgsql
  AS $$
DECLARE
  limits consumer_group_limits;
  picked RECORD;
  held RECORD;
  result TEXT;
  appended NUMERIC;
BEGIN
  PERFORM
    pg_catalog.setseed(0.42);
  SELECT
    l.* INTO limits
  FROM
    consumer_group_limits AS l
  WHERE
    l.consumer_group_name = group_name;
  problems := '{}';
  refused := 0;
  FOR step IN 1..400 LOOP
    SELECT
      q.event_id,
      q.consumer_id,
      q.consumer_confirmed_queued_event IS NOT NULL AS confirmed INTO picked
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name = group_name
      AND q.consumer_id IS NOT NULL
      AND q.consumer_finalized_queued_event IS NULL
    ORDER BY
      pg_catalog.random()
    LIMIT 1;
    IF picked.event_id IS NULL OR pg_catalog.random() < 0.35 THEN
      CALL pg_temp.qa_publish (group_name, 1);
    ELSIF picked.confirmed AND pg_catalog.random() < 0.6 THEN
      appended := NULL;
      CALL consumers_finalize (group_name, picked.consumer_id, picked.event_id, appended);
    ELSIF NOT picked.confirmed THEN
      BEGIN
        appended := NULL;
        CALL consumers_confirm (group_name, picked.consumer_id, picked.event_id, appended);
      EXCEPTION
        WHEN configuration_limit_exceeded THEN
          refused := refused + 1;
      END;
    END IF;
    SELECT
      COALESCE(MAX(c.unconfirmed), 0) AS consumer_unconfirmed,
      COALESCE(MAX(c.ongoing), 0) AS consumer_ongoing,
      COALESCE(MAX(c.unconfirmed + c.ongoing), 0) AS consumer_unfinished,
      COALESCE(SUM(c.unconfirmed), 0) AS group_unconfirmed,
      COALESCE(SUM(c.ongoing), 0) AS group_ongoing,
      COALESCE(SUM(c.unconfirmed + c.ongoing), 0) AS group_unfinished,
      COALESCE(pg_catalog.bool_or(c.unconfirmed < limits.limit_consumer_unconfirmed
          AND c.unconfirmed + c.ongoing < limits.limit_consumer_unfinished), FALSE) AS eligible,
          (
            SELECT
            pg_catalog.count(*)
            FROM
            consumer_queues AS q
            WHERE
            q.consumer_group_name = group_name
            AND q.consumer_id IS NULL
          ) AS waiting,
          (
            SELECT
            pg_catalog.count(*) FILTER (WHERE e.event = 'event confirmed') - pg_catalog.count(*) FILTER (WHERE e.event = 'event finalized')
            FROM
            log AS e
            WHERE
            e.aggregate = 'system consumer coordination'
            AND e.root = group_name
          ) AS logged_ongoing INTO held
    FROM
    (
      SELECT
        pg_catalog.count(q.event_id) FILTER (WHERE q.consumer_confirmed_queued_event IS NULL) AS unconfirmed,
        pg_catalog.count(q.event_id) FILTER (WHERE q.consumer_confirmed_queued_event IS NOT NULL
          AND q.consumer_finalized_queued_event IS NULL) AS ongoing
      FROM
        consumers AS r
      LEFT JOIN consumer_queues AS q ON q.consumer_group_name = r.consumer_group_name
        AND q.consumer_id = r.consumer_id
      WHERE
      r.consumer_group_name = group_name
      GROUP BY
      r.consumer_id
    ) AS c;
    result := CASE WHEN held.consumer_unconfirmed > limits.limit_consumer_unconfirmed
      OR held.consumer_ongoing > limits.limit_consumer_ongoing
      OR held.consumer_unfinished > limits.limit_consumer_unfinished
      OR held.group_unconfirmed > limits.limit_group_unconfirmed
      OR held.group_ongoing > limits.limit_group_ongoing
      OR held.group_unfinished > limits.limit_group_unfinished THEN
      'above a limit'
    WHEN held.logged_ongoing <> held.group_ongoing THEN
      'the log and the queue differ'
    WHEN held.waiting > 0
      AND held.eligible
      AND held.group_unconfirmed < limits.limit_group_unconfirmed
      AND held.group_unfinished < limits.limit_group_unfinished THEN
      'work waits with a free slot'
    END;
    IF result IS NOT NULL THEN
      problems := problems || pg_catalog.format('%s: %s %s', step, result, held);
    END IF;
  END LOOP;
  SELECT
    pg_catalog.count(*) INTO finalized
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = group_name
    AND q.consumer_finalized_queued_event IS NOT NULL;
  RETURN NEXT;
END;
$$;
CREATE TEMPORARY TABLE qa_walked AS
SELECT
  g.name AS group_name,
  w.problems,
  w.refused,
  w.finalized
FROM
(
  VALUES ('qa-walk'),
    ('qa-walk-one')
) AS g (name)
  CROSS JOIN LATERAL pg_temp.qa_walk (g.name) AS w;
SELECT
  IS (w.problems, '{}'::TEXT[], w.group_name || ': after each transition, no limit is exceeded, and no work waits with a free slot')
FROM
  qa_walked AS w
ORDER BY
  w.group_name;
SELECT
  cmp_ok (w.finalized, '>', 40::BIGINT, w.group_name || ': the walk has finalized work')
FROM
  qa_walked AS w
ORDER BY
  w.group_name;
-- Only in the first group can a consumer hold unconfirmed work while its ongoing slots are full.
SELECT
  cmp_ok (w.refused, '>', 5::BIGINT, w.group_name || ': the walk has refused confirmations')
FROM
  qa_walked AS w
WHERE
  w.group_name = 'qa-walk';
-- Who limits a group (ADR C04). limiter_consumer_group adds to the role that calls the entry point.
CREATE ROLE qa_limit_writer NOLOGIN IN ROLE writer_log;
CREATE ROLE qa_limit_limiter NOLOGIN IN ROLE writer_log;
GRANT limiter_consumer_group TO qa_limit_limiter;
-- Runs the statement as the role. Returns the SQLSTATE and the message, or NULL if the call did not fail.
CREATE FUNCTION pg_temp.qa_as (role_name TEXT, statement TEXT)
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  state TEXT;
  message TEXT;
BEGIN
  EXECUTE pg_catalog.format('SET SESSION AUTHORIZATION %I', role_name);
  EXECUTE statement;
  RESET SESSION AUTHORIZATION;
  RETURN NULL;
EXCEPTION
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS state = returned_sqlstate,
      message = message_text;
    RETURN state || ' ' || message;
END;
$$;
SELECT
  IS (pg_temp.qa_as ('qa_limit_writer', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group limited', '1.0', '{"consumer_group_name": "qa-roles", "group_unfinished": 1}'::JSONB, NULL)$$),
    '42501 only limiters can append consumer group limited',
    'a writer that is not a limiter cannot limit a group');
SELECT
  IS (pg_temp.qa_as ('qa_limit_writer', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group unlimited', '1.0', '{"consumer_group_name": "qa-roles"}'::JSONB, NULL)$$),
    '42501 only limiters can append consumer group unlimited',
    'a writer that is not a limiter cannot remove limits');
SELECT
  IS (pg_temp.qa_as ('qa_limit_limiter', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group limited', '1.0', '{"consumer_group_name": "qa-roles", "group_unfinished": 1}'::JSONB, NULL)$$), NULL, 'a writer with limiter_consumer_group limits a group');
SELECT
  IS (pg_temp.qa_as ('qa_limit_limiter', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group unlimited', '1.0', '{"consumer_group_name": "qa-roles"}'::JSONB, NULL)$$), NULL, 'a writer with limiter_consumer_group removes the limits');
SELECT
  IS (pg_temp.qa_as ('qa_limit_limiter', $$CALL log_insert_with_retry ('system consumer coordination', 'index builder', 'consumer group limited', '1.0', '{"consumer_group_name": "index builder", "group_unfinished": 1}'::JSONB, NULL)$$),
    '42501 consumer group index builder is reserved for the system',
    'the group of the index builder cannot be limited');
SELECT
  IS (pg_temp.qa_as ('qa_limit_writer', $$CALL log_insert_with_retry ('system consumer coordination', 'qa-one', 'event finalized', '1.0', '{"consumer_group_name": "qa-one", "consumer_id": "1000000000301", "event_id": "1"}'::JSONB, NULL)$$),
    '42501 only the finalize entry point can append event finalized',
    'the append entry point refuses event finalized, because it runs no assignment pass');
SELECT
  ok (NOT has_function_privilege('limiter_consumer_group', 'log_insert_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)', 'EXECUTE'),
    'the limiter role grants nothing alone');
SELECT
  finish ();
ROLLBACK;
