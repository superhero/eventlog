import assert from 'node:assert/strict';
import pg from 'pg';
import { aggregatePartitions } from './aggregate-partitions.js';

const OTHERS = 1000;
const APPENDS = 12;

// RFC 0074: the appends of many sessions do not fill the lock table when the number of aggregates
// is large. The probe has 1,000 partitions of other aggregates and uses each free connection of
// the server. Each session appends idempotent events to its own aggregate, because the lock of an
// aggregate puts the appends of one aggregate in a sequence. The plan cache of a session makes its
// first generic plan at the sixth call, so all sessions reach it at about the same time.
// Before RFC 0074, about half of these appends failed with "out of shared memory".
export async function validateAggregateLocks(client, connectionUri)
{
  console.log('Aggregate locks: an append in each connection of the server, with 1,000 other aggregates');
  // Without triggers and contracts, 100 partitions in each transaction, for few locks.
  for (let first = 0; first < OTHERS; first += 100) await client.query(aggregatePartitions(Array.from({ length: 100 }, (_, n) => `qa-locks-other-${first + n}`)));
  const { rows: [{ slots, locks }] } = await client.query("SELECT\n  pg_catalog.current_setting('max_connections')::INTEGER AS slots,\n  pg_catalog.current_setting('max_locks_per_transaction')::INTEGER AS LOCKS;");
  assert.equal(locks, 64, 'the server has the default max_locks_per_transaction');
  for (let n = 0; n < slots; n++) await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'once'::TEXT, 'idempotent', TRUE, 'schema', '{\"type\":\"object\"}'::JSONB));", [`qa-locks-${n}`]);
  const sessions = [];
  try
  {
    let full = false;
    while (!full && sessions.length < slots)
    {
      const session = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 10_000, statement_timeout: 120_000 });
      session.on('error', () => undefined);
      try
      {
        await session.connect();
        sessions.push(session);
      }
      catch (error)
      {
        // 53300: no connection is free.
        if (error.code !== '53300') throw error;
        full = true;
      }
    }
    assert.ok(full, `the sessions use each connection: ${sessions.length} of ${slots}`);
    const errors = {};
    let appended = 0;
    await Promise.all(sessions.map(async (session, n) =>
    {
      for (let append = 0; append < APPENDS; append++)
      {
        try
        {
          await session.query("CALL log_insert_with_retry ($1, $2, 'once', '1.0', '{}'::JSONB, NULL);", [`qa-locks-${n}`, `r${append}`]);
          appended++;
        }
        catch (error)
        {
          const name = `${error.code} ${error.message}`;
          errors[name] = (errors[name] ?? 0) + 1;
        }
      }
    }));
    assert.deepEqual(errors, {}, `no append fails: ${appended} of ${sessions.length * APPENDS} appends in ${sessions.length} sessions`);
    console.log(`Aggregate locks passed: ${appended} appends in ${sessions.length} sessions at the same time`);
  }
  finally
  {
    await Promise.all(sessions.map(session => session.end().catch(() => undefined)));
  }
}
