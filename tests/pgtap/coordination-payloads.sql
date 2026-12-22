BEGIN;
SELECT
  plan (29);
-- The contracts of the coordination events
SELECT
  results_eq ($$SELECT c.event FROM contract AS c WHERE c.aggregate = 'system consumer coordination' AND c.event IN ('consumer group subscription registered', 'consumer group subscription removed') AND c.schema -> 'required' @> '["consumer_group_name", "aggregate", "event", "version"]' AND c.schema -> 'additionalProperties' = 'false' AND (SELECT pg_catalog.bool_and(c.schema #> ARRAY['properties', p] = '{"type":"string","minLength":1}') FROM pg_catalog.unnest(ARRAY['consumer_group_name', 'aggregate', 'event', 'version']) AS p) ORDER BY c.event$$, ARRAY['consumer group subscription registered', 'consumer group subscription removed'], 'each subscription contract requires the four properties as nonempty strings, and rejects other properties');
SELECT
  results_eq ($$SELECT c.event FROM contract AS c WHERE c.aggregate = 'system consumer coordination' AND c.event IN ('consumer registered', 'consumer unregistered') AND c.schema -> 'required' @> '["consumer_group_name", "consumer_id"]' AND c.schema -> 'additionalProperties' = 'false' AND c.schema #> '{properties,consumer_group_name}' = '{"type":"string","minLength":1}' AND c.schema #>> '{properties,consumer_id,pattern}' = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' ORDER BY c.event$$, ARRAY['consumer registered', 'consumer unregistered'], 'each consumer contract requires a nonempty group name and a UUID consumer_id, and rejects other properties');
-- An invalid registration of a consumer
SELECT
  throws_like ($$CALL consumers_register_with_retry('', NULL)$$, '%invalid contract%', 'an empty group name breaks the contract');
SELECT
  throws_ok ($$CALL consumers_register_with_retry(E' \t ', NULL)$$, '23514', 'new row for relation "log" violates check constraint "log_root_not_empty"', 'a group name of white space gives an empty root');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM consumers) + (SELECT pg_catalog.count(*) FROM log WHERE aggregate = 'system consumer coordination')$$, ARRAY[0::BIGINT], 'no consumer is registered and no coordination event is stored');
-- A registration while online
DO $$
DECLARE
  registered UUID;
BEGIN
  CALL consumers_register_with_retry ('qa again', registered);
  PERFORM
    pg_catalog.set_config('qa.first', registered::TEXT, TRUE);
  CALL consumers_register_with_retry ('qa again', registered);
  PERFORM
    pg_catalog.set_config('qa.second', registered::TEXT, TRUE);
END;
$$;
SELECT
  results_eq ($$SELECT consumer_online = (SELECT l.recorded_at FROM log l WHERE l.event_id = pg_catalog.current_setting('qa.second')::UUID) AND pg_catalog.current_setting('qa.second')::UUID > pg_catalog.current_setting('qa.first')::UUID AND consumer_offline IS NULL FROM consumers WHERE consumer_group_name = 'qa again'$$, ARRAY[TRUE], 'a registration while online moves consumer_online to the time of the new event');
-- The online check by the owner, which is not a superuser
CALL consumers_register_with_retry (' QA Online ', NULL);
SET LOCAL ROLE owner_log;
SELECT
  results_eq ($$SELECT consumers_is_online('qa online', connections_current())$$, ARRAY[TRUE], 'owner_log, not a superuser, finds the consumer of an open connection online');
RESET ROLE;
SELECT
  ok
  (
    NOT
    (
      SELECT
        rolsuper
      FROM
        pg_catalog.pg_roles
      WHERE
        rolname = 'owner_log'
    ), 'owner_log is not a superuser'
  );
-- A repeated unregistration
DO $$
DECLARE
  appended UUID;
BEGIN
  CALL consumers_register_with_retry ('qa twice', appended);
  CALL consumers_unregister_with_retry ('qa twice', appended);
  PERFORM
    pg_catalog.set_config('qa.offline', appended::TEXT, TRUE);
END;
$$;
CREATE TEMPORARY TABLE qa_before ON COMMIT DROP AS
SELECT
  consumer_online, consumer_offline
FROM
  consumers
WHERE
  consumer_group_name = 'qa twice';
SELECT
  lives_ok ($$CALL consumers_unregister_with_retry('qa twice', NULL); CALL consumers_unregister_with_retry('qa twice', NULL)$$, 'a consumer that is offline unregisters twice');
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM log WHERE aggregate = 'system consumer coordination' AND event = 'consumer unregistered' AND event_body ->> 'consumer_group_name' = 'qa twice'$$, ARRAY[3::BIGINT], 'each unregistration stores its event');
SELECT
  results_eq ($$SELECT consumer_online, consumer_offline FROM consumers WHERE consumer_group_name = 'qa twice'$$, $$SELECT consumer_online, consumer_offline FROM qa_before$$, 'the same consumer row remains with both timestamps unchanged');
SELECT
  results_eq ($$SELECT consumer_offline = (SELECT l.recorded_at FROM log l WHERE l.event_id = pg_catalog.current_setting('qa.offline')::UUID) FROM qa_before$$, ARRAY[TRUE], 'the consumer went offline at the first unregistration');
-- Incomplete subscription payloads
CALL log_insert_with_retry ('system consumer coordination', 'qa-billing', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-billing","aggregate":"order","event":"created","version":"1.0"}'::JSONB, NULL);
SELECT
  throws_like ($$CALL log_insert_with_retry('system consumer coordination', 'qa-billing', 'consumer group subscription registered', '1.0', '{"aggregate":"order","event":"created","version":"1.0"}'::JSONB, NULL)$$, '%invalid contract system consumer coordination/consumer group subscription registered/1.0%', 'a registration without a group name breaks the contract');
SELECT
  throws_like ($$CALL log_insert_with_retry('system consumer coordination', 'qa-billing', 'consumer group subscription removed', '1.0', '{"aggregate":"order","event":"created","version":"1.0"}'::JSONB, NULL)$$, '%invalid contract system consumer coordination/consumer group subscription removed/1.0%', 'a removal without a group name breaks the contract');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM log WHERE aggregate = 'system consumer coordination' AND root = 'qa-billing'), (SELECT pg_catalog.count(*) FROM consumer_groups WHERE consumer_group_name = 'qa-billing' AND aggregate_pattern = 'order' AND event_pattern = 'created' AND version_pattern = '1.0')$$, $$VALUES (1::BIGINT, 1::BIGINT)$$, 'the rejected payloads store no event, and the subscription remains');
-- Values that are empty after trimming
SELECT
  throws_ok ($$CALL log_insert_with_retry('system consumer coordination', '', 'consumer group subscription registered', '1.0', E'{"consumer_group_name":" \\t\\r\\n ","aggregate":"order","event":"created","version":"1.0"}'::JSONB, NULL)$$, '23514', 'new row for relation "log" violates check constraint "log_root_not_empty"', 'a group name of white space gives an empty root');
SELECT
  throws_ok ($$CALL log_insert_with_retry('system consumer coordination', 'qa-empty', 'consumer group subscription registered', '1.0', E'{"consumer_group_name":" \\t\\r\\n ","aggregate":"order","event":"created","version":"1.0"}'::JSONB, NULL)$$, '22023', 'the root of consumer group subscription registered is , not qa-empty', 'the group name, not the given root, is the root of the event');
SELECT
  throws_ok ($$CALL log_insert_with_retry('system consumer coordination', 'qa-empty', 'consumer group subscription registered', '1.0', E'{"consumer_group_name":"qa-empty","aggregate":" \\t\\r\\n ","event":"created","version":"1.0"}'::JSONB, NULL)$$, '23514', 'new row for relation "consumer_groups" violates check constraint "consumer_groups_aggregate_pattern_not_empty"', 'an aggregate pattern of white space breaks its constraint');
SELECT
  throws_ok ($$CALL log_insert_with_retry('system consumer coordination', 'qa-empty', 'consumer group subscription registered', '1.0', E'{"consumer_group_name":"qa-empty","aggregate":"order","event":" \\t\\r\\n ","version":"1.0"}'::JSONB, NULL)$$, '23514', 'new row for relation "consumer_groups" violates check constraint "consumer_groups_event_pattern_not_empty"', 'an event pattern of white space breaks its constraint');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM log WHERE root = 'qa-empty') + (SELECT pg_catalog.count(*) FROM consumer_groups WHERE consumer_group_name = 'qa-empty')$$, ARRAY[0::BIGINT], 'no event or subscription row is inserted');
-- Invalid payload versions
SELECT
  throws_like ($$CALL log_insert_with_retry('system consumer coordination', 'qa-version', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-version","aggregate":"order","event":"created","version":null}'::JSONB, NULL)$$, '%invalid contract%', 'a version of JSON null breaks the contract');
SELECT
  throws_ok ($$CALL log_insert_with_retry('system consumer coordination', 'qa-version', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-version","aggregate":"order","event":"created","version":"1"}'::JSONB, NULL)$$, '23514', 'new row for relation "consumer_groups" violates check constraint "consumer_groups_version_pattern_major_minor"', 'a version of one label breaks its constraint');
SELECT
  throws_like ($$CALL log_insert_with_retry('system consumer coordination', 'qa-version', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-version","aggregate":"order","event":"created","version":0}'::JSONB, NULL)$$, '%invalid contract%', 'a version of 0 breaks the contract');
SELECT
  throws_like ($$CALL log_insert_with_retry('system consumer coordination', 'qa-version', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-version","aggregate":"order","event":"created","version":-1}'::JSONB, NULL)$$, '%invalid contract%', 'a version of -1 breaks the contract');
SELECT
  throws_like ($$CALL log_insert_with_retry('system consumer coordination', 'qa-version', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-version","aggregate":"order","event":"created","version":1.5}'::JSONB, NULL)$$, '%invalid contract%', 'a version of 1.5 breaks the contract');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM log WHERE root = 'qa-version') + (SELECT pg_catalog.count(*) FROM consumer_groups WHERE consumer_group_name = 'qa-version')$$, ARRAY[0::BIGINT], 'no invalid version changes the subscriptions');
-- Other event keys with the same payload
CREATE TEMPORARY TABLE qa_keys
(
  aggregate TEXT,
  event TEXT
) ON COMMIT DROP;
INSERT INTO qa_keys
  VALUES ('qa coordination', 'consumer group subscription registered'),
  ('qa coordination', 'consumer group subscription removed'),
  ('system consumer coordination', 'qa coordination event');
SELECT
  lives_ok ($$
    DO $do$
    DECLARE
      k RECORD;
      appended UUID;
      registration JSONB;
    BEGIN
      FOR k IN SELECT * FROM qa_keys LOOP
        SELECT pg_catalog.jsonb_build_object('aggregate', k.aggregate, 'event', k.event, 'schema', c.schema) INTO registration FROM contract AS c WHERE c.aggregate = 'system consumer coordination' AND c.event = 'consumer group subscription registered';
        CALL log_insert('system contract', NULL, 'contract registered', '1.0', registration, appended);
        CALL log_insert_with_retry(k.aggregate, 'qa-billing', k.event, '1.0', '{"consumer_group_name":"qa-billing","aggregate":"order","event":"created","version":"1.0"}'::JSONB, appended);
      END LOOP;
    END;
    $do$ $$, 'the coordination payload is appended under three other keys');
SELECT
  results_eq ($$SELECT l.event_body FROM log AS l INNER JOIN qa_keys AS k ON k.aggregate = l.aggregate AND k.event = l.event$$, $$SELECT '{"consumer_group_name":"qa-billing","aggregate":"order","event":"created","version":"1.0"}'::JSONB FROM qa_keys$$, 'each event is stored unchanged');
SELECT
  results_eq ($$SELECT aggregate_pattern || ' ' || event_pattern || ' ' || version_pattern FROM consumer_groups WHERE consumer_group_name = 'qa-billing'$$, ARRAY['order created 1.0'], 'the subscription remains unchanged, and no subscription is added');
SELECT
  finish ();
ROLLBACK;
