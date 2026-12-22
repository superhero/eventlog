BEGIN;
SELECT
  plan (40);
SELECT
  has_table ('public', 'contract', 'versioned contracts exist');
SELECT
  has_table ('public', 'log', 'event log exists');
SELECT
  has_table ('public', 'consumer_queues', 'delivery queue exists');
SELECT
  has_trigger ('public', 'log', 'contract_validate', 'validation runs before writes');
SELECT
  lives_ok ($$ CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":" QA-Orders ","event":"Placed","schema":{"type":"object","properties":{"order_id":{"type":"integer"}},"required":["order_id"],"additionalProperties":false}}'::jsonb, NULL) $$, 'register JSON Schema');
SELECT
  IS
  (
    (
      SELECT
        version
      FROM
        contract
      WHERE
        aggregate = 'qa-orders'
        AND event = 'placed'
    ),
      '1.0',
      'contract keys normalize and versions start at 1.0'
  );
SELECT
  lives_ok ($$ CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-orders","event":"placed","change":"major","schema":{"type":"object"}}'::jsonb, NULL) $$, 'register second version');
SELECT
  IS
  (
    (
      SELECT
        MAX(version)
      FROM
        contract
      WHERE
        aggregate = 'qa-orders'
        AND event = 'placed'
    ),
      '2.0',
      'a major change raises the major number'
  );
SELECT
  throws_like ($$
    CALL log_insert ('qa-orders', '1', 'placed', '1.0', '{}'::jsonb) $$, '%invalid contract%', 'invalid event_body rejected');
SELECT
  throws_like ($$
    CALL log_insert ('qa-orders', '1', 'missing', '1.0', '{}'::jsonb) $$, '%no contract%', 'missing contract rejected');
INSERT INTO consumer_groups
  VALUES ('billing', 'qa-orders', 'placed', '1.0'),
  ('billing', 'qa-orders', 'placed|shipped', '1.0'),
  ('shipping', 'qa-orders', 'placed', '1.0');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        list_consumer_groups_of_event ('qa-orders', 'placed', '1.0')
    ),
      2::BIGINT,
      'overlapping patterns produce distinct groups'
  );
SELECT
  lives_ok ($$ CALL log_insert_and_queue_with_retry ('qa-orders', '1', 'placed', '1.0', '{"order_id":42}'::jsonb, NULL) $$, 'publish valid event');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        consumer_queues
    ),
      2::BIGINT,
      'publication queues one reference per group'
  );
SELECT
  ok
  (
    (
      SELECT
        bool_and(consumer_id IS NULL
          AND consumer_assigned_queued_event IS NULL
          AND consumer_confirmed_queued_event IS NULL
          AND consumer_finalized_queued_event IS NULL)
      FROM
        consumer_queues
    ),
      'new queue entries are unassigned'
  );
SELECT
  ok (to_regprocedure ('contract_clear_cached_validator(TEXT)') IS NULL
    AND to_regprocedure ('contract_insert_with_retry(TEXT,TEXT,JSONB,INTEGER,TEXT,JSONB)') IS NULL,
    'contracts have no entry point of their own');
SELECT
  is_empty ($$SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'contract'::REGCLASS AND NOT tgisinternal AND (tgtype & 16) <> 0 AND tgname <> 'contract_append_only'$$, 'no trigger regenerates a validator on update');
SELECT
  lives_ok ($$ CALL log_insert_with_retry (aggregate => 'qa-orders', root => '1', event => 'placed', version => '1.0', event_body => '{"order_id":43}'::jsonb, event_id => NULL) $$, 'append valid event');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        consumer_queues
    ),
      2::BIGINT,
      'append does not enqueue'
  );
SELECT
  lives_ok ($$ CALL consumers_register_with_retry (' Billing ', NULL) $$, 'register consumer through the entry point');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        consumers
      WHERE
        consumer_group_name = 'billing'
        AND consumer_id = connections_current ()
        AND consumer_offline IS NULL
    ),
      1::BIGINT,
      'consumer starts online with normalized group'
  );
SELECT
  lives_ok ($$ CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-avro","event":"counted","format":"avro","schema":"int"}'::jsonb, NULL) $$, 'register Avro');
SELECT
  lives_ok ($$ CALL log_insert_with_retry ('qa-avro', '1', 'counted', '1.0', '42'::jsonb, NULL) $$, 'valid Avro event_body accepted');
SELECT
  throws_like ($$
    CALL log_insert ('qa-avro', '1', 'counted', '1.0', '"wrong"'::jsonb) $$, '%invalid contract%', 'invalid Avro event_body rejected');
SELECT
  ok (NOT has_table_privilege('writer_log', 'log', 'INSERT'),
    'writer cannot bypass procedures');
-- Queue insertion failure must roll back the event as well.
CREATE FUNCTION qa_reject_queue ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  RAISE EXCEPTION 'qa queue failure';
END;
$$;
CREATE TRIGGER qa_reject_queue
  BEFORE INSERT ON consumer_queues
  FOR EACH ROW
  EXECUTE FUNCTION qa_reject_queue ();
SELECT
  throws_like ($$CALL log_insert_and_queue('qa-orders', '1', 'placed', '1.0', '{"order_id":99}'::JSONB)$$, '%qa queue failure%', 'queue failure rejects publication');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        log
      WHERE
        aggregate = 'qa-orders'
    ), 2::BIGINT, 'failed publication leaves no event'
  );
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        consumer_queues
    ),
      2::BIGINT,
      'failed publication leaves no queue entries'
  );
DROP TRIGGER qa_reject_queue ON consumer_queues;
DROP FUNCTION qa_reject_queue ();
SELECT
  ok (has_function_privilege('publisher_log', 'log_insert_and_queue_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'log_insert_and_queue_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)', 'EXECUTE'),
    'only publishers can execute the publication procedure');
SELECT
  lives_ok ($$ CALL consumers_unregister_with_retry ('billing', NULL) $$, 'unregister consumer through an event');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        consumers
      WHERE
        consumer_group_name = 'billing'
        AND consumer_id = connections_current ()
        AND consumer_offline IS NOT NULL
    ),
      1::BIGINT,
      'offline registration retained'
  );
SELECT
  lives_ok ($$CALL log_insert_with_retry('system consumer coordination', 'audit', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"audit","aggregate":"qa-orders","event":"placed","version":"1.0"}'::JSONB, NULL)$$, 'coordination event registers subscription');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        consumer_groups
      WHERE
        consumer_group_name = 'audit'
    ), 1::BIGINT, 'registration trigger adds subscription'
  );
SELECT
  lives_ok ($$CALL log_insert_with_retry('system consumer coordination', 'audit', 'consumer group subscription removed', '1.0', '{"consumer_group_name":"audit","aggregate":"qa-orders","event":"placed","version":"1.0"}'::JSONB, NULL)$$, 'coordination event removes subscription');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        consumer_groups
      WHERE
        consumer_group_name = 'audit'
    ), 0::BIGINT, 'removal trigger deletes exact subscription'
  );
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        log
      WHERE
        aggregate = 'system consumer coordination'
        AND event LIKE 'consumer group subscription %'
    ),
      2::BIGINT,
      'coordination history retained'
  );
SELECT
  columns_are ('public', 'consumer_groups', ARRAY['consumer_group_name', 'aggregate_pattern', 'event_pattern', 'version_pattern', 'recovery_mode', 'recovery_limit', 'aggregate_lquery', 'event_lquery', 'version_lquery'], 'consumer_groups exposes the expected column names');
SELECT
  columns_are ('public', 'contract', ARRAY['aggregate', 'event', 'version', 'schema', 'format', 'idempotent'], 'contract exposes the expected column names');
SELECT
  columns_are ('public', 'log', ARRAY['event_id', 'aggregate', 'root', 'event', 'version', 'event_body', 'pg_session_user', 'connection_id', 'recorded_at'], 'log exposes the expected column names');
SELECT
  columns_are ('public', 'consumers', ARRAY['consumer_group_name', 'consumer_id', 'consumer_online', 'consumer_offline', 'consumer_draining', 'pg_session_user'], 'consumers exposes the expected timestamp column names');
SELECT
  columns_are ('public', 'consumer_queues', ARRAY['consumer_group_name', 'event_id', 'aggregate', 'consumer_id', 'consumer_assigned_queued_event', 'consumer_confirmed_queued_event', 'consumer_finalized_queued_event', 'consumer_dead_lettered_queued_event', 'consumer_handled_queued_event', 'consumer_due_queued_event', 'consumer_deadline_queued_event', 'consumer_expired_queued_event', 'consumer_recoveries'], 'consumer_queues exposes the expected timestamp column names');
SELECT
  finish ();
ROLLBACK;
