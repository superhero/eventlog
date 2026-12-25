BEGIN;
SELECT
  plan (11);
-- The allocated versions of a contract key come from the roots of its contract events in the
-- log (RFC 0044). A removed version stays allocated, and versions compare as integers.
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-alloc","event":"created","schema":{}}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa-alloc","event":"created","version":"1.0"}'::JSONB, NULL);
SELECT
  is_empty ($$SELECT FROM contract WHERE aggregate = 'qa-alloc'$$, 'the removal removes the contract');
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-alloc","event":"created","change":"minor","schema":{}}'::JSONB, NULL);
SELECT
  results_eq ($$SELECT version FROM contract WHERE aggregate = 'qa-alloc'$$, ARRAY['1.1'], 'a removed version is not given out again');
DO $$
DECLARE
  registered NUMERIC;
BEGIN
  FOR step IN 1 .. 9 LOOP
    CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-alloc","event":"created","change":"major","schema":{}}'::JSONB, registered);
  END LOOP;
END;
$$;
SELECT
  results_eq ($$SELECT pg_catalog.max(split_part(version, '.', 1)::INTEGER) FROM contract WHERE aggregate = 'qa-alloc'$$, ARRAY[10], 'the ninth major change after 1 gives 10');
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-alloc","event":"created","change":"major","schema":{}}'::JSONB, NULL);
SELECT
  ok
  (
    EXISTS
    (
      SELECT
      FROM
        contract
      WHERE
        aggregate = 'qa-alloc'
        AND version = '11.0'
    ),
      'major versions compare as integers, so 11.0 follows 10.0'
  );
SELECT
  results_eq ($$SELECT pg_catalog.count(*)::INTEGER FROM contract_allocated_versions ('qa-alloc', 'created')$$, ARRAY[13], 'each contract event of the key is read, the removal too');
-- The allocation query reads the partial index of contract roots.
CREATE FUNCTION pg_temp.qa_plan ()
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  line TEXT;
  plan TEXT := '';
BEGIN
  SET LOCAL enable_seqscan = OFF;
  FOR line IN EXECUTE 'EXPLAIN SELECT * FROM contract_allocated_versions (''qa-alloc'', ''created'')'
  LOOP
    plan := plan || line || E'\n';
  END LOOP;
  RESET enable_seqscan;
  RETURN plan;
END;
$$;
SELECT
  diag (pg_temp.qa_plan ());
SELECT
  matches (pg_temp.qa_plan (), 'log_contract_root', 'the allocation query uses the partial index log_contract_root');
-- A removal must find its contract, so each root of a contract event names a real contract,
-- and the roots of one key stay readable (RFC 0044).
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa-alloc","event":"created","version":"20.0"}'::JSONB, NULL)$$, '42704', 'contract qa-alloc/created/20.0 does not exist', 'a removal of a contract that does not exist is rejected');
SELECT
  throws_like ($$CALL log_insert_with_retry ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa-alloc.created","event":"x","version":"1.0"}'::JSONB, NULL)$$, '%invalid contract%', 'a removal with a dot in a name is rejected');
SELECT
  throws_like ($$CALL log_insert_with_retry ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa-alloc","event":"created","version":"9999999999.0"}'::JSONB, NULL)$$, '%invalid contract%', 'a removal with a version over nine digits is rejected');
SELECT
  is_empty ($$SELECT FROM log WHERE aggregate = 'system contract' AND event = 'contract removed' AND root IN ('qa-alloc.created.20.0', 'qa-alloc.created.x.1.0', 'qa-alloc.created.9999999999.0')$$, 'the rejected removals leave no root in the log');
SELECT
  results_eq ($$SELECT pg_catalog.max(major) FROM contract_allocated_versions ('qa-alloc', 'created')$$, ARRAY[11], 'the key still reads its versions');
SELECT
  finish ();
ROLLBACK;
