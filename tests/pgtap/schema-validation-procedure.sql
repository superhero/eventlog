BEGIN;
SELECT
  plan (12);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-validation-procedure'::TEXT, 'event', 'nullable'::TEXT, 'schema', '{"type":"null"}'::JSONB));
SELECT
  lives_ok ($$CALL contract_validate('qa-validation-procedure', 'nullable', '1.0', 'null'::JSONB)$$, 'CALL validates a JSON null event_body');
SELECT
  results_eq ($$SELECT COUNT(*) FROM log WHERE aggregate = 'qa-validation-procedure'$$, ARRAY[0]::BIGINT[], 'standalone validation does not insert an event');
SELECT
  throws_like ($$CALL contract_validate('qa-validation-procedure', 'nullable', '1.0', '{}'::JSONB)$$, '%invalid contract%', 'standalone validation rejects an invalid event_body');
SELECT
  throws_like ($$CALL contract_validate('qa-validation-procedure', 'missing', '1.0', 'null'::JSONB)$$, '%no contract%', 'standalone validation rejects a missing contract');
SELECT
  lives_ok ($$CALL log_insert('qa-validation-procedure', '1', 'nullable', '1.0', 'null'::JSONB)$$, 'the trigger adapter preserves an accepted JSON null');
SELECT
  results_eq ($$SELECT event_body::TEXT FROM log WHERE aggregate = 'qa-validation-procedure' AND event = 'nullable'$$, ARRAY['null']::TEXT[], 'the original row stores JSON null rather than SQL NULL');
SELECT
  throws_ok ($$CALL log_insert('qa-validation-procedure', '1', 'nullable', '1.0', NULL)$$, '23502', NULL, 'SQL NULL payloads still fail the table constraint');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-validation-procedure'::TEXT, 'event', 'avro nullable'::TEXT, 'schema', '"null"'::JSONB, 'format', 'avro'));
SELECT
  lives_ok ($$CALL contract_validate('qa-validation-procedure', 'avro nullable', '1.0', 'null'::JSONB)$$, 'standalone validation retains Avro support');
SELECT
  lives_ok ($$CALL log_insert('qa-validation-procedure', '1', 'avro nullable', '1.0', 'null'::JSONB)$$, 'automatic Avro validation preserves JSON null');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-validation-procedure'::TEXT, 'event', 'avro union'::TEXT, 'schema', '{"type":"record","name":"qa_union","fields":[{"name":"d","type":["null","bytes"]}]}'::JSONB, 'format', 'avro'));
SELECT
  lives_ok ($$CALL log_insert('qa-validation-procedure', '1', 'avro union', '1.0', '{"d":{"bytes":"abc"}}'::JSONB)$$, 'an Avro union accepts a value of an unnamed branch, such as bytes');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-validation-procedure'::TEXT, 'event', 'avro named union'::TEXT, 'schema', '{"type":"record","name":"qa_named_union","fields":[{"name":"d","type":["null",{"type":"fixed","name":"qa_md5","size":2}]}]}'::JSONB, 'format', 'avro'));
SELECT
  lives_ok ($$CALL log_insert('qa-validation-procedure', '1', 'avro named union', '1.0', '{"d":{"qa_md5":"ab"}}'::JSONB)$$, 'an Avro union accepts a value of a named branch, keyed by its name');
SELECT
  ok (NOT has_function_privilege('writer_log', 'contract_validate(TEXT,TEXT,TEXT,JSONB,BOOLEAN)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'contract_validate_trigger()', 'EXECUTE'),
    'validation procedure and trigger adapter retain private execution permissions');
SELECT
  finish ();
ROLLBACK;
