BEGIN;
SELECT
  plan (43);
-- The Ajv module in the plv8 runtime of this session. Each call compiles with a new instance, as
-- each registration does, and validates the events in order with that one validator.
CREATE FUNCTION pg_temp.qa_ajv (schema JSONB, events JSONB)
  RETURNS JSONB
  LANGUAGE plv8
  AS $$
if (!globalThis.ajvCompiler) plv8.execute("CALL contract_load_ajv ();");
let validate;
try
{
  validate = ajvCompiler().compile(schema);
}
catch (error)
{
  return { compile: error.message };
}
return { results: events.map(event => ({ valid: validate(event), errors: validate.errors, event })) };
$$;
-- The result of a JavaScript expression in the same runtime.
CREATE FUNCTION pg_temp.qa_js (expression TEXT)
  RETURNS JSONB
  LANGUAGE plv8
  AS $$
if (!globalThis.ajvCompiler) plv8.execute("CALL contract_load_ajv ();");
return (0, eval)(expression);
$$;
-- Whether each event is valid.
CREATE FUNCTION pg_temp.qa_valid (schema JSONB, events JSONB)
  RETURNS JSONB
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.jsonb_path_query_array(pg_temp.qa_ajv ($1, $2), '$.results[*].valid');
$$;
-- The runtime. plv8 has a console, so the check removes it, and then loads the module again.
SELECT
  IS (pg_temp.qa_js ($$(() => {
    const saved = globalThis.console;
    const had = typeof saved;
    delete globalThis.console;
    delete globalThis.ajvCompiler;
    delete globalThis.ajvStandaloneCode;
    try {
      plv8.execute('CALL contract_load_ajv ();');
      return [had, typeof console, typeof ajvCompiler, typeof ajvStandaloneCode, ajvCompiler().compile({ type: 'object' })({})];
    }
    finally { globalThis.console = saved; }
  })()$$), '["object", "undefined", "function", "function", true]', 'the module loads without a console, defines ajvCompiler and ajvStandaloneCode, and a validator works');
-- The JSON types
SELECT
  IS (pg_temp.qa_valid ('{"type":"object"}', '[{}, []]'),
    '[true, false]',
    'type object accepts {} and rejects []');
SELECT
  IS (pg_temp.qa_valid ('{"type":"array"}', '[[], {}]'),
    '[true, false]',
    'type array accepts [] and rejects {}');
SELECT
  IS (pg_temp.qa_valid ('{"type":"string"}', '["order", 42]'),
    '[true, false]',
    'type string accepts "order" and rejects 42');
SELECT
  IS (pg_temp.qa_valid ('{"type":"integer"}', '[42, 4.2]'),
    '[true, false]',
    'type integer accepts 42 and rejects 4.2');
SELECT
  IS (pg_temp.qa_valid ('{"type":"number"}', '[4.2, "4.2"]'),
    '[true, false]',
    'type number accepts 4.2 and rejects "4.2"');
SELECT
  IS (pg_temp.qa_valid ('{"type":"boolean"}', '[true, "true"]'),
    '[true, false]',
    'type boolean accepts true and rejects "true"');
SELECT
  IS (pg_temp.qa_valid ('{"type":"null"}', '[null, "null"]'),
    '[true, false]',
    'type null accepts null and rejects "null"');
-- Required and undeclared fields
SELECT
  IS (pg_temp.qa_valid ('{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}},"additionalProperties":false}', '[{"id":123}]'),
    '[true]',
    'an object with an integer id passes');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}},"additionalProperties":false}', '[{}]'), '$.results[0].errors[*] ? (@.keyword == "required")'),
    'a missing id fails with keyword required');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}},"additionalProperties":false}', '[{"id":"123"}]'), '$.results[0].errors[*] ? (@.keyword == "type" && @.instancePath == "/id")'),
    'an id as text fails at /id with keyword type');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}},"additionalProperties":false}', '[{"id":123,"debug":true}]'), '$.results[0].errors[*] ? (@.keyword == "additionalProperties")'),
    'an undeclared field fails with keyword additionalProperties');
-- Limits
SELECT
  IS (pg_temp.qa_valid ('{"type":"object","required":["id","reference","status"],"properties":{"id":{"type":"integer","minimum":1,"maximum":999},"reference":{"type":"string","minLength":3,"maxLength":6,"pattern":"^ORD"},"status":{"enum":["draft","confirmed"]}}}', '[{"id":1,"reference":"ORD","status":"draft"},{"id":999,"reference":"ORD123","status":"confirmed"},{"id":0,"reference":"OR","status":"unknown"},{"id":1000,"reference":"ORD1234","status":"draft"},{"id":1,"reference":"BAD","status":"draft"}]'),
    '[true, true, false, false, false]',
    'minimum, maximum, length, pattern and enum limit the values');
-- Nested objects and arrays
SELECT
  IS (pg_temp.qa_valid ('{"type":"object","required":["customer","lines"],"properties":{"customer":{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}}},"lines":{"type":"array","minItems":1,"maxItems":2,"uniqueItems":true,"items":{"type":"object","required":["sku","quantity"],"properties":{"sku":{"type":"string"},"quantity":{"type":"integer","minimum":1}}}}}}', '[{"customer":{"id":7},"lines":[{"sku":"A","quantity":1}]},{"customer":{},"lines":[]}]'),
    '[true, false]',
    'a customer and one line pass, and an empty customer and no lines fail');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["customer","lines"],"properties":{"customer":{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}}},"lines":{"type":"array","minItems":1,"maxItems":2,"uniqueItems":true,"items":{"type":"object","required":["sku","quantity"],"properties":{"sku":{"type":"string"},"quantity":{"type":"integer","minimum":1}}}}}}', '[{"customer":{"id":7},"lines":[{"sku":"A","quantity":0}]}]'), '$.results[0].errors[*] ? (@.instancePath == "/lines/0/quantity")'),
    'a quantity of 0 fails at /lines/0/quantity');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["customer","lines"],"properties":{"customer":{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}}},"lines":{"type":"array","minItems":1,"maxItems":2,"uniqueItems":true,"items":{"type":"object","required":["sku","quantity"],"properties":{"sku":{"type":"string"},"quantity":{"type":"integer","minimum":1}}}}}}', '[{"customer":{"id":7},"lines":[{"sku":"A","quantity":1},{"sku":"A","quantity":1}]}]'), '$.results[0].errors[*] ? (@.keyword == "uniqueItems")'),
    'two equal lines fail with keyword uniqueItems');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["customer","lines"],"properties":{"customer":{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}}},"lines":{"type":"array","minItems":1,"maxItems":2,"uniqueItems":true,"items":{"type":"object","required":["sku","quantity"],"properties":{"sku":{"type":"string"},"quantity":{"type":"integer","minimum":1}}}}}}', '[{"customer":{"id":7},"lines":[{"sku":"A","quantity":1},{"sku":"B","quantity":1},{"sku":"C","quantity":1}]}]'), '$.results[0].errors[*] ? (@.keyword == "maxItems")'),
    'three lines fail with keyword maxItems');
-- A local definition
SELECT
  IS (pg_temp.qa_valid ('{"$schema":"https://json-schema.org/draft/2020-12/schema","$defs":{"identifier":{"type":"integer","minimum":1}},"type":"object","required":["id","customerId"],"properties":{"id":{"$ref":"#/$defs/identifier"},"customerId":{"$ref":"#/$defs/identifier"}}}', '[{"id":123,"customerId":7}]'),
    '[true]',
    'both identifiers pass the local definition');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"$schema":"https://json-schema.org/draft/2020-12/schema","$defs":{"identifier":{"type":"integer","minimum":1}},"type":"object","required":["id","customerId"],"properties":{"id":{"$ref":"#/$defs/identifier"},"customerId":{"$ref":"#/$defs/identifier"}}}', '[{"id":123,"customerId":0}]'), '$.results[0].errors[*] ? (@.instancePath == "/customerId")'),
    'a customerId of 0 fails at /customerId');
-- A condition
SELECT
  IS (pg_temp.qa_valid ('{"type":"object","required":["delivery"],"properties":{"delivery":{"type":"boolean"},"address":{"type":"string","minLength":1}},"if":{"properties":{"delivery":{"const":true}},"required":["delivery"]},"then":{"required":["address"]}}', '[{"delivery":false},{"delivery":true,"address":"Main Street"}]'),
    '[true, true]',
    'an address is needed only for a delivery');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["delivery"],"properties":{"delivery":{"type":"boolean"},"address":{"type":"string","minLength":1}},"if":{"properties":{"delivery":{"const":true}},"required":["delivery"]},"then":{"required":["address"]}}', '[{"delivery":true}]'), '$.results[0].errors[*] ? (@.keyword == "required")'),
    'a delivery without an address fails with keyword required');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["delivery"],"properties":{"delivery":{"type":"boolean"},"address":{"type":"string","minLength":1}},"if":{"properties":{"delivery":{"const":true}},"required":["delivery"]},"then":{"required":["address"]}}', '[{"delivery":true,"address":""}]'), '$.results[0].errors[*] ? (@.instancePath == "/address")'),
    'an empty address fails at /address');
-- A tuple
SELECT
  IS (pg_temp.qa_valid ('{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"array","prefixItems":[{"type":"string"},{"type":"integer"}],"minItems":2,"maxItems":2,"items":false}', '[["A", 2], [2, "A"], ["A"], ["A", 2, true]]'),
    '[true, false, false, false]',
    'prefixItems and items follow the 2020-12 tuple rules');
-- Combined fragments
SELECT
  IS (pg_temp.qa_valid ('{"type":"object","allOf":[{"properties":{"id":{"type":"integer"}},"required":["id"]},{"properties":{"status":{"const":"confirmed"}},"required":["status"]}],"unevaluatedProperties":false}', '[{"id":123,"status":"confirmed"}]'),
    '[true]',
    'the properties of each fragment are evaluated');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","allOf":[{"properties":{"id":{"type":"integer"}},"required":["id"]},{"properties":{"status":{"const":"confirmed"}},"required":["status"]}],"unevaluatedProperties":false}', '[{"id":123,"status":"confirmed","debug":true}]'), '$.results[0].errors[*] ? (@.keyword == "unevaluatedProperties")'),
    'an unknown property fails with keyword unevaluatedProperties');
-- All problems at once
SELECT
  IS (pg_temp.qa_valid ('{"type":"object","required":["id","status"],"properties":{"id":{"type":"integer"},"status":{"type":"string"}},"additionalProperties":false}', '[{"id":"123","debug":true}]'),
    '[false]',
    'an event with three problems fails');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["id","status"],"properties":{"id":{"type":"integer"},"status":{"type":"string"}},"additionalProperties":false}', '[{"id":"123","debug":true}]'), '$.results[0].errors[*] ? (@.keyword == "required" && @.params.missingProperty == "status")'),
    'the errors include the missing status');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["id","status"],"properties":{"id":{"type":"integer"},"status":{"type":"string"}},"additionalProperties":false}', '[{"id":"123","debug":true}]'), '$.results[0].errors[*] ? (@.keyword == "type" && @.instancePath == "/id")'),
    'the errors include the type at /id');
SELECT
  ok (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["id","status"],"properties":{"id":{"type":"integer"},"status":{"type":"string"}},"additionalProperties":false}', '[{"id":"123","debug":true}]'), '$.results[0].errors[*] ? (@.keyword == "additionalProperties" && @.params.additionalProperty == "debug")'),
    'the errors include the undeclared debug property');
SELECT
  ok (pg_catalog.jsonb_path_match(pg_temp.qa_ajv ('{"type":"object","required":["id","status"],"properties":{"id":{"type":"integer"},"status":{"type":"string"}},"additionalProperties":false}', '[{"id":"123","debug":true}]'), '$.results[0].errors.size() == 3')
    AND NOT (pg_catalog.jsonb_path_exists(pg_temp.qa_ajv ('{"type":"object","required":["id","status"],"properties":{"id":{"type":"integer"},"status":{"type":"string"}},"additionalProperties":false}', '[{"id":"123","debug":true}]'), '$.results[0].errors[*] ? (!(exists(@.keyword)) || !(exists(@.instancePath)) || !(exists(@.schemaPath)) || !(exists(@.params)) || !(exists(@.message)))')),
    'each error has a keyword, an instancePath, a schemaPath, params and a message');
-- No change to the event
SELECT
  IS ((pg_temp.qa_ajv ('{"type":"object","required":["id","status"],"properties":{"id":{"type":"integer"},"status":{"type":"string","default":"draft"}},"additionalProperties":false}', '[{"id":"123","debug":true}]') #> '{results,0}') - 'errors',
    '{"valid":false,"event":{"id":"123","debug":true}}',
    'validation fails, and the event remains unchanged without a default status');
-- One validator for several events
SELECT
  ok (pg_catalog.jsonb_path_match(pg_temp.qa_ajv ('{"type":"integer"}', '["invalid", 123, false]'), '$.results[0].valid == false && $.results[0].errors.size() > 0 && $.results[1].valid == true && $.results[1].errors == null && $.results[2].valid == false && $.results[2].errors[0].instancePath == ""'),
    'a validator keeps no errors of an earlier event');
-- Broken contracts
SELECT
  ok (pg_temp.qa_ajv ('{"type":"not-a-type"}', '[]') ->> 'compile' LIKE 'schema is invalid%',
    'an unknown type fails to compile');
SELECT
  ok (pg_temp.qa_ajv ('{"type":"string","minLength":-1}', '[]') ->> 'compile' LIKE 'schema is invalid%',
    'a negative minLength fails to compile');
SELECT
  ok (pg_temp.qa_ajv ('{"type":"string","minLenght":3}', '[]') ->> 'compile' LIKE '%unknown keyword: "minLenght"%',
    'an unknown keyword fails to compile');
SELECT
  ok (pg_temp.qa_ajv ('{"$ref":"https://example.invalid/unregistered"}', '[]') ->> 'compile' LIKE '%can''t resolve reference https://example.invalid/unregistered%',
    'an unresolved reference fails to compile');
SELECT
  ok (pg_temp.qa_ajv ('{"type":"string","format":"email"}', '[]') ->> 'compile' LIKE '%unknown format "email"%',
    'an unknown format fails to compile');
SELECT
  IS (pg_temp.qa_valid ('{"type":"integer"}', '[123]'),
    '[true]',
    'a later compilation works after the failures');
-- The same schema identifier
SELECT
  IS (pg_temp.qa_valid ('{"$id":"https://example.invalid/order","type":"integer"}', '[123, "123"]'),
    '[true, false]',
    'the first schema with the identifier accepts 123 and rejects "123"');
SELECT
  IS (pg_temp.qa_valid ('{"$id":"https://example.invalid/order","type":"string"}', '["123", 123]'),
    '[true, false]',
    'the second schema with the identifier accepts "123" and rejects 123');
SELECT
  IS (pg_temp.qa_js ($$(() => {
    const compiler = ajvCompiler();
    compiler.compile({ $id: 'https://example.invalid/order', type: 'integer' });
    try { compiler.compile({ $ref: 'https://example.invalid/order' }); return 'resolved'; }
    catch (error) { return 'unresolved'; }
  })()$$), '"unresolved"', 'the schema identifier is not registered for a later reference');
-- Standalone code
SELECT
  IS (pg_temp.qa_js ($$(() => {
    const code = schema => { const compiler = ajvCompiler(); return ajvStandaloneCode(compiler, compiler.compile(schema)); };
    const schema = { type: 'object', properties: { id: { type: 'integer' } } };
    const first = code(schema);
    code({ type: 'string' });
    code({ type: 'array', items: { type: 'object', properties: { a: { type: 'integer' } } } });
    return first === code(schema);
  })()$$), 'true', 'the standalone code of a schema is the same whatever was compiled before');
SELECT
  IS (pg_temp.qa_js ($$(() => {
    const compiler = ajvCompiler();
    const code = ajvStandaloneCode(compiler, compiler.compile({ type: 'object', properties: { id: { type: 'integer' } } }));
    const module = { exports: {} };
    new Function('module', 'ajvCompiler', 'ajvStandaloneCode', code)(module, undefined, undefined);
    return [module.exports({ id: 1 }), module.exports({ id: 'a' })];
  })()$$), '[true, false]', 'the standalone code validates without the Ajv module');
SELECT
  finish ();
ROLLBACK;
