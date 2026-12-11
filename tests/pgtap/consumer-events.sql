BEGIN;
SELECT
  plan (23);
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
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000c3'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
SELECT
  lives_ok ($$CALL log_insert('system consumer coordination', 'qa consumers', 'consumer registered', '1.0', '{"consumer_group_name":" QA  Consumers ","consumer_id":"00000000-0000-0000-0000-0000000000c1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000c1')$$, 'a consumer registered event registers a consumer');
SELECT
  results_eq ($$SELECT consumer_group_name, consumer_id::TEXT, consumer_offline IS NULL, pg_session_user::TEXT FROM consumers WHERE consumer_id = '00000000-0000-0000-0000-0000000000c1'$$, $$VALUES ('qa consumers', '00000000-0000-0000-0000-0000000000c1', TRUE, SESSION_USER::TEXT)$$, 'the consumer is online, with a normalized group and the login that registered it');
SELECT
  results_eq ($$SELECT c.consumer_online = pg_catalog.uuid_extract_timestamp(e.event_id) FROM consumers c JOIN log e ON e.event = 'consumer registered' AND e.event_body ->> 'consumer_id' = c.consumer_id::TEXT WHERE c.consumer_id = '00000000-0000-0000-0000-0000000000c1'$$, ARRAY[TRUE], 'the online time comes from the event ID');
SELECT
  throws_like ($$CALL log_insert('system consumer coordination', 'qa consumers', 'consumer registered', '1.0', '{"consumer_group_name":"qa consumers"}'::JSONB)$$, '%invalid contract%', 'a consumer must supply its own ID');
SELECT
  throws_like ($$CALL log_insert('system consumer coordination', 'qa consumers', 'consumer registered', '1.0', '{"consumer_group_name":"qa consumers","consumer_id":"not-a-uuid"}'::JSONB)$$, '%invalid contract%', 'the consumer ID must be a UUID');
SELECT
  lives_ok ($$CALL log_insert('system consumer coordination', 'qa consumers', 'consumer unregistered', '1.0', '{"consumer_group_name":"QA Consumers","consumer_id":"00000000-0000-0000-0000-0000000000c1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000c1')$$, 'a consumer unregistered event unregisters the consumer');
SELECT
  results_eq ($$SELECT c.consumer_offline = pg_catalog.uuid_extract_timestamp(e.event_id) FROM consumers c JOIN log e ON e.event = 'consumer unregistered' AND e.event_body ->> 'consumer_id' = c.consumer_id::TEXT WHERE c.consumer_id = '00000000-0000-0000-0000-0000000000c1'$$, ARRAY[TRUE], 'the offline time comes from the event ID and the row is kept');
SELECT
  lives_ok ($$CALL log_insert('system consumer coordination', 'qa consumers', 'consumer unregistered', '1.0', '{"consumer_group_name":"qa consumers","consumer_id":"00000000-0000-0000-0000-0000000000c2"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000c2')$$, 'unregistering an absent consumer is a no-op');
SELECT
  lives_ok ($$CALL log_insert('system consumer coordination', 'qa consumers', 'consumer registered', '1.0', '{"consumer_group_name":"qa consumers","consumer_id":"00000000-0000-0000-0000-0000000000c1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000c1')$$, 'a restarted consumer registers again with its UUID');
SELECT
  results_eq ($$SELECT COUNT(*), bool_and(consumer_offline IS NULL) FROM consumers WHERE consumer_id = '00000000-0000-0000-0000-0000000000c1'$$, $$VALUES (1::BIGINT, TRUE)$$, 'the registration brings the same row back online');
-- c5 has this connection's process ID but another start time: a closed connection whose
-- process ID the server gave again. A server process stands in for c8, another open
-- connection, because a test has only one.
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)
  VALUES ('00000000-0000-0000-0000-0000000000c5', pg_catalog.pg_backend_pid(), '2000-01-01T00:00:00Z', SESSION_USER);
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)
SELECT
  '00000000-0000-0000-0000-0000000000c8',
  a.pid,
  a.backend_start,
  SESSION_USER
FROM
  pg_catalog.pg_stat_activity AS a
WHERE
  a.backend_type = 'checkpointer';
SELECT
  throws_like ($$CALL log_insert('system consumer coordination', 'qa consumers', 'consumer registered', '1.0', '{"consumer_group_name":"qa consumers","consumer_id":"00000000-0000-0000-0000-0000000000c3"}'::JSONB)$$, '%is not the connection that registers it%', 'a connection can register only itself');
CALL log_insert ('system consumer coordination', 'qa consumers', 'consumer registered', '1.0', '{"consumer_group_name":"qa consumers","consumer_id":"00000000-0000-0000-0000-0000000000c3"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000c3');
CALL log_insert ('system consumer coordination', 'qa consumers', 'consumer registered', '1.0', '{"consumer_group_name":"qa consumers","consumer_id":"00000000-0000-0000-0000-0000000000c5"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000c5');
CALL log_insert ('system consumer coordination', 'qa consumers', 'consumer registered', '1.0', '{"consumer_group_name":"qa consumers","consumer_id":"00000000-0000-0000-0000-0000000000c8"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000c8');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa consumers', 'consumer unregistered', '1.0', '{"consumer_group_name":"qa consumers","consumer_id":"00000000-0000-0000-0000-0000000000c5"}'::JSONB, NULL)$$, '42501', NULL, 'another connection cannot append consumer unregistered for a consumer');
SELECT
  results_eq ($$SELECT consumer_offline IS NULL FROM consumers WHERE consumer_id = '00000000-0000-0000-0000-0000000000c5'$$, ARRAY[TRUE], 'the other consumer stays online');
CALL consumers_register_with_retry (' QA  Consumers ', NULL);
SELECT
  results_eq ($$SELECT c.consumer_id, e.connection_id FROM consumers c JOIN log e ON e.event = 'consumer registered' AND e.event_body ->> 'consumer_id' = c.consumer_id::TEXT WHERE c.consumer_group_name = 'qa consumers' AND c.consumer_id = connections_current()$$, $$SELECT connections_current(), connections_current()$$, 'the consumer ID is the ID of the connection that registered it');
SELECT
  ok (consumers_is_online ('qa consumers', connections_current ()),
    'a consumer is online while its connection is open');
SELECT
  ok (consumers_is_online ('qa consumers', '00000000-0000-0000-0000-0000000000c8'), 'a consumer on another open connection is online');
SELECT
  ok (NOT consumers_is_online ('qa consumers', '00000000-0000-0000-0000-0000000000c5'), 'a new connection with the same process ID does not count as the old one');
-- c3 closes: its process ID is no longer running.
UPDATE
  connections
SET
  pg_backend_pid = 0
WHERE
  connection_id = '00000000-0000-0000-0000-0000000000c3';
SELECT
  ok (NOT consumers_is_online ('qa consumers', '00000000-0000-0000-0000-0000000000c3'), 'a consumer whose connection closed is not online');
SELECT
  ok (NOT consumers_is_online ('qa consumers', '00000000-0000-0000-0000-0000000000c7'), 'an unknown consumer is not online');
CALL consumers_unregister_with_retry ('qa consumers', NULL);
SELECT
  ok (NOT consumers_is_online ('qa consumers', connections_current ()),
    'an unregistered consumer is not online, even while its connection is open');
SELECT
  ok (NOT has_function_privilege('writer_log', 'consumers_is_online(TEXT,UUID)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumers_is_online(TEXT,UUID)', 'EXECUTE'),
    'the online check is private');
SELECT
  ok
  (
    pg_catalog.pg_has_role
    (
      (
        SELECT
        proowner
        FROM pg_catalog.pg_proc
        WHERE
        oid = 'log_administrator.connection_starts(INTEGER)'::REGPROCEDURE
      ), 'pg_read_all_stats', 'USAGE'
    ), 'the online check sees the connections of other logins, through the function of the administrator'
  );
SELECT
  ok (to_regprocedure ('consumer_register(TEXT,UUID)') IS NULL
    AND to_regprocedure ('consumer_unregister(TEXT,UUID)') IS NULL
    AND NOT has_function_privilege('writer_log', 'on_consumer_registered()', 'EXECUTE'),
    'consumers have no entry point of their own and the projections are private');
SELECT
  finish ();
ROLLBACK;
