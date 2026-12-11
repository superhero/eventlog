import assert from 'node:assert/strict';
import pg from 'pg';
import { createOwnerFixture, ownerContext } from './plv8-owner.js';

// The session caches of the validators (json-schema-validation-cache.feature and
// avro-schema-validation-cache.feature). Each writer is a new backend, so it starts with no
// cache. The fixture counts, in the backend of the writer, what a write resolves, queries and
// compiles. The observer is the superuser client.
export async function validateValidatorCache(client, connectionUri)
{
  console.log('Validator cache: resolutions, queries and compilations in each writer backend');
  await createOwnerFixture(client);
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const options = { connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  const writers = [];
  const connect = async (identify = true) =>
  {
    const writer = new pg.Client(options);
    writers.push(writer);
    await writer.connect();
    writer.owner = ownerContext(writer);
    await writer.owner.instrument();
    // The first append of a connection records it, so the counts begin after that.
    // The second call, in a later transaction, caches the connection ID.
    if (identify) for (let call = 0; call < 2; call++) await writer.query('CALL connections_identify (NULL);');
    return writer;
  };
  const register = (aggregate, event, schema, format = 'json-schema', change = undefined) => client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', $1::JSONB);", [JSON.stringify({ aggregate, event, schema, format, ...(change ? { change } : {}) })]);
  const append = (writer, aggregate, event, version, body) => writer.query("CALL log_insert_with_retry ($1, '1', $2, $3, $4::JSONB, NULL);", [aggregate, event, version, JSON.stringify(body)]).then(result => result.rows[0].event_id);
  const remove = (writer, aggregate, event, version) => writer.query("CALL log_insert_with_retry ('system contract', NULL, 'contract removed', '1.0', $1::JSONB, NULL);", [JSON.stringify({ aggregate, event, version })]);
  const stored = async (aggregate, event) => (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = $1\n  AND event = $2;", [aggregate, event])).rows[0].count;
  const validator = async name => (await client.query("SELECT\n  to_regprocedure ($1) IS NOT NULL AS present;", [`contract_validator_functions.${name}(jsonb)`])).rows[0].present;
  const contract = async (aggregate, event, version) => (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  contract\nWHERE\n  aggregate = $1\n  AND event = $2\n  AND version = $3;", [aggregate, event, version])).rows[0].count;
  // The SQL of a validation: the name of the validator with the idempotent flag of the contract
  // (RFC 0057), and in a new backend the Avro runtime.
  const nameQuery = sql => sql.startsWith('SELECT\n  contract_validator_name');
  const noSchemaQuery = sql => !/\bschema\b|CREATE FUNCTION/iu.test(sql);
  try
  {
    // JSON Schema
    await register('qa-jc', 'created', { type: 'integer' });
    {
      const w = await connect();
      await w.owner.reset();
      await append(w, 'qa-jc', 'created', '1.0', 1);
      let seen = await w.owner.read();
      assert.ok(await validator('v1_0_created_qajc'), 'the validator v1_0_created_qajc is registered');
      assert.equal(seen.find, 1, `the first write resolves the validator once: ${JSON.stringify(seen)}`);
      assert.deepEqual(seen.cached, ['qa-jc/created/1.0'], 'the session Map holds the reference under the contract key, and nothing else');
      assert.ok(seen.sql.length === 1 && nameQuery(seen.sql[0]), `the first write runs one query, for the name of the validator and the idempotent flag: ${JSON.stringify(seen.sql)}`);
      assert.equal(seen.ajv, 0, 'the first write compiles nothing');
      await w.owner.reset();
      await append(w, 'qa-jc', 'created', '1.0', 2);
      seen = await w.owner.read();
      assert.deepEqual([seen.find, seen.sql.length, seen.ajv], [0, 0, 0], 'a later write resolves, queries and compiles nothing');
      // Different keys
      await register('qa-jc-billing', 'created', { type: 'string' });
      await register('qa-jc', 'amended', { type: 'string' });
      await register('qa-jc', 'created', { type: 'string' }, 'json-schema', 'major');
      for (const [aggregate, event, version] of [['qa-jc-billing', 'created', '1.0'], ['qa-jc', 'amended', '1.0'], ['qa-jc', 'created', '2.0']])
      {
        await append(w, aggregate, event, version, 'other');
        await append(w, 'qa-jc', 'created', '1.0', 2);
      }
      seen = await w.owner.read();
      assert.deepEqual(seen.cached.sort(), ['qa-jc-billing/created/1.0', 'qa-jc/amended/1.0', 'qa-jc/created/1.0', 'qa-jc/created/2.0'], 'each key has its own reference');
      assert.ok(await validator('v1_0_created_qajcbilling') && await validator('v1_0_amended_qajc') && await validator('v2_0_created_qajc'), 'each key has its own registered validator');
      // An unrelated registration
      await register('qa-jc', 'noted', { type: 'string' });
      await w.owner.reset();
      await append(w, 'qa-jc', 'created', '1.0', 3);
      seen = await w.owner.read();
      assert.deepEqual([seen.find, seen.sql.length, seen.ajv], [0, 0, 0], 'after an unrelated registration, the integer validator is used unchanged, with no query or compilation');
    }
    {
      // Fresh connections load the stored definition, and generate no code.
      const [first, second] = [await connect(), await connect()];
      await append(first, 'qa-jc', 'created', '1.0', 1);
      await second.owner.reset();
      await append(second, 'qa-jc', 'created', '1.0', 2);
      let seen = await second.owner.read();
      assert.ok(seen.ajv === 0 && seen.sql.every(sql => !/CREATE FUNCTION/iu.test(sql)), 'a second connection compiles no schema and creates no function');
      assert.deepEqual(seen.found, ['contract_validator_functions.v1_0_created_qajc(jsonb)'], 'a second connection uses the persisted function');
      await first.end();
      const third = await connect();
      await third.owner.reset();
      await append(third, 'qa-jc', 'created', '1.0', 3);
      seen = await third.owner.read();
      assert.ok(seen.ajv === 0 && seen.sql.every(sql => !/CREATE FUNCTION/iu.test(sql)), 'a fresh connection after the first closes compiles no schema and creates no function');
    }
    {
      // A missing validator
      const w = await connect();
      await w.owner.reset();
      await assert.rejects(append(w, 'qa-jc', 'pending', '1.0', 1), /no contract for qa-jc\/pending\/1\.0/u, 'a write without a contract fails');
      const seen = await w.owner.read();
      assert.equal(await stored('qa-jc', 'pending'), 0, 'no event row is inserted');
      assert.ok(seen.sql.length === 1 && nameQuery(seen.sql[0]) && noSchemaQuery(seen.sql[0]), 'the failed write runs only the query of the name and the flag, and reads no schema');
      assert.deepEqual(seen.cached, [], 'the missing validator is not cached');
      await register('qa-jc', 'pending', { type: 'integer' });
      await append(w, 'qa-jc', 'pending', '1.0', 1);
    }
    {
      // A private validator with generated code
      await register('qa-jc', 'label', { type: 'string', minLength: 2 });
      const { rows: [fn] } = await client.query("SELECT\n  l.lanname,\n  p.prosrc,\n  pg_catalog.has_function_privilege('qa_write_api', p.oid, 'EXECUTE') AS executable\nFROM\n  pg_catalog.pg_proc AS p\n  INNER JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang\nWHERE\n  p.oid = to_regprocedure ('contract_validator_functions.v1_0_label_qajc(jsonb)');");
      assert.equal(fn.lanname, 'plv8', 'the validator is a plv8 function');
      assert.ok(fn.prosrc.includes('module.exports') && !fn.prosrc.includes('ajvCompiler'), 'its body is generated validation code, not an Ajv compilation');
      assert.equal(fn.executable, false, 'a writer cannot execute it directly');
      const w = await connect();
      await append(w, 'qa-jc', 'label', '1.0', 'valid');
    }
    {
      // A rolled-back registration
      const [w, other] = [await connect(), await connect()];
      await w.query('BEGIN');
      await w.query("CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-jc\",\"event\":\"provisional\",\"schema\":{\"type\":\"integer\"}}'::JSONB, NULL);");
      await append(w, 'qa-jc', 'provisional', '1.0', 1);
      await w.query('ROLLBACK');
      assert.equal(await contract('qa-jc', 'provisional', '1.0'), 0, 'the contract is gone');
      assert.equal(await validator('v1_0_provisional_qajc'), false, 'the validator is gone');
      assert.equal((await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE (aggregate = 'qa-jc' AND event = 'provisional')\n  OR event_body ->> 'event' = 'provisional';")).rows[0].count, 0, 'neither the registration nor the event remains');
      await assert.rejects(append(other, 'qa-jc', 'provisional', '1.0', 2), /no contract/u, 'another connection finds no contract');
      assert.equal(await stored('qa-jc', 'provisional'), 0, 'no event row is inserted');
    }
    {
      // A rolled-back removal
      await register('qa-jc', 'unused', { type: 'integer' });
      const w = await connect();
      await w.query('BEGIN');
      await remove(w, 'qa-jc', 'unused', '1.0');
      const inside = await w.owner.run("plv8.execute(\"SELECT COUNT(*)::INTEGER AS count FROM contract WHERE aggregate = 'qa-jc' AND event = 'unused'\")[0].count + (plv8.execute(\"SELECT to_regprocedure ('contract_validator_functions.v1_0_unused_qajc(jsonb)') IS NOT NULL AS present\")[0].present ? 1 : 0)");
      assert.equal(inside, 0, 'in the transaction, neither the contract nor its validator exists');
      await w.query('ROLLBACK');
      assert.ok(await contract('qa-jc', 'unused', '1.0') === 1 && await validator('v1_0_unused_qajc'), 'the rollback restores the contract and its validator');
      assert.equal((await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  event = 'contract removed'\n  AND event_body ->> 'event' = 'unused';")).rows[0].count, 0, 'the removal event is not stored');
      await append(w, 'qa-jc', 'unused', '1.0', 1);
    }
    {
      // A removal clears only the cache of its own backend, and the foreign key rejects a stale reference.
      await register('qa-jc', 'removed', { type: 'integer' });
      const [w, other] = [await connect(), await connect()];
      for (const writer of [w, other])
      {
        await writer.query('BEGIN');
        await append(writer, 'qa-jc', 'removed', '1.0', 1);
        await writer.query('ROLLBACK');
        assert.ok((await writer.owner.read()).cached.includes('qa-jc/removed/1.0'), 'a rolled-back write caches the validator');
      }
      await remove(w, 'qa-jc', 'removed', '1.0');
      assert.ok(!(await w.owner.read()).cached.includes('qa-jc/removed/1.0'), 'the removing session no longer holds the validator');
      assert.ok((await other.owner.read()).cached.includes('qa-jc/removed/1.0'), 'the other session still holds its reference');
      await assert.rejects(append(other, 'qa-jc', 'removed', '1.0', 1), 'a write with the stale reference fails');
      assert.equal(await stored('qa-jc', 'removed'), 0, 'no event row is inserted');
    }
    {
      // A sanitized name collision
      await register('qa-jc-items', 'created', { type: 'integer' });
      const w = await connect();
      await assert.rejects(w.query("CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa_jc_items\",\"event\":\"created\",\"schema\":{\"type\":\"string\"}}'::JSONB, NULL);"), /validator function already exists: v1_0_created_qajcitems/u, 'the registration fails because the sanitized name exists');
      assert.equal((await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  event = 'contract registered'\n  AND event_body ->> 'aggregate' = 'qa_jc_items';")).rows[0].count, 0, 'no registration event is stored');
      await append(w, 'qa-jc-items', 'created', '1.0', 1);
      await assert.rejects(append(w, 'qa-jc-items', 'created', '1.0', 'text'), /must be integer/u, 'the original validator is unchanged');
    }

    // Avro
    await register('qa-ac', 'created', 'int', 'avro');
    const key = 'qa-ac/created/1.0';
    const warm = await connect();
    {
      await warm.owner.reset();
      await append(warm, 'qa-ac', 'created', '1.0', 1);
      let seen = await warm.owner.read();
      assert.ok(await validator('v1_0_created_qaac'), 'the wrapper v1_0_created_qaac is registered');
      assert.deepEqual([seen.find, seen.load, seen.compile], [1, 1, 1], 'the first write resolves the wrapper, loads the runtime and compiles the type once each');
      assert.deepEqual([seen.cached, seen.prepared, seen.shared], [[key], [key], [key]], 'both caches hold the prepared validator, and the Map holds the prepared callable');
      assert.ok(seen.sql.every(noSchemaQuery), 'the first write reads no schema and creates no function');
      await warm.owner.reset();
      const id = await append(warm, 'qa-ac', 'created', '1.0', 2);
      seen = await warm.owner.read();
      assert.deepEqual([seen.find, seen.load, seen.compile], [0, 0, 0], 'a later write uses the cached callable');
      assert.equal((await client.query("SELECT\n  event_body\nFROM\n  log\nWHERE\n  event_id = $1;", [id])).rows[0].event_body, 2, 'the stored payload remains 2');
    }
    {
      // The wrapper, resolved twice by a caller, in a backend that has appended nothing
      const w = await connect(false);
      await w.owner.reset();
      const results = await w.owner.run("(() => { const results = []; for (const value of [1, 2]) results.push(plv8.find_function('contract_validator_functions.v1_0_created_qaac(jsonb)')(value)); return results; })()");
      const seen = await w.owner.read();
      assert.deepEqual(results, [null, null], 'both validations succeed');
      assert.deepEqual([seen.find, seen.compile], [2, 1], 'the wrapper is resolved twice, and the type is compiled once');
      assert.deepEqual([seen.prepared, seen.map], [[key], false], 'the prepared type is cached, and the callable Map is not created');
    }
    {
      // An invalid payload
      await warm.owner.run(`(() => { globalThis.qaBefore = [globalThis.cachedSchemaValidators.get('qa-ac\\u001fcreated\\u001f1.0'), globalThis.preparedAvroValidators.get('qa-ac\\u001fcreated\\u001f1.0')]; return true; })()`);
      await assert.rejects(append(warm, 'qa-ac', 'created', '1.0', 'invalid'), /must match Avro int/u, 'an invalid payload fails with an Avro type error');
      assert.equal(await warm.owner.run(`globalThis.qaBefore[0] === globalThis.cachedSchemaValidators.get('qa-ac\\u001fcreated\\u001f1.0') && globalThis.qaBefore[1] === globalThis.preparedAvroValidators.get('qa-ac\\u001fcreated\\u001f1.0')`), true, 'neither cache entry is removed or replaced');
      await warm.owner.reset();
      await append(warm, 'qa-ac', 'created', '1.0', 2);
      const seen = await warm.owner.read();
      assert.deepEqual([seen.find, seen.compile], [0, 0], 'the next write needs no resolution and no compilation');
    }
    {
      // Each backend prepares its own type.
      const second = await connect();
      await second.owner.reset();
      await append(second, 'qa-ac', 'created', '1.0', 2);
      const seen = await second.owner.read();
      assert.deepEqual([seen.load, seen.compile], [1, 1], 'the second backend loads the runtime and compiles its own type once');
      assert.deepEqual(seen.found, ['contract_validator_functions.v1_0_created_qaac(jsonb)'], 'the second backend uses the same persisted validator');
      assert.equal(await warm.owner.run(`globalThis.qaBefore[0] === globalThis.cachedSchemaValidators.get('qa-ac\\u001fcreated\\u001f1.0') && globalThis.qaBefore[1] === globalThis.preparedAvroValidators.get('qa-ac\\u001fcreated\\u001f1.0')`), true, 'the second backend does not replace the caches of the first');
    }
    {
      // Versions and formats
      await register('qa-ac', 'created', 'string', 'avro', 'major');
      await warm.owner.reset();
      await append(warm, 'qa-ac', 'created', '2.0', 'new');
      let seen = await warm.owner.read();
      assert.equal(seen.compile, 1, 'the second version is compiled once');
      assert.deepEqual([seen.cached.sort(), seen.prepared.sort()], [['qa-ac/created/1.0', 'qa-ac/created/2.0'], ['qa-ac/created/1.0', 'qa-ac/created/2.0']], 'both caches hold each version');
      await warm.owner.reset();
      await append(warm, 'qa-ac', 'created', '1.0', 3);
      await assert.rejects(append(warm, 'qa-ac', 'created', '2.0', 3), /must match Avro string/u, 'the string callable is unchanged');
      seen = await warm.owner.read();
      assert.equal(seen.compile, 0, 'the integer callable is reused');
      await register('qa-ac-mixed', 'created', 'int', 'avro');
      await register('qa-ac-mixed', 'created', { type: 'string' }, 'json-schema', 'major');
      const w = await connect();
      await append(w, 'qa-ac-mixed', 'created', '1.0', 1);
      await append(w, 'qa-ac-mixed', 'created', '2.0', 'new');
      seen = await w.owner.read();
      assert.deepEqual(seen.prepared, ['qa-ac-mixed/created/1.0'], 'only the Avro contract has a prepared type');
      assert.deepEqual(seen.cached.sort(), ['qa-ac-mixed/created/1.0', 'qa-ac-mixed/created/2.0'], 'the callable Map holds both formats');
    }
    {
      // A missing Avro validator
      const w = await connect();
      await assert.rejects(append(w, 'qa-ac', 'pending', '1.0', 1), /no contract for qa-ac\/pending\/1\.0/u, 'a write without a contract fails');
      let seen = await w.owner.read();
      assert.deepEqual([seen.cached, seen.prepared], [[], []], 'neither cache holds the missing key');
      await register('qa-ac', 'pending', 'int', 'avro');
      await append(w, 'qa-ac', 'pending', '1.0', 1);
      seen = await w.owner.read();
      assert.ok(seen.cached.includes('qa-ac/pending/1.0') && seen.prepared.includes('qa-ac/pending/1.0'), 'the retry resolves and prepares the new validator');
    }
    {
      // A removal clears both caches of its own backend only.
      await register('qa-ac', 'unused', 'string', 'avro');
      const [w, other] = [await connect(), await connect()];
      for (const writer of [w, other])
      {
        await writer.query('BEGIN');
        await append(writer, 'qa-ac', 'unused', '1.0', 'value');
        await writer.query('ROLLBACK');
      }
      await remove(w, 'qa-ac', 'unused', '1.0');
      let seen = await w.owner.read();
      assert.ok(!seen.cached.includes('qa-ac/unused/1.0') && !seen.prepared.includes('qa-ac/unused/1.0'), 'the removing backend holds neither entry');
      const kept = await other.owner.read();
      assert.ok(kept.cached.includes('qa-ac/unused/1.0') && kept.prepared.includes('qa-ac/unused/1.0'), 'the other backend still holds its callable and prepared type');
      await assert.rejects(append(w, 'qa-ac', 'unused', '1.0', 'value'), /no contract/u, 'the removing backend finds no contract');
      seen = await w.owner.read();
      assert.ok(!seen.cached.includes('qa-ac/unused/1.0'), 'the absent validator is not cached');
      await assert.rejects(append(other, 'qa-ac', 'unused', '1.0', 'value'), 'a write with the stale entries fails');
      assert.equal(await stored('qa-ac', 'unused'), 0, 'no event row is inserted');
    }
    console.log('Validator cache passed: resolutions, queries, compilations and removals in each backend');
  }
  finally
  {
    await Promise.allSettled(writers.map(writer => writer.end()));
  }
}
