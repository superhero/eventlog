import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// Consumer coordination with real connections (consumer-coordination.feature): several
// consumers, rollbacks, closed connections, and the order of events in one group. The observer
// is the superuser client, and sees only committed rows.
export async function validateCoordination(client, connectionUri)
{
  console.log('Coordination: consumers of real connections, rollbacks and group order');
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const options = { connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  const writers = [];
  const connect = async () =>
  {
    const writer = new pg.Client(options);
    writers.push(writer);
    await writer.connect();
    writer.pid = (await writer.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    writer.id = (await writer.query('CALL connections_identify (NULL);')).rows[0].connection_id;
    return writer;
  };
  const close = async writer =>
  {
    await writer.end();
    const deadline = Date.now() + 5000;
    while ((await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [writer.pid])).rowCount && Date.now() < deadline) await delay(25);
  };
  const register = (writer, group) => writer.query('CALL consumers_register_with_retry ($1, NULL);', [group]).then(result => result.rows[0].event_id);
  const consumers = async group => (await client.query("SELECT\n  consumer_id,\n  consumer_online,\n  consumer_offline\nFROM\n  consumers\nWHERE\n  consumer_group_name = $1\nORDER BY\n  consumer_online;", [group])).rows;
  const events = async root => (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = 'system consumer coordination'\n  AND root = $1;", [root])).rows[0].count;
  const subscription = { consumer_group_name: 'qa-co-subscribed', aggregate: 'qa-co-order', event: 'created', version: '1.0' };
  const subscribe = (writer, event, body = subscription) => writer.query("CALL log_insert_with_retry ('system consumer coordination', $1, $2, '1.0', $3::JSONB, NULL);", [body.consumer_group_name.trim().toLowerCase(), event, JSON.stringify(body)]).then(result => result.rows[0].event_id);
  const subscribed = async () => (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumer_groups\nWHERE\n  consumer_group_name = 'qa-co-subscribed';")).rows[0].count;
  // An advisory lock by default. The routes change row is a row lock, so null accepts any lock.
  const waitsForLock = async (writer, kind = 'advisory') =>
  {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline)
    {
      const { rows } = await client.query("SELECT\n  wait_event_type,\n  wait_event\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [writer.pid]);
      if (rows[0]?.wait_event_type === 'Lock' && (kind === null || rows[0]?.wait_event === kind)) return true;
      await delay(25);
    }
    return false;
  };
  try
  {
    // Two connections register in one group.
    {
      const [a, b] = [await connect(), await connect()];
      await register(a, 'qa-co-billing');
      await register(b, 'qa-co-billing');
      const rows = await consumers('qa-co-billing');
      assert.deepEqual(rows.map(row => row.consumer_id).sort(), [a.id, b.id].sort(), 'both connections are consumers of the group');
      assert.ok(rows.every(row => row.consumer_online && row.consumer_offline === null), 'both consumers are online, with SQL NULL consumer_offline');
    }
    // A rolled-back registration leaves nothing.
    {
      const a = await connect();
      await a.query('BEGIN');
      await register(a, 'qa-co-rollback');
      await a.query('ROLLBACK');
      assert.deepEqual(await consumers('qa-co-rollback'), [], 'no consumer is registered after the rollback');
      assert.equal(await events('qa-co-rollback'), 0, 'no coordination event remains after the rollback');
    }
    // A rolled-back unregistration leaves the consumer online.
    {
      const a = await connect();
      await register(a, 'qa-co-unregister');
      const [before] = await consumers('qa-co-unregister');
      await a.query('BEGIN');
      await a.query("CALL consumers_unregister_with_retry ('qa-co-unregister', NULL);");
      await a.query('ROLLBACK');
      assert.deepEqual(await consumers('qa-co-unregister'), [before], 'the consumer keeps its consumer_online and SQL NULL consumer_offline');
    }
    // A closed connection is not online, and stays recorded online until an assignment.
    {
      const a = await connect();
      await register(a, 'qa-co-closed');
      await close(a);
      const online = (await client.query("SELECT\n  consumers_is_online ('qa-co-closed', $1) AS online;", [a.id])).rows[0].online;
      assert.equal(online, false, 'consumers_is_online is false for a consumer whose connection closed');
      assert.equal((await consumers('qa-co-closed'))[0].consumer_offline, null, 'the consumer row has SQL NULL consumer_offline until an assignment records the close');
    }
    // A new connection is a new consumer, and gets the unconfirmed work of the closed one.
    {
      await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-co-work\",\"event\":\"created\",\"schema\":{}}'::JSONB);");
      await client.query("CALL log_insert ('system consumer coordination', 'qa-co-new', 'consumer group subscription registered', '1.0', '{\"consumer_group_name\":\"qa-co-new\",\"aggregate\":\"qa-co-work\",\"event\":\"created\",\"version\":\"1.0\"}'::JSONB);");
      const old = await connect();
      await register(old, 'qa-co-new');
      const work = (await old.query("CALL log_insert_and_queue_with_retry ('qa-co-work', '1', 'created', '1.0', '{}'::JSONB, NULL);")).rows[0].event_id;
      const holder = async () => (await client.query("SELECT\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-co-new'\n  AND event_id = $1;", [work])).rows[0].consumer_id;
      assert.equal(await holder(), old.id, 'the old consumer holds the unconfirmed work');
      await close(old);
      const fresh = await connect();
      await register(fresh, 'qa-co-new');
      const rows = await consumers('qa-co-new');
      assert.equal(rows.length, 2, 'the group has two consumers');
      assert.ok(rows.find(row => row.consumer_id === old.id).consumer_offline, 'the old consumer is offline');
      const closed = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = 'system connection'\n  AND event = 'connection closed'\n  AND event_body ->> 'connection_id' = $1;", [old.id])).rows[0].count;
      assert.equal(closed, 1, 'the registration records "connection closed" for the old consumer');
      const released = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = 'system consumer coordination'\n  AND event = 'event recovered'\n  AND event_body ->> 'event_id' = $1\n  AND event_body ->> 'consumer_id' = $2;", [work, old.id])).rows[0].count;
      assert.equal(released, 1, 'the unconfirmed work of the old consumer is recovered, so it waits again (RFC 0057)');
      assert.equal(await holder(), fresh.id, 'the unconfirmed work of the old consumer goes to the new consumer');
    }
    // A subscription and a contract that it matches, registered at once.
    {
      const [a, b] = [await connect(), await connect()];
      await a.query('BEGIN');
      await subscribe(a, 'consumer group subscription registered', { consumer_group_name: 'qa-co-route', aggregate: 'qa-co-routed', event: 'created', version: '1.0' });
      await b.query('BEGIN');
      const contract = b.query("CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-co-routed\",\"event\":\"created\",\"schema\":{}}'::JSONB, NULL);");
      contract.catch(() => undefined);
      assert.ok(await waitsForLock(b, null), 'the contract registration waits for the subscription');
      await a.query('COMMIT');
      await contract;
      await b.query('COMMIT');
      const routes = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumer_group_routes\nWHERE\n  consumer_group_name = 'qa-co-route'\n  AND aggregate = 'qa-co-routed'\n  AND event = 'created';")).rows[0].count;
      assert.equal(routes, 1, 'the route exists after both commit');
    }
    // A subscription change rolls back with its event.
    {
      const a = await connect();
      const before = await events('qa-co-subscribed');
      await a.query('BEGIN');
      await subscribe(a, 'consumer group subscription registered');
      await a.query('ROLLBACK');
      assert.equal(await subscribed(), 0, 'a rolled-back registration leaves the subscription absent');
      await subscribe(a, 'consumer group subscription registered');
      const committed = await events('qa-co-subscribed');
      await a.query('BEGIN');
      await subscribe(a, 'consumer group subscription removed');
      await a.query('ROLLBACK');
      assert.equal(await subscribed(), 1, 'a rolled-back removal leaves the subscription present');
      assert.equal(committed, before + 1, 'the rolled-back registration leaves no event');
      assert.equal(await events('qa-co-subscribed'), committed, 'the rolled-back removal leaves no event');
    }
    // Events of one group wait for each other. Events of other groups do not. Subscription
    // events also take the lock of the routes, so consumer events show the group lock alone.
    {
      const [a, b, c] = [await connect(), await connect(), await connect()];
      await a.query('BEGIN');
      const first = await register(a, 'qa-co-ordered');
      let done = false;
      const second = register(b, ' QA-CO-ORDERED ').then(id =>
      {
        done = true; return id;
      });
      second.catch(() => undefined);
      assert.ok(await waitsForLock(b), 'an event of the same group waits for the open transaction');
      assert.equal(done, false, 'the waiting event has not completed');
      await c.query('SET lock_timeout = 1000');
      await register(c, 'qa-co-unrelated');
      await a.query('COMMIT');
      const id = await second;
      assert.ok((await client.query("SELECT\n  $1::NUMERIC < $2::NUMERIC AS sorted;", [first, id])).rows[0].sorted, 'the waiting event sorts after the first event');
    }
    console.log('Coordination passed: consumers, rollbacks, closed connections, routes and group order');
  }
  finally
  {
    await Promise.allSettled(writers.map(writer => writer.end()));
  }
}
