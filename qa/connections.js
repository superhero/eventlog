import assert from 'node:assert/strict';
import pg from 'pg';
import { createOwnerFixture, ownerContext } from './plv8-owner.js';

// A connection registers on its first append, and caches its ID once that registration is
// committed (ADR B05). A rollback, also to a savepoint, must not leave a cached ID that no
// longer exists, because every later append references it.
export async function validateConnections(client, connectionUri)
{
  console.log('Connections: registration on the first append, rollbacks and the session cache');
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const options = { connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  const identify = async connection => (await connection.query('CALL connections_identify (NULL);')).rows[0].connection_id;
  const exists = async id => (await client.query("SELECT\n  1\nFROM\n  connections\nWHERE\n  connection_id = $1;", [id])).rowCount === 1;
  const first = new pg.Client(options);
  const second = new pg.Client(options);
  try
  {
    await Promise.all([first.connect(), second.connect()]);
    await first.query('BEGIN');
    await first.query('SAVEPOINT before_registration');
    const rolledBack = await identify(first);
    await first.query('ROLLBACK TO SAVEPOINT before_registration');
    const registered = await identify(first);
    assert.notEqual(registered, rolledBack, 'a rollback to a savepoint removes the registration, so the next call registers again');
    assert.equal(await identify(first), registered, 'a second call in the same transaction returns the same ID');
    await first.query('COMMIT');
    assert.ok(await exists(registered), 'the registration is committed');
    assert.equal(await identify(first), registered, 'a later transaction returns the committed ID');
    // The committed ID is read from the cache of the session, with no query.
    await createOwnerFixture(client);
    const owner = ownerContext(first);
    await owner.instrument();
    await owner.reset();
    assert.equal(await identify(first), registered, 'a later call returns the committed ID');
    assert.deepEqual((await owner.read()).sql, [], 'a later call reads the cache, and runs no query');
    const { event_id: appended } = (await first.query("CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-connections\",\"event\":\"created\",\"schema\":{}}'::JSONB, NULL);")).rows[0];
    assert.equal((await client.query("SELECT\n  connection_id\nFROM\n  log\nWHERE\n  event_id = $1;", [appended])).rows[0].connection_id, registered, 'an append references the cached connection');
    await second.query('BEGIN');
    const discarded = await identify(second);
    await second.query('ROLLBACK');
    const kept = await identify(second);
    assert.notEqual(kept, discarded, 'a rolled-back transaction removes the registration, so the next transaction registers again');
    assert.ok(!(await exists(discarded)) && (await exists(kept)), 'only the committed registration remains');
    assert.notEqual(kept, registered, 'each connection has its own ID');
    console.log('Connections passed: savepoint and transaction rollbacks register again; committed IDs are reused');
  }
  finally
  {
    await Promise.allSettled([first.end(), second.end()]);
  }
}
