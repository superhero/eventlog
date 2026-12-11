import assert from 'node:assert/strict';
import pg from 'pg';
import { createOwnerFixture, ownerContext } from './plv8-owner.js';

// Persisted validators after a server restart (json-schema-validation-cache.feature and
// avro-schema-validation-cache.feature). The restart keeps the data and ends every backend, so
// this probe runs last, and the observer reconnects.
export async function validateRestart(client, container)
{
  console.log('Restart: persisted validators in a fresh backend after a server restart');
  await createOwnerFixture(client);
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-restart\",\"event\":\"restart\",\"schema\":{\"type\":\"integer\"}}'::JSONB);");
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-restart\",\"event\":\"avro\",\"format\":\"avro\",\"schema\":\"int\"}'::JSONB);");
  const login = () =>
  {
    const uri = new URL(container.getConnectionUri());
    uri.username = 'qa_write_api';
    return new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 });
  };
  const append = (writer, event, body) => writer.query("CALL log_insert_with_retry ('qa-restart', '1', $1, '1.0', $2::JSONB, NULL);", [event, JSON.stringify(body)]).then(result => result.rows[0].event_id);
  const before = login();
  await before.connect();
  try
  {
    await append(before, 'restart', 1);
    await append(before, 'avro', 1);
  }
  finally
  {
    await before.end();
  }
  // The restart ends the backend of the observer too.
  client.on('error', () => undefined);
  await container.restart();
  const observer = new pg.Client({ connectionString: container.getConnectionUri(), connectionTimeoutMillis: 5000 });
  const writer = login();
  try
  {
    await Promise.all([observer.connect(), writer.connect()]);
    const { rows: [kept] } = await observer.query("SELECT\n  (\n    SELECT\n      COUNT(*)::INTEGER\n    FROM\n      contract\n    WHERE\n      aggregate = 'qa-restart'\n  ) AS contracts,\n  to_regprocedure ('contract_validator_functions.v1_0_restart_qarestart(jsonb)') IS NOT NULL\n  AND to_regprocedure ('contract_validator_functions.v1_0_avro_qarestart(jsonb)') IS NOT NULL AS validators;");
    assert.deepEqual(kept, { contracts: 2, validators: true }, 'the contracts and their persisted validators remain stored');
    const owner = ownerContext(writer);
    await owner.instrument();
    await writer.query('CALL connections_identify (NULL);');
    await writer.query('CALL connections_identify (NULL);');
    await owner.reset();
    let seen = await owner.read();
    assert.deepEqual([seen.cached, seen.prepared, seen.runtime], [[], [], false], 'the new backend has no cached validator and no Avro runtime');
    const registrations = async () => (await observer.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  event = 'contract registered'\n  AND event_body ->> 'aggregate' = 'qa-restart';")).rows[0].count;
    await append(writer, 'restart', 2);
    seen = await owner.read();
    assert.deepEqual([seen.find, seen.ajv], [1, 0], 'the JSON Schema write loads the persisted validator into the session Map, without an Ajv compilation');
    assert.ok(seen.cached.includes('qa-restart/restart/1.0'), 'the session Map holds the reference');
    assert.ok(seen.sql.every(sql => !/CREATE FUNCTION/iu.test(sql)), 'no function is created');
    await assert.rejects(append(writer, 'restart', 'invalid'), /must be integer/u, 'an invalid event fails with a type error');
    assert.equal((await observer.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = 'qa-restart'\n  AND event = 'restart';")).rows[0].count, 2, 'no event row is inserted by the failed attempt');
    await owner.reset();
    await append(writer, 'avro', 1);
    seen = await owner.read();
    assert.deepEqual([seen.load, seen.compile], [1, 1], 'the Avro write loads the runtime and compiles the type once');
    assert.ok(seen.sql.every(sql => !/CREATE FUNCTION/iu.test(sql)), 'the Avro write creates no function');
    await owner.reset();
    await append(writer, 'avro', 2);
    seen = await owner.read();
    assert.equal(seen.compile, 0, 'the next Avro write reuses the prepared callable');
    assert.equal(await registrations(), 2, 'no contract is registered again');
    console.log('Restart passed: persisted validators work in a fresh backend after a restart');
  }
  finally
  {
    // A client that failed to connect is ended too, so no socket keeps the run open.
    await Promise.allSettled([observer.end(), writer.end()]);
  }
}
