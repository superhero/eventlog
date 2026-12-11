import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// RFC 0036, M2: a publication that adds a group, because a closed connection holds work
// there, must lock its own groups first. Otherwise it holds the added group while it waits
// for a later listed group, and a writer that locks those two groups in name order waits for
// it: a deadlock.
export async function validateGroupLockOrder(client, connectionUri)
{
  console.log('Group lock order: an added group is locked after the listed groups');
  for (const [aggregate, groups] of [['qa-lock-x', ['qa-lock-a', 'qa-lock-c']], ['qa-lock-c', ['qa-lock-c']], ['qa-lock-z', ['qa-lock-z']]])
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [aggregate]);
    for (const group of groups)
    {
      await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $2::TEXT, 'event', 'created'::TEXT, 'version', '1.0'));", [group, aggregate]);
    }
  }
  const options = { connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 30_000 };
  const writerA = new pg.Client(options);
  const writerB = new pg.Client(options);
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const closing = new pg.Client({ ...options, connectionString: uri.toString() });
  const publish = (writer, aggregate) => writer.query("CALL log_insert_and_queue ($1, '1', 'created', '1.0', '{}'::JSONB, NULL);", [aggregate]);
  try
  {
    await Promise.all([writerA.connect(), writerB.connect(), closing.connect()]);
    // A consumer in groups a and z holds unconfirmed work in z, and its connection closes.
    const closingPid = (await closing.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    await closing.query("CALL consumers_register_with_retry ('qa-lock-a', NULL);");
    await closing.query("CALL consumers_register_with_retry ('qa-lock-z', NULL);");
    await publish(writerB, 'qa-lock-z');
    await closing.end();
    const deadline = Date.now() + 5000;
    while ((await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [closingPid])).rowCount && Date.now() < deadline) await delay(25);

    // Writer B holds group c. Writer A publishes for groups a and c, finds the closed
    // connection in a, adds z, and waits for c. Then writer B publishes for z.
    await writerB.query('BEGIN');
    await publish(writerB, 'qa-lock-c');
    const pidA = (await writerA.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    const first = publish(writerA, 'qa-lock-x').then(() => null, error => error);
    const waiting = Date.now() + 5000;
    let waited = false;
    while (!waited && Date.now() < waiting)
    {
      waited = (await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_locks\nWHERE\n  pid = $1\n  AND locktype = 'advisory'\n  AND NOT granted\n  AND classid = (pg_catalog.hashtext('eventlog:consumer-group')::BIGINT & 4294967295)::OID\n  AND objid = (pg_catalog.hashtext('qa-lock-c')::BIGINT & 4294967295)::OID;", [pidA])).rowCount > 0;
      if (!waited) await delay(25);
    }
    assert.ok(waited, 'writer A waits for group c, so the two writers race');
    const second = await publish(writerB, 'qa-lock-z').then(() => null, error => error);
    await writerB.query(second ? 'ROLLBACK' : 'COMMIT');
    const errors = [await first, second].filter(Boolean);
    assert.deepEqual(errors.map(error => error.code), [], 'neither publication deadlocks');
    console.log('Group lock order passed: the added group waits until the listed groups are locked');
  }
  finally
  {
    await Promise.allSettled([writerA.end(), writerB.end(), closing.end()]);
  }
}
