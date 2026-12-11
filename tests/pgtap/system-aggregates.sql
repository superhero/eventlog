BEGIN;
SELECT
  plan (15);
-- The system appends the events of its own aggregates, so only it changes their contracts, and
-- no one publishes them (RFC 0032). Each call runs as a writer or a publisher (RFC 0036, SC5).
CREATE ROLE qa_system_writer NOLOGIN IN ROLE writer_log;
CREATE ROLE qa_system_publisher NOLOGIN IN ROLE publisher_log;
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
-- No event uses this contract, so without the check its removal would pass (RFC 0036, SC4).
SELECT
  is_empty ($$SELECT FROM log WHERE aggregate = 'system connection' AND event = 'connection closed'$$, 'no event uses the contract of connection closed');
SELECT
  IS (pg_temp.qa_as ('qa_system_writer', $$CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"system consumer coordination","event":"event released","schema":{}}'::JSONB, NULL)$$),
    '42501',
    'a writer cannot register a contract of a system aggregate');
SELECT
  IS (pg_temp.qa_as ('qa_system_writer', $$CALL log_insert_with_retry ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":" system Connection ","event":"connection closed","version":"1.0"}'::JSONB, NULL)$$),
    '42501',
    'a writer cannot remove a contract of a system aggregate, also with another spelling');
SELECT
  ok
  (
    EXISTS
    (
      SELECT
      FROM
        contract
      WHERE
        aggregate = 'system connection'
        AND event = 'connection closed'
        AND version = '1.0'
    ),
      'the system contract is unchanged'
  );
SELECT
  IS (pg_temp.qa_as ('qa_system_writer', $$CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-system-aggregates","event":"created","schema":{}}'::JSONB, NULL)$$), NULL, 'a writer registers a contract of its own aggregate');
SELECT
  IS (pg_temp.qa_as ('qa_system_publisher', $$CALL log_insert_and_queue_with_retry ('system connection', '00000000-0000-0000-0000-000000000001', 'connection closed', '1.0', '{"connection_id":"00000000-0000-0000-0000-000000000001"}'::JSONB, NULL)$$),
    '42501',
    'a publisher cannot publish connection closed');
SELECT
  IS (pg_temp.qa_as ('qa_system_publisher', $$CALL log_insert_and_queue_with_retry ('system consumer coordination', 'g', 'event released', '1.0', '{"event_id":"00000000-0000-0000-0000-000000000001","consumer_group_name":"g","consumer_id":"00000000-0000-0000-0000-000000000001"}'::JSONB, NULL)$$),
    '42501',
    'a publisher cannot publish a consumer coordination event');
-- RFC 0036, DL2: a publisher could dead-letter live work.
SELECT
  IS (pg_temp.qa_as ('qa_system_publisher', $$CALL log_insert_and_queue_with_retry ('system consumer coordination', 'g', 'event dead-lettered', '1.0', '{"event_id":"00000000-0000-0000-0000-000000000001","consumer_group_name":"g","consumer_id":"00000000-0000-0000-0000-000000000001"}'::JSONB, NULL)$$),
    '42501',
    'a publisher cannot dead-letter work');
SELECT
  IS (pg_temp.qa_as ('qa_system_publisher', $$CALL log_insert_and_queue_with_retry ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa-system-aggregates","event":"created","version":"1.0"}'::JSONB, NULL)$$),
    '42501',
    'a publisher cannot publish a contract event');
SELECT
  IS (pg_temp.qa_as ('qa_system_publisher', $$CALL log_insert_and_queue_with_retry ('qa-system-aggregates', '1', 'created', '1.0', '{}'::JSONB, NULL)$$), NULL, 'a publisher publishes an event of its own aggregate');
-- RFC 0036, SC review: the generic rule also covers structure events, and a publisher
-- cannot change a system contract through the append entry point.
SELECT
  IS (pg_temp.qa_as ('qa_system_publisher', $$CALL log_insert_and_queue_with_retry ('system derived behavior', 'qa_system_published', 'function created', '1.0', '{"name":"qa_system_published","definition":"CREATE FUNCTION qa_system_published () RETURNS INTEGER LANGUAGE sql AS $f$ SELECT 1 $f$;"}'::JSONB, NULL)$$),
    '42501',
    'a publisher cannot publish a structure event');
SELECT
  IS (pg_temp.qa_as ('qa_system_publisher', $$CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"system connection","event":"qa-system","schema":{}}'::JSONB, NULL)$$),
    '42501',
    'a publisher cannot register a contract of a system aggregate');
-- An aggregate is a system aggregate when its first word is "system" (RFC 0044).
SELECT
  IS (pg_temp.qa_as ('qa_system_writer', $$CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"System Foo","event":"created","schema":{}}'::JSONB, NULL)$$),
    '42501',
    'a writer cannot register a contract of aggregate system foo');
SELECT
  IS (pg_temp.qa_as ('qa_system_writer', $$CALL log_insert_with_retry ('system foo', '1', 'created', '1.0', '{}'::JSONB, NULL)$$),
    '42501',
    'a writer cannot append to aggregate system foo');
-- A subscription to a system aggregate is accepted, but system aggregates get no routes.
CALL log_insert_with_retry ('system consumer coordination', 'qa-system-all', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-system-all","aggregate":"system.*","event":"*","version":"*"}'::JSONB, NULL);
SELECT
  is_empty ($$SELECT FROM consumer_group_routes WHERE consumer_group_name = 'qa-system-all'$$, 'a subscription with pattern system.* gets no route to a system aggregate');
SELECT
  finish ();
ROLLBACK;
