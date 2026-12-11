import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// Transaction boundaries and the advisory locks of the append (event-transactions.feature).
// Each writer is its own connection of a login with the writer and publisher roles. The
// observer is the superuser client: it sees only committed rows, and reads the lock waits.
export async function validateTransactions(client, connectionUri)
{
  console.log('Transactions: visibility, aggregate and group locks, and lock retries');
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const options = { connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  for (const [aggregate, event] of [['qa-tx-order', 'created'], ['qa-tx-order', 'amended'], ['qa-tx-payments', 'created'], ['qa-tx-registered', 'created']])
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', $2::TEXT, 'schema', '{\"type\":\"integer\"}'::JSONB));", [aggregate, event]);
  }
  const writers = [];
  const connect = async () =>
  {
    const writer = new pg.Client(options);
    writers.push(writer);
    await writer.connect();
    writer.pid = (await writer.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    return writer;
  };
  const append = (writer, aggregate, root, event, body) => writer.query('CALL log_insert_with_retry ($1, $2, $3, \'1.0\', $4::JSONB, NULL);', [aggregate, root, event, JSON.stringify(body)]).then(result => result.rows[0].event_id);
  const publish = (writer, aggregate, root, event, body) => writer.query('CALL log_insert_and_queue_with_retry ($1, $2, $3, \'1.0\', $4::JSONB, NULL);', [aggregate, root, event, JSON.stringify(body)]).then(result => result.rows[0].event_id);
  const visible = async root => (await client.query("SELECT\n  event_body\nFROM\n  log\nWHERE\n  root = $1\nORDER BY\n  event_id;", [root])).rows.map(row => row.event_body);
  const before = async (a, b) => (await client.query("SELECT\n  $1::UUID < $2::UUID AS sorted;", [a, b])).rows[0].sorted;
  // A pending call, and whether it has ended.
  const track = promise =>
  {
    const call = { done: false };
    call.result = promise.then(value =>
    {
      call.done = true; return value;
    }, error =>
    {
      call.done = true; throw error;
    });
    // A failed check ends the connection of a pending call. Its rejection is then handled here.
    call.result.catch(() => undefined);
    return call;
  };
  const waitsForLock = async writer =>
  {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline)
    {
      const { rows } = await client.query("SELECT\n  wait_event_type,\n  wait_event\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [writer.pid]);
      if (rows[0]?.wait_event_type === 'Lock' && rows[0]?.wait_event === 'advisory') return true;
      await delay(25);
    }
    return false;
  };
  try
  {
    // A successful append stays private until its transaction commits.
    {
      const a = await connect();
      await a.query('BEGIN');
      const id = await append(a, 'qa-tx-order', 'private', 'created', 1);
      assert.ok(id, 'the append in an open transaction returns an identifier');
      assert.equal((await client.query("SELECT\n  state\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [a.pid])).rows[0].state, 'idle in transaction', 'the transaction of writer A remains open');
      assert.deepEqual(await visible('private'), [], 'the observer cannot see the uncommitted event');
      await a.query('COMMIT');
      assert.equal((await client.query("SELECT\n  event_body\nFROM\n  log\nWHERE\n  event_id = $1;", [id])).rows[0]?.event_body, 1, 'after the commit, the observer reads the event under the returned identifier');
    }
    // A COMMIT after a failure rolls back.
    for (const [name, call] of [['log_insert_with_retry', append], ['log_insert_and_queue_with_retry', publish]])
    {
      const a = await connect();
      const root = `commit-after-${name}`;
      await a.query('BEGIN');
      await append(a, 'qa-tx-order', root, 'created', 1);
      await assert.rejects(call(a, 'qa-tx-order', root, 'created', 'invalid'), /invalid contract/u, `${name} raises the validation error`);
      const ended = await a.query('COMMIT');
      assert.equal(ended.command, 'ROLLBACK', `a COMMIT after the failure of ${name} rolls back`);
      assert.deepEqual(await visible(root), [], `the earlier event is not stored after the failure of ${name}`);
    }
    // Appends to one aggregate wait for a preceding transaction, also for another event.
    for (const event of ['created', 'amended'])
    {
      const root = `wait-${event}`;
      const [a, b] = [await connect(), await connect()];
      await a.query('BEGIN');
      const first = await append(a, 'qa-tx-order', root, 'created', 1);
      const second = track(append(b, 'qa-tx-order', root, event, 2));
      assert.ok(await waitsForLock(b), `writer B waits for the advisory lock of writer A (${event})`);
      assert.equal(second.done, false, `writer B has not completed its append (${event})`);
      assert.deepEqual(await visible(root), [], `the observer sees neither uncommitted event (${event})`);
      await a.query('COMMIT');
      const id = await second.result;
      assert.deepEqual(await visible(root), [1, 2], `both events are visible after the commit (${event})`);
      assert.ok(await before(first, id), `the event of writer A sorts before the event of writer B (${event})`);
    }
    // A transaction holds the aggregate lock across its appends.
    {
      const [a, b] = [await connect(), await connect()];
      await a.query('BEGIN');
      await append(a, 'qa-tx-order', 'held', 'created', 1);
      const third = track(append(b, 'qa-tx-order', 'held', 'created', 3));
      assert.ok(await waitsForLock(b), 'writer B waits for the lock of writer A');
      await append(a, 'qa-tx-order', 'held', 'amended', 2);
      assert.equal(third.done, false, 'the second append of writer A succeeds, and writer B still waits');
      await a.query('COMMIT');
      await third.result;
      assert.deepEqual(await visible('held'), [1, 2, 3], 'the event identifiers sort in payload order 1, 2, 3');
    }
    // A rollback releases the aggregate lock.
    {
      const [a, b] = [await connect(), await connect()];
      await a.query('BEGIN');
      await append(a, 'qa-tx-order', 'released', 'created', 1);
      const second = track(append(b, 'qa-tx-order', 'released', 'created', 2));
      assert.ok(await waitsForLock(b), 'writer B waits before the rollback');
      await a.query('ROLLBACK');
      await second.result;
      assert.deepEqual(await visible('released'), [2], 'after the rollback, only the event of writer B is visible');
    }
    // Another aggregate does not wait.
    {
      const [a, b] = [await connect(), await connect()];
      await a.query('BEGIN');
      await append(a, 'qa-tx-order', 'other', 'created', 1);
      await append(b, 'qa-tx-payments', 'other', 'created', 2);
      assert.deepEqual(await visible('other'), [2], 'the payments event commits while the orders transaction is open, and the orders event is not visible');
      await a.query('COMMIT');
      assert.equal((await visible('other')).length, 2, 'both events are visible after the commit');
    }
    // A rejected standalone append releases its lock.
    {
      const [a, b] = [await connect(), await connect()];
      await assert.rejects(append(a, 'qa-tx-order', 'rejected', 'created', 'invalid'), /invalid contract/u, 'writer A raises the validation error');
      await b.query('SET lock_timeout = 1000');
      await append(b, 'qa-tx-order', 'rejected', 'created', 2);
      assert.deepEqual(await visible('rejected'), [2], 'writer B appends without waiting, and only its event is stored');
    }
    // A closed connection releases its lock.
    {
      const [a, b] = [await connect(), await connect()];
      await a.query('BEGIN');
      await append(a, 'qa-tx-order', 'disconnected', 'created', 1);
      const second = track(append(b, 'qa-tx-order', 'disconnected', 'created', 2));
      assert.ok(await waitsForLock(b), 'writer B waits before the disconnect');
      await a.end();
      await second.result;
      assert.deepEqual(await visible('disconnected'), [2], 'after the disconnect, only the event of writer B is stored');
    }
    // Coordination events lock their group, by its normalized name.
    {
      const [a, b] = [await connect(), await connect()];
      const register = (writer, group) => writer.query('CALL consumers_register_with_retry ($1, NULL);', [group]).then(result => result.rows[0].event_id);
      await a.query('BEGIN');
      const first = await register(a, 'qa-tx-billing');
      const second = track(register(b, ' QA-TX-Billing '));
      assert.ok(await waitsForLock(b), 'a registration in the same group waits for the open transaction');
      await a.query('COMMIT');
      assert.ok(await before(first, await second.result), 'the event of writer A sorts before the event of writer B');
      const [c, d] = [await connect(), await connect()];
      await c.query('BEGIN');
      await register(c, 'qa-tx-billing');
      await d.query('SET lock_timeout = 1000');
      await register(d, 'qa-tx-shipping');
      await c.query('COMMIT');
    }
    // The consumer entry points retry a lock timeout three times before they raise it.
    for (const call of ["CALL consumers_register_with_retry ('qa-tx-locked', NULL);", "CALL consumers_confirm_with_retry ('qa-tx-locked', '00000000-0000-0000-0000-000000000000', NULL);", "CALL consumers_unregister_with_retry ('qa-tx-locked', NULL);"])
    {
      const a = await connect();
      await a.query('SET lock_timeout = 100');
      await client.query("BEGIN;");
      try
      {
        await client.query("SELECT\n  pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('eventlog:consumer-group'), pg_catalog.hashtext('qa-tx-locked'));");
        const started = performance.now();
        await assert.rejects(a.query(call), error => error.code === '55P03', `${call} raises a lock timeout`);
        assert.ok(performance.now() - started >= 300, `${call} waits for the lock three times`);
      }
      finally
      {
        await client.query("ROLLBACK;");
      }
    }
    // Registrations of one normalized key take their versions in lock order.
    {
      const [a, b] = [await connect(), await connect()];
      const register = (writer, aggregate, event) => writer.query("CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', $2::TEXT, 'change', 'major', 'schema', '{\"type\":\"string\"}'::JSONB), NULL);", [aggregate, event]);
      const original = async () => (await client.query("SELECT\n  pg_catalog.to_jsonb (contract.*) AS row\nFROM\n  contract\nWHERE\n  aggregate = 'qa-tx-registered'\n  AND event = 'created'\n  AND version = '1.0';")).rows[0].row;
      const kept = await original();
      await a.query('BEGIN');
      const first = (await register(a, 'qa-tx-registered', 'created')).rows[0].event_id;
      const second = track(register(b, ' QA-TX-REGISTERED ', ' CREATED '));
      assert.ok(await waitsForLock(b), 'the second registration waits for the first');
      await a.query('COMMIT');
      const later = (await second.result).rows[0].event_id;
      const versions = (await client.query("SELECT\n  pg_catalog.array_agg(event_body ->> 'version' ORDER BY array_position($1::UUID[], event_id)) AS versions\nFROM\n  log\nWHERE\n  event_id = ANY ($1::UUID[]);", [[first, later]])).rows[0].versions;
      assert.deepEqual(versions, ['2.0', '3.0'], 'the registration that takes the lock first gets 2.0, and the waiting one gets 3.0');
      assert.deepEqual(await original(), kept, 'the row for version 1.0 remains unchanged');
      const { rows } = await client.query("SELECT\n  version\nFROM\n  contract\nWHERE\n  aggregate = 'qa-tx-registered'\n  AND event = 'created'\nORDER BY\n  version;");
      assert.deepEqual(rows.map(row => row.version), ['1.0', '2.0', '3.0'], 'the concurrent registrations allocate 2.0 and 3.0 under the normalized key, without a duplicate');
    }
    console.log('Transactions passed: visibility, lock waits, releases and retries');
  }
  finally
  {
    await Promise.allSettled(writers.map(writer => writer.end()));
  }
}
