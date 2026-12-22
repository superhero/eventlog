BEGIN;
SELECT
  plan (72);
-- The writer path: each registration and append goes through log_insert_with_retry.
CREATE TEMPORARY TABLE qa_forms
(
  event TEXT,
  schema JSONB
) ON COMMIT DROP;
INSERT INTO qa_forms
  VALUES ('f1', '{}'),
  ('f2', 'true'),
  ('f3', 'false'),
  ('f4', '{"type":"integer"}'),
  ('f5', '{"$defs":{"id":{"type":"integer"}},"$ref":"#/$defs/id"}'),
  ('f6', '{"type":"array","prefixItems":[{"type":"string"}],"minItems":1,"maxItems":1,"items":false}');
SELECT
  lives_ok ($$
    DO $do$
    DECLARE
      form RECORD;
      appended NUMERIC;
    BEGIN
      FOR form IN SELECT * FROM qa_forms ORDER BY event LOOP
        CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', pg_catalog.jsonb_build_object('aggregate', 'qa forms', 'event', form.event, 'schema', form.schema), appended);
      END LOOP;
    END;
    $do$ $$, 'each supported JSON Schema form registers');
SELECT
  results_eq ($$SELECT c.event, c.version::TEXT, c.schema FROM contract AS c WHERE c.aggregate = 'qa forms' ORDER BY c.event$$, $$SELECT event, '1.0', schema FROM qa_forms ORDER BY event$$, 'each form allocates version 1.0 and is stored unchanged');
-- A restrictive schema
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.jsonb_typeof(schema) || ' ' || schema::TEXT FROM contract WHERE aggregate = 'qa forms' AND event = 'f3')$$, ARRAY['boolean false'], 'the schema false is stored as the JSON boolean false');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa forms', '1', 'f3', '1.0', '{}'::JSONB, NULL)$$, '%invalid contract qa forms/f3/1.0%', 'the schema false rejects each event');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM log WHERE aggregate = 'qa forms')$$, ARRAY[0::BIGINT], 'the rejected event is not stored');
SELECT
  results_eq ($$SELECT (SELECT schema FROM contract WHERE aggregate = 'qa forms' AND event = 'f3')$$, ARRAY['false'::JSONB], 'the restrictive schema remains unchanged');
-- The registration contract
CREATE TEMPORARY TABLE qa_counts ON COMMIT DROP AS
SELECT
(
    SELECT
      pg_catalog.count(*)
    FROM
      contract
) AS contracts,
(
    SELECT
      pg_catalog.count(*)
    FROM
      log
) AS events;
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"event":"created","schema":{}}'::JSONB, NULL)$$, '%invalid contract system contract/contract registered/1.0%', 'a registration without an aggregate breaks the registration contract');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa body","schema":{}}'::JSONB, NULL)$$, '%invalid contract system contract/contract registered/1.0%', 'a registration without an event breaks the registration contract');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa body","event":"created"}'::JSONB, NULL)$$, '%invalid contract system contract/contract registered/1.0%', 'a registration without a schema breaks the registration contract');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa body","event":"created","schema":{},"format":"xml"}'::JSONB, NULL)$$, '%invalid contract system contract/contract registered/1.0%', 'a registration with an unknown format breaks the registration contract');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa body","event":"created","schema":{},"extra":true}'::JSONB, NULL)$$, '%invalid contract system contract/contract registered/1.0%', 'a registration with an undeclared property breaks the registration contract');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":1,"event":"created","schema":{}}'::JSONB, NULL)$$, '%invalid contract system contract/contract registered/1.0%', 'a registration with a number as aggregate breaks the registration contract');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM contract) - contracts, (SELECT pg_catalog.count(*) FROM log) - events FROM qa_counts$$, $$VALUES (0::BIGINT, 0::BIGINT)$$, 'a rejected registration body stores no contract row and no event row');
-- Keys that are empty after normalization
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"","event":"created","schema":{"type":"object"}}'::JSONB, NULL)$$, '%/aggregate%', 'an empty aggregate is rejected');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"   ","event":"created","schema":{"type":"object"}}'::JSONB, NULL)$$, '%/aggregate%', 'an aggregate of spaces is rejected');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"\t\r\n","event":"created","schema":{"type":"object"}}'::JSONB, NULL)$$, '%/aggregate%', 'an aggregate of tabs and line breaks is rejected');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa empty","event":"","schema":{"type":"object"}}'::JSONB, NULL)$$, '%/event%', 'an empty event is rejected');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa empty","event":"   ","schema":{"type":"object"}}'::JSONB, NULL)$$, '%/event%', 'an event of spaces is rejected');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa empty","event":"\t\r\n","schema":{"type":"object"}}'::JSONB, NULL)$$, '%/event%', 'an event of tabs and line breaks is rejected');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM contract WHERE aggregate IN ('', 'qa empty') OR event = '')$$, ARRAY[0::BIGINT], 'an empty key stores no contract row');
-- Validator names at and over 63 characters
SELECT
  lives_ok (pg_catalog.format($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"%s","event":"e","schema":{"type":"object"}}'::JSONB, NULL)$$, pg_catalog.repeat('a', 56)), 'an aggregate of 56 letters registers');
SELECT
  ok (to_regprocedure (pg_catalog.format('contract_validator_functions.%I(jsonb)', 'v1_0_e_' || pg_catalog.repeat('a', 56))) IS NOT NULL
    AND pg_catalog.length('v1_0_e_' || pg_catalog.repeat('a', 56)) = 63,
    'the validator name has exactly 63 characters');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.length(aggregate) || ' ' || pg_catalog.length(event) FROM contract WHERE aggregate = pg_catalog.repeat('a', 56))$$, ARRAY['56 1'], 'the keys of a 63-character name keep their lengths');
SELECT
  lives_ok (pg_catalog.format($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"%s","event":"e","schema":{"type":"object"}}'::JSONB, NULL)$$, pg_catalog.repeat('b', 100)), 'an aggregate of 100 letters registers');
SELECT
  ok (to_regprocedure (pg_catalog.format('contract_validator_functions.%I(jsonb)', pg_catalog.left ('v1_0_e_' || pg_catalog.repeat('b', 100), 63))) IS NOT NULL,
    'the validator name is the first 63 characters of the version, the event and the aggregate');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.length(aggregate) || ' ' || pg_catalog.length(event) FROM contract WHERE aggregate = pg_catalog.repeat('b', 100))$$, ARRAY['100 1'], 'the keys of a shortened name keep their lengths');
SELECT
  lives_ok (pg_catalog.format($$CALL log_insert_with_retry('%s', '1', 'e', '1.0', '{}'::JSONB, NULL)$$, pg_catalog.repeat('b', 100)), 'an append uses the shortened validator');
-- Name collisions
SELECT
  lives_ok (pg_catalog.format($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"%s","event":"n","schema":{"type":"integer"}}'::JSONB, NULL)$$, pg_catalog.repeat('s', 60) || 'a'), 'register an integer schema for aggregate A');
SELECT
  throws_like (pg_catalog.format($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"%s","event":"n","schema":{"type":"string"}}'::JSONB, NULL)$$, pg_catalog.repeat('s', 60) || 'b'), '%validator function already exists%', 'aggregate B is rejected, because its shortened name is the name of A');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM contract WHERE aggregate = pg_catalog.repeat('s', 60) || 'b')$$, ARRAY[0::BIGINT], 'no contract row is stored for aggregate B');
SELECT
  lives_ok (pg_catalog.format($$CALL log_insert_with_retry('%s', '1', 'n', '1.0', '1'::JSONB, NULL)$$, pg_catalog.repeat('s', 60) || 'a'), 'aggregate A accepts an integer');
SELECT
  throws_like (pg_catalog.format($$CALL log_insert_with_retry('%s', '1', 'n', '1.0', '"text"'::JSONB, NULL)$$, pg_catalog.repeat('s', 60) || 'a'), '%must be integer%', 'aggregate A keeps its integer validator');
SELECT
  lives_ok ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-items","event":"created","schema":{"type":"integer"}}'::JSONB, NULL)$$, 'register an integer schema for "qa-items"');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa_items","event":"created","schema":{"type":"string"}}'::JSONB, NULL)$$, '%validator function already exists: v1_0_created_qaitems%', '"qa_items" is rejected, because its sanitized name is the name of "qa-items"');
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa_items","event":"created","schema":{"type":"not-a-type"}}'::JSONB, NULL)$$, '%validator function already exists%', 'the name check comes before the schema compiles');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM contract WHERE aggregate = 'qa_items')$$, ARRAY[0::BIGINT], 'no contract row is stored for "qa_items"');
SELECT
  results_eq ($$SELECT schema FROM contract WHERE aggregate = 'qa-items'$$, $$VALUES ('{"type":"integer"}'::JSONB)$$, 'the schema of "qa-items" remains unchanged');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa-items', '1', 'created', '1.0', '1'::JSONB, NULL)$$, '"qa-items" accepts an integer with its own validator');
-- Versions for each key
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa versions","event":"created","schema":{"type":"integer"}}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa versions","event":"created","change":"major","schema":{"type":"string"}}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa versions","event":"created","change":"major","schema":{"type":"boolean"}}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa versions","event":"canceled","schema":{"type":"integer"}}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa payments","event":"created","schema":{"type":"integer"}}'::JSONB, NULL);
SELECT
  results_eq ($$SELECT aggregate, event, version::TEXT, schema FROM contract WHERE aggregate IN ('qa versions', 'qa payments') ORDER BY aggregate, event, version$$, $$VALUES ('qa payments', 'created', '1.0', '{"type":"integer"}'::JSONB), ('qa versions', 'canceled', '1.0', '{"type":"integer"}'::JSONB), ('qa versions', 'created', '1.0', '{"type":"integer"}'::JSONB), ('qa versions', 'created', '2.0', '{"type":"string"}'::JSONB), ('qa versions', 'created', '3.0', '{"type":"boolean"}'::JSONB)$$, 'each aggregate and event has its own versions, and earlier schemas remain unchanged');
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa rejected","event":"created","schema":{"type":"integer"}}'::JSONB, NULL);
SELECT
  throws_like ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa rejected","event":"created","change":"major","schema":{"type":"not-a-type"}}'::JSONB, NULL)$$, '%invalid schema qa rejected/created/% (format json-schema):%', 'an unusable schema is rejected, and the error names its format');
SELECT
  lives_ok ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa rejected","event":"created","change":"major","schema":{"type":"integer"}}'::JSONB, NULL)$$, 'register a usable schema after the rejection');
SELECT
  results_eq ($$SELECT version::TEXT FROM contract WHERE aggregate = 'qa rejected' ORDER BY version$$, ARRAY['1.0', '2.0'], 'a rejected schema does not use the next version');
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa identifier","event":"created","schema":{"$id":"https://example.invalid/order","type":"integer"}}'::JSONB, NULL);
SELECT
  lives_ok ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa identifier","event":"created","change":"major","schema":{"$id":"https://example.invalid/order","type":"string"}}'::JSONB, NULL)$$, 'a later version can use the schema identifier of an earlier version');
SELECT
  results_eq ($$SELECT version::TEXT || ' ' || (schema ->> 'type') FROM contract WHERE aggregate = 'qa identifier' ORDER BY version$$, ARRAY['1.0 integer', '2.0 string'], 'each version keeps its own schema');
-- A major change after a minor version
SELECT
  lives_ok ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa minor","event":"created","schema":{"type":"integer"}}'::JSONB, NULL);
    CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa minor","event":"created","change":"major","schema":{"type":"integer"}}'::JSONB, NULL);
    CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa minor","event":"created","change":"minor","schema":{"type":"integer","minimum":0}}'::JSONB, NULL);
    CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa minor","event":"created","change":"major","schema":{"type":"integer"}}'::JSONB, NULL)$$, 'register 1.0, 2.0, 2.1, then a major change');
SELECT
  results_eq ($$SELECT version::TEXT FROM contract WHERE aggregate = 'qa minor' ORDER BY version$$, ARRAY['1.0', '2.0', '2.1', '3.0'], 'a major change after 2.1 allocates 3.0');
-- Words of the keys
SELECT
  throws_ok ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa\u001forders","event":"created","schema":{"type":"integer"}}'::JSONB, NULL)$$, '23514', 'new row for relation "contract" violates check constraint "contract_aggregate_words"', 'an aggregate with the unit separator breaks contract_aggregate_words');
SELECT
  throws_ok ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa words","event":"créé","schema":{"type":"integer"}}'::JSONB, NULL)$$, '23514', 'new row for relation "contract" violates check constraint "contract_event_words"', 'an event with a non-ASCII letter breaks contract_event_words');
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM contract WHERE aggregate LIKE 'qa%orders' OR aggregate = 'qa words'$$, ARRAY[0::BIGINT], 'no contract row is inserted for the rejected keys');
-- A replay
SET LOCAL ROLE owner_log;
SELECT
  throws_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa replayed","event":"created","version":"0.0","schema":{}}'::JSONB)$$, '22023', 'contract version 0.0 is not major.minor', 'a replayed version that is not major.minor is rejected');
RESET ROLE;
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM contract WHERE aggregate = 'qa replayed') + (SELECT pg_catalog.count(*) FROM log WHERE event_body ->> 'aggregate' = 'qa replayed')$$, ARRAY[0::BIGINT], 'the rejected replay stores no contract row and no event row');
-- A removal of a missing contract
UPDATE
  qa_counts
SET
  contracts =
  (
    SELECT
      pg_catalog.count(*)
    FROM
      contract
  ),
  events =
  (
    SELECT
      pg_catalog.count(*)
    FROM
      log
  );
SELECT
  throws_ok ($$CALL log_insert_with_retry('system contract', NULL, 'contract removed', '1.0', '{"aggregate":" QA Missing ","event":"created","version":"1.0"}'::JSONB, NULL)$$, '42704', 'contract qa missing/created/1.0 does not exist', 'the removal of a missing contract is rejected');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM contract) - contracts, (SELECT pg_catalog.count(*) FROM log) - events FROM qa_counts$$, $$VALUES (0::BIGINT, 0::BIGINT)$$, 'the rejected removal changes no contract row and stores no event');
-- Event writes
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa order","event":"created","schema":{"type":"object","required":["id","customer","lines"],"properties":{"id":{"type":"integer","minimum":1},"customer":{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}},"additionalProperties":false},"lines":{"type":"array","minItems":1,"items":{"type":"object","required":["sku","quantity"],"properties":{"sku":{"type":"string"},"quantity":{"type":"integer","minimum":1}},"additionalProperties":false}}},"additionalProperties":false}}'::JSONB, NULL);
SELECT
  throws_ok ($$CALL log_insert_with_retry(E'qa\x1forder', '123', 'created', '1.0', '{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}'::JSONB, NULL)$$, '23503', NULL, 'an aggregate with the unit separator has no contract');
SELECT
  throws_ok ($$CALL log_insert_with_retry('qa order', '123', E'cre\x1fated', '1.0', '{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}'::JSONB, NULL)$$, '23503', NULL, 'an event with the unit separator has no contract');
SELECT
  throws_ok ($$CALL log_insert_with_retry(NULL, '123', 'created', '1.0', '{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}'::JSONB, NULL)$$, 'XX000', 'no contract for null/created/1.0', 'SQL NULL as aggregate is rejected');
SELECT
  throws_ok ($$CALL log_insert_with_retry('qa order', NULL, 'created', '1.0', '{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}'::JSONB, NULL)$$, '23502', 'null value in column "root" of relation "log" violates not-null constraint', 'SQL NULL as root is rejected');
SELECT
  throws_ok ($$CALL log_insert_with_retry('qa order', '123', NULL, '1.0', '{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}'::JSONB, NULL)$$, 'XX000', 'no contract for qa order/null/1.0', 'SQL NULL as event is rejected');
SELECT
  throws_ok ($$CALL log_insert_with_retry('qa order', '123', 'created', NULL, '{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}'::JSONB, NULL)$$, 'XX000', 'no contract for qa order/created/null', 'SQL NULL as version is rejected');
SELECT
  throws_ok ($$CALL log_insert_with_retry('qa order', '123', 'created', '1.0', NULL, NULL)$$, 'XX000', 'invalid contract qa order/created/1.0: event must be object', 'SQL NULL as event body is rejected');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM log WHERE aggregate LIKE 'qa%order')$$, ARRAY[0::BIGINT], 'a rejected key or SQL NULL stores no event row');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa payments', '1', 'received', '1.0', '{"amount":10}'::JSONB, NULL)$$, '%no contract for qa payments/received/1.0%', 'an event before its contract exists is rejected');
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa payments","event":"received","schema":{"type":"object","required":["amount"],"properties":{"amount":{"type":"number"}}}}'::JSONB, NULL);
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa payments', '1', 'received', '1.0', '{"amount":10}'::JSONB, NULL)$$, 'the same event is accepted after the registration');
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM log WHERE aggregate = 'qa payments' AND event = 'received')$$, ARRAY[1::BIGINT], 'exactly one event is stored for the key');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa order', '123', 'created', '1.0', '{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":"2"}]}'::JSONB, NULL)$$, '%event/lines/0/quantity must be integer%', 'a quantity as text is rejected');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa order', '123', 'created', '1.0', '{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}'::JSONB, NULL)$$, 'the corrected event is accepted');
SELECT
  results_eq ($$SELECT event_body FROM log WHERE aggregate = 'qa order'$$, $$VALUES ('{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}'::JSONB)$$, 'only the corrected event is stored');
SELECT
  throws_like ($$CALL log_insert_with_retry('qa order', '124', 'created', '1.0', '{}'::JSONB, NULL)$$, '%invalid contract qa order/created/1.0%', 'a later invalid event is rejected');
SELECT
  results_eq ($$SELECT root, event_body FROM log WHERE aggregate = 'qa order'$$, $$VALUES ('123', '{"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}'::JSONB)$$, 'the earlier event remains unchanged, and the rejected event is not stored');
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa order","event":"created","change":"major","schema":{"type":"object","required":["id"],"properties":{"id":{"type":"string"}},"additionalProperties":false}}'::JSONB, NULL);
SELECT
  throws_like ($$CALL log_insert_with_retry('qa order', 'external-123', 'created', '1.0', '{"id":"external-123"}'::JSONB, NULL)$$, '%invalid contract qa order/created/1.0%', 'version 1.0 rejects an event that version 2.0 accepts');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa order', 'external-123', 'created', '2.0', '{"id":"external-123"}'::JSONB, NULL)$$, 'version 2.0 accepts the event');
SELECT
  results_eq ($$SELECT version::TEXT FROM log WHERE aggregate = 'qa order' AND root = 'external-123'$$, ARRAY['2.0'], 'the stored event references version 2.0');
SELECT
  finish ();
ROLLBACK;
