BEGIN;
SELECT
  plan (35);
-- The writer path: each registration and append goes through log_insert_with_retry.
-- A record contract, published to a subscribed group
SELECT
  lives_ok ($$CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro","event":"created","format":"avro","schema":{"type":"record","name":"OrderCreated","fields":[{"name":"id","type":"string"},{"name":"count","type":"int"}]}}'::JSONB, NULL)$$, 'register an Avro record');
SELECT
  results_eq ($$SELECT c.version::TEXT, c.format, l.event_body ->> 'version', l.event_body ->> 'format' FROM contract AS c INNER JOIN log AS l ON l.event = 'contract registered' AND l.event_body ->> 'aggregate' = c.aggregate AND l.event_body ->> 'event' = c.event WHERE c.aggregate = 'qa avro' AND c.event = 'created'$$, $$VALUES ('1.0', 'avro', '1.0', 'avro')$$, 'the record allocates version 1.0 with the format avro, in the contract row and in the stored event');
CALL log_insert_with_retry ('system consumer coordination', 'qa-avro-group', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-avro-group","aggregate":"qa avro","event":"created","version":"1.0"}'::JSONB, NULL);
CREATE TEMPORARY TABLE qa_published
(
  event_id NUMERIC
) ON COMMIT DROP;
DO $$
DECLARE
  published NUMERIC;
BEGIN
  CALL log_insert_and_queue_with_retry ('qa avro', 'order-1', 'created', '1.0', '{"id":"order-1","count":42}'::JSONB, published);
  INSERT INTO qa_published
    VALUES (published);
END;
$$;
SELECT
  results_eq ($$SELECT l.event_body FROM log AS l INNER JOIN qa_published AS p ON p.event_id = l.event_id$$, $$VALUES ('{"id":"order-1","count":42}'::JSONB)$$, 'the publication stores the payload unchanged');
SELECT
  results_eq ($$SELECT q.consumer_group_name FROM consumer_queues AS q INNER JOIN qa_published AS p ON p.event_id = q.event_id$$, ARRAY['qa-avro-group'], 'the publication queues the event for the subscribed group');
-- The declared types
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro', 'order-2', 'created', '1.0', '{"id":42,"count":1}'::JSONB, NULL)$$, '%invalid contract qa avro/created/1.0: event/id must match Avro%', 'the payload {"id":42,"count":1} fails at /id');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro', 'order-2', 'created', '1.0', '{"id":"order-1"}'::JSONB, NULL)$$, '%invalid contract qa avro/created/1.0: event/count must match Avro%', 'the payload {"id":"order-1"} fails at /count');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro', 'order-2', 'created', '1.0', '{"id":"order-1","count":1.5}'::JSONB, NULL)$$, '%invalid contract qa avro/created/1.0: event/count must match Avro%', 'the payload {"id":"order-1","count":1.5} fails at /count');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro', 'order-2', 'created', '1.0', '{"id":"order-1","count":2147483648}'::JSONB, NULL)$$, '%invalid contract qa avro/created/1.0: event/count must match Avro%', 'the payload {"id":"order-1","count":2147483648} fails at /count');
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.count(*)
      FROM
        log
      WHERE
        aggregate = 'qa avro'
        AND root = 'order-2'
    ),
      0::BIGINT,
      'no invalid payload is stored'
  );
-- The data representations
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro forms","event":"r1","format":"avro","schema":"null"}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro forms","event":"r2","format":"avro","schema":["null","string"]}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro forms","event":"r3","format":"avro","schema":{"type":"enum","name":"State","symbols":["ONLINE","OFFLINE"]}}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro forms","event":"r4","format":"avro","schema":{"type":"array","items":"int"}}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro forms","event":"r5","format":"avro","schema":{"type":"map","values":"long"}}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro forms","event":"r6","format":"avro","schema":"bytes"}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro forms","event":"r7","format":"avro","schema":{"type":"fixed","name":"Code","size":2}}'::JSONB, NULL);
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro forms', '1', 'r1', '1.0', 'null'::JSONB, NULL)$$, 'the schema "null" accepts null');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro forms', '1', 'r1', '1.0', '"null"'::JSONB, NULL)$$, '%invalid contract qa avro forms/r1/1.0%', 'the schema "null" rejects "null"');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro forms', '1', 'r2', '1.0', '{"string":"hello"}'::JSONB, NULL)$$, 'the schema ["null","string"] accepts {"string":"hello"}');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro forms', '1', 'r2', '1.0', '"hello"'::JSONB, NULL)$$, '%invalid contract qa avro forms/r2/1.0%', 'the schema ["null","string"] rejects "hello"');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro forms', '1', 'r3', '1.0', '"ONLINE"'::JSONB, NULL)$$, 'the schema {"type":"enum","name":"State","symbols":["ONLINE","OFFLINE"]} accepts "ONLINE"');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro forms', '1', 'r3', '1.0', '"BUSY"'::JSONB, NULL)$$, '%invalid contract qa avro forms/r3/1.0%', 'the schema {"type":"enum","name":"State","symbols":["ONLINE","OFFLINE"]} rejects "BUSY"');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro forms', '1', 'r4', '1.0', '[1,2]'::JSONB, NULL)$$, 'the schema {"type":"array","items":"int"} accepts [1,2]');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro forms', '1', 'r4', '1.0', '[1,"2"]'::JSONB, NULL)$$, '%invalid contract qa avro forms/r4/1.0%', 'the schema {"type":"array","items":"int"} rejects [1,"2"]');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro forms', '1', 'r5', '1.0', '{"count":42}'::JSONB, NULL)$$, 'the schema {"type":"map","values":"long"} accepts {"count":42}');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro forms', '1', 'r5', '1.0', '{"count":"42"}'::JSONB, NULL)$$, '%invalid contract qa avro forms/r5/1.0%', 'the schema {"type":"map","values":"long"} rejects {"count":"42"}');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro forms', '1', 'r6', '1.0', '"abc"'::JSONB, NULL)$$, 'the schema "bytes" accepts "abc"');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro forms', '1', 'r6', '1.0', '[97,98,99]'::JSONB, NULL)$$, '%invalid contract qa avro forms/r6/1.0%', 'the schema "bytes" rejects [97,98,99]');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro forms', '1', 'r7', '1.0', '"ab"'::JSONB, NULL)$$, 'the schema {"type":"fixed","name":"Code","size":2} accepts "ab"');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro forms', '1', 'r7', '1.0', '"abc"'::JSONB, NULL)$$, '%invalid contract qa avro forms/r7/1.0%', 'the schema {"type":"fixed","name":"Code","size":2} rejects "abc"');
-- A defaulted field
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro","event":"defaulted","format":"avro","schema":{"type":"record","name":"Defaulted","fields":[{"name":"id","type":"string"},{"name":"data","type":"bytes","default":""}]}}'::JSONB, NULL);
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro', 'order-3', 'defaulted', '1.0', '{"id":"order-1"}'::JSONB, NULL)$$, 'a missing defaulted field passes');
SELECT
  results_eq ($$SELECT event_body FROM log WHERE aggregate = 'qa avro' AND event = 'defaulted'$$, $$VALUES ('{"id":"order-1"}'::JSONB)$$, 'the stored payload has no default value');
-- An undeclared field
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro', 'order-4', 'created', '1.0', '{"id":"order-1","count":1,"extra":true}'::JSONB, NULL)$$, 'an Avro record accepts an undeclared field');
SELECT
  results_eq ($$SELECT event_body FROM log WHERE aggregate = 'qa avro' AND root = 'order-4'$$, $$VALUES ('{"id":"order-1","count":1,"extra":true}'::JSONB)$$, 'the undeclared field remains in the stored payload');
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro","event":"closed","schema":{"type":"object","properties":{"id":{"type":"string"}},"additionalProperties":false}}'::JSONB, NULL);
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro', 'order-4', 'closed', '1.0', '{"id":"order-1","extra":true}'::JSONB, NULL)$$, '%invalid contract qa avro/closed/1.0%', 'a JSON Schema contract still rejects an undeclared field');
-- Versions across formats
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro","event":"changed","schema":{"type":"integer"}}'::JSONB, NULL);
SELECT
  lives_ok ($$CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro","event":"changed","change":"major","format":"avro","schema":"string"}'::JSONB, NULL)$$, 'register an Avro contract for a key with a JSON Schema contract');
SELECT
  results_eq ($$SELECT version::TEXT, format FROM contract WHERE aggregate = 'qa avro' AND event = 'changed' ORDER BY version$$, $$VALUES ('1.0', 'json-schema'), ('2.0', 'avro')$$, 'the Avro contract allocates version 2.0, and each version keeps its format');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa avro', '1', 'changed', '1.0', '1'::JSONB, NULL); CALL log_insert_with_retry('qa avro', '1', 'changed', '2.0', '"one"'::JSONB, NULL)$$, 'version 1.0 accepts an integer and version 2.0 accepts a string');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa avro', '1', 'changed', '2.0', '1'::JSONB, NULL)$$, '%invalid contract qa avro/changed/2.0%', 'version 2.0 rejects an integer');
-- Rejected registrations
SELECT
  throws_like ($$CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro","event":"broken","format":"avro","schema":{"type":"not-a-type"}}'::JSONB, NULL)$$, '%invalid schema qa avro/broken/1.0 (format avro):%', 'an invalid Avro schema is rejected, and the error names its format');
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.count(*)
      FROM
        contract
      WHERE
        aggregate = 'qa avro'
        AND event = 'broken'
    ) = 0
      AND
      (
        SELECT
          pg_catalog.count(*)
        FROM
          log
        WHERE
          event_body ->> 'event' = 'broken'
      ) = 0
        AND to_regprocedure ('contract_validator_functions.v1_0_broken_qaavro(jsonb)') IS NULL,
        'the rejected Avro schema stores no event, contract or validator'
  );
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa avro","event":"unsupported","format":"unsupported","schema":{}}'::JSONB, NULL)$$, '%invalid contract system contract/contract registered/1.0%', 'the registration contract rejects an unsupported format');
SELECT
  finish ();
ROLLBACK;
