BEGIN;
SELECT
  plan (8);
-- A login with the writer and publisher roles. Its temporary tables and its search path are the
-- session state that must not change what the entry points store (ADR C02).
CREATE ROLE qa_session LOGIN;
GRANT writer_log TO qa_session;
GRANT publisher_log TO qa_session;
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
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-session","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-session-group', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-session-group","aggregate":"qa-session","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-session-group', 'consumer registered', '1.0', '{"consumer_group_name":"qa-session-group","consumer_id":"00000000-0000-0000-0000-0000000000c1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000c1');
CREATE SCHEMA caller_workspace;
CREATE TABLE caller_workspace.consumer_queues
(
  consumer_group_name TEXT,
  event_id UUID,
  aggregate TEXT,
  consumer_id UUID
);
GRANT USAGE ON SCHEMA caller_workspace TO qa_session;
GRANT ALL ON caller_workspace.consumer_queues TO qa_session;
SET LOCAL ROLE qa_session;
CREATE TEMPORARY TABLE consumer_queues
(
  consumer_group_name TEXT,
  event_id UUID,
  aggregate TEXT,
  consumer_id UUID
) ON COMMIT DROP;
CREATE TEMPORARY TABLE consumers
(
  consumer_group_name TEXT,
  consumer_id UUID,
  consumer_online TIMESTAMPTZ,
  consumer_offline TIMESTAMPTZ,
  consumer_draining BOOLEAN,
  pg_session_user NAME
) ON COMMIT DROP;
INSERT INTO consumers
  VALUES ('qa-session-group', '00000000-0000-0000-0000-0000000000c2', pg_catalog.now(), NULL, FALSE, SESSION_USER);
CREATE TEMPORARY TABLE contract
(
  aggregate TEXT,
  event TEXT,
  version TEXT,
  schema JSONB,
  format TEXT
) ON COMMIT DROP;
SELECT
  lives_ok ($$
    DO $do$
    DECLARE
      appended UUID;
    BEGIN
      CALL log_insert_and_queue_with_retry('qa-session', '1', 'created', '1.0', '{}'::JSONB, appended);
      PERFORM pg_catalog.set_config('qa.temporary', appended::TEXT, TRUE);
      CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-session","event":"registered","schema":{"type":"integer"}}'::JSONB, appended);
      CALL log_insert_with_retry('qa-session', '1', 'registered', '1.0', '1'::JSONB, appended);
      PERFORM pg_catalog.set_config('qa.registered', appended::TEXT, TRUE);
    END;
    $do$ $$, 'the writer publishes, registers and appends with temporary consumer_queues, consumers and contract tables');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM pg_temp.consumer_queues) + (SELECT pg_catalog.count(*) FROM pg_temp.contract)$$, ARRAY[0::BIGINT], 'the temporary consumer_queues and contract tables are empty');
SET LOCAL search_path = caller_workspace, public;
SELECT
  lives_ok ($$
    DO $do$
    DECLARE
      appended UUID;
    BEGIN
      CALL log_insert_and_queue_with_retry('qa-session', '2', 'created', '1.0', '{}'::JSONB, appended);
      PERFORM pg_catalog.set_config('qa.workspace', appended::TEXT, TRUE);
    END;
    $do$ $$, 'the writer publishes with caller_workspace first in its search path');
SELECT
  throws_ok ($$CREATE FUNCTION contract_validator_functions.qa_planted (event_body JSONB) RETURNS JSONB LANGUAGE sql AS 'SELECT NULL::JSONB'$$, '42501', NULL, 'a writer cannot create a function in the validator schema');
RESET ROLE;
RESET search_path;
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM caller_workspace.consumer_queues$$, ARRAY[0::BIGINT], 'caller_workspace.consumer_queues is empty');
SELECT
  results_eq ($$SELECT q.consumer_id FROM public.consumer_queues AS q WHERE q.event_id = pg_catalog.current_setting('qa.temporary')::UUID$$, ARRAY['00000000-0000-0000-0000-0000000000c1'::UUID], 'the permanent queue reference is assigned to the permanent consumer');
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM public.consumer_queues AS q WHERE q.event_id = pg_catalog.current_setting('qa.workspace')::UUID$$, ARRAY[1::BIGINT], 'the queue reference of the second publication is in the permanent consumer_queues');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM public.contract WHERE aggregate = 'qa-session' AND event = 'registered'), (SELECT pg_catalog.count(*) FROM public.log WHERE event_id = pg_catalog.current_setting('qa.registered')::UUID)$$, $$VALUES (1::BIGINT, 1::BIGINT)$$, 'the contract and the event are in the permanent tables');
SELECT
  finish ();
ROLLBACK;
