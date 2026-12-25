BEGIN;
SELECT
  plan (7);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-log-procedures'::TEXT, 'event', 'created'::TEXT, 'schema', '{"type":"object","required":["order_id"]}'::JSONB));
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  VALUES ('qa-log-procedures', 'qa-log-procedures', 'created', '1.0');
SELECT
  lives_ok ($$CALL log_insert(aggregate => 'qa-log-procedures', root => '1', event => 'created', version => '1.0', event_body => '{"order_id":1}'::JSONB)$$, 'CALL the privileged log insert with an omitted output default');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa-log-procedures', '1', 'created', '1.0', '{"order_id":2}'::JSONB, NULL)$$, 'CALL the log wrapper inside a successful transaction');
SELECT
  results_eq ($$SELECT COUNT(*) FROM log WHERE aggregate = 'qa-log-procedures'$$, ARRAY[2]::BIGINT[], 'both procedures append validated events');
SELECT
  results_eq ($$SELECT COUNT(*) FROM consumer_queues WHERE consumer_group_name = 'qa-log-procedures'$$, ARRAY[0]::BIGINT[], 'plain insertion does not publish queue entries');
DO $$
DECLARE
  inserted_id NUMERIC;
BEGIN
  BEGIN
    CALL log_insert ('qa-log-procedures', '1', 'created', '1.0', '{"order_id":3}'::JSONB, inserted_id);
    CALL log_insert_with_retry ('qa-log-procedures', '1', 'created', '1.0', '{"order_id":4}'::JSONB, inserted_id);
    RAISE SQLSTATE 'ZX001';
  EXCEPTION
    WHEN SQLSTATE 'ZX001' THEN
      NULL;
  END;
END;
$$;
SELECT
  results_eq ($$SELECT COUNT(*) FROM log WHERE aggregate = 'qa-log-procedures'$$, ARRAY[2]::BIGINT[], 'inner and successful wrapper calls participate in caller rollback');
SELECT
  throws_like ($$CALL log_insert('qa-log-procedures', '1', 'created', '1.0', '{}'::JSONB)$$, '%invalid contract%', 'inner procedure rejects invalid payloads without committing');
SELECT
  ok (NOT has_function_privilege('publisher_log', 'log_insert(TEXT,TEXT,TEXT,TEXT,JSONB,NUMERIC,NUMERIC)', 'EXECUTE'),
    'publishers cannot call the private log insertion procedure');
SELECT
  finish ();
ROLLBACK;
