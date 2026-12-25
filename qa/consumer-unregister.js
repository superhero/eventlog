import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// A consumer that unregisters hands its unconfirmed work to another online consumer of the
// group. The new consumer gets the same notification as for a publication, after commit.
// A consumer that another connection unregisters gets a notification object (RFC 0051).

// Polls the listening connection until the condition is true, for at most 3 seconds.
async function waitFor(listener, condition)
{
  const deadline = Date.now() + 3000;
  while (!condition() && Date.now() < deadline)
  {
    await listener.query('SELECT 1');
    await delay(25);
  }
}
export async function validateConsumerUnregister(client, connectionUri)
{
  console.log('Consumer unregister: unconfirmed work is reassigned and notified');
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-reassign'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
  await client.query("CALL log_insert ('system consumer coordination', 'qa-reassign', 'consumer group subscription registered', '1.0', '{\"consumer_group_name\":\"qa-reassign\",\"aggregate\":\"qa-reassign\",\"event\":\"created\",\"version\":\"1.0\"}'::JSONB);");
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const options = { connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  // Each consumer is its own connection, and its ID is the connection ID (ADR B05).
  const writer = new pg.Client(options);
  const leaving = new pg.Client(options);
  const staying = new pg.Client(options);
  const notices = [];
  staying.on('notification', notice => notices.push({ channel: notice.channel, payload: JSON.parse(notice.payload) }));
  try
  {
    await Promise.all([writer.connect(), leaving.connect(), staying.connect()]);
    const identify = async consumer => (await consumer.query('CALL connections_identify (NULL);')).rows[0];
    const { connection_id: leavingId } = await identify(leaving);
    const { connection_id: stayingId, channel } = await identify(staying);
    assert.ok(leavingId && stayingId && leavingId !== stayingId, 'each connection records itself on its first append, with its own ID');
    const register = consumer => consumer.query("CALL consumers_register_with_retry ('qa-reassign', NULL);");
    await register(leaving);
    const { event_id: published } = (await writer.query("CALL log_insert_and_queue_with_retry ('qa-reassign', '1', 'created', '1.0', '{\"order_id\":9}'::JSONB, NULL);")).rows[0];
    await staying.query(`LISTEN "${channel}"`);
    await register(staying);
    await leaving.query('BEGIN');
    await leaving.query("CALL consumers_unregister_with_retry ('qa-reassign', NULL);");
    await staying.query('SELECT 1');
    await delay(50);
    assert.equal(notices.length, 0, 'an uncommitted reassignment sends no notification');
    await leaving.query('COMMIT');
    const deadline = Date.now() + 3000;
    while (!notices.length && Date.now() < deadline)
    {
      await staying.query('SELECT 1');
      await delay(25);
    }
    assert.deepEqual(notices, [{ channel, payload: [published, 'qa-reassign', '1', 'created', '1.0', { order_id: 9 }, false, ['qa-reassign'], 1] }], 'the new consumer gets the full tuple of the reassigned event, as attempt 1: an unregistration is not a recovery');
    const row = (await client.query("SELECT\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  event_id = $1;", [published])).rows;
    assert.deepEqual(row, [{ consumer_id: stayingId }], 'the queue row belongs to the new consumer');
    await assert.rejects(leaving.query("CALL consumers_confirm_with_retry ('qa-reassign', $1, NULL);", [published]), { code: '55000' }, 'the leaving connection cannot confirm work that is now another consumer\'s');
    await staying.query("CALL consumers_unregister_with_retry ('qa-reassign', NULL);");
    const waiting = (await client.query("SELECT\n  consumer_id,\n  consumer_assigned_queued_event\nFROM\n  consumer_queues\nWHERE\n  event_id = $1;", [published])).rows;
    assert.deepEqual(waiting, [{ consumer_id: null, consumer_assigned_queued_event: null }], 'the last consumer releases its work, which waits again');
    // The consumer registers again and gets the waiting work. An administrator then
    // unregisters it from another connection. The consumer gets a JSON object after the
    // commit, and its own unregistration above sent none (RFC 0051).
    await register(staying);
    await waitFor(staying, () => notices.length >= 2);
    assert.equal(notices.length, 2, 'a consumer that unregisters itself gets no notification');
    assert.deepEqual(notices[1].payload.slice(0, 1), [published], 'the consumer that registers again gets the waiting work');
    const { connection_id: writerId } = await identify(writer);
    const { event_id: unregistered } = (await writer.query("CALL consumers_unregister_other_with_retry ('qa-reassign', $1, NULL);", [stayingId])).rows[0];
    await waitFor(staying, () => notices.length >= 3);
    assert.deepEqual(notices.slice(2), [{ channel, payload: { event: 'consumer unregistered', event_id: unregistered, consumer_group_name: 'qa-reassign', consumer_id: stayingId, connection_id: writerId } }], 'a consumer that another connection unregisters gets a notification object');
    await assert.rejects(staying.query("CALL consumers_confirm_with_retry ('qa-reassign', $1, NULL);", [published]), { code: '55000' }, 'the unregistered consumer cannot confirm its released work');
    // The consumer unregisters itself while an administrator unregisters it. The administrator
    // passes the first check, because the self unregistration is not committed, and waits for
    // the group lock. After the commit, consumers_unregister checks again and refuses, so the
    // log gets one "consumer unregistered" only.
    const byWriter = async () => Number((await client.query("SELECT\n  COUNT(*) AS n\nFROM\n  log\nWHERE\n  aggregate = 'system consumer coordination'\n  AND event = 'consumer unregistered'\n  AND event_body ->> 'consumer_id' = $1\n  AND connection_id = $2;", [stayingId, writerId])).rows[0].n);
    const before = await byWriter();
    await register(staying);
    const writerPid = (await writer.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    await staying.query('BEGIN');
    await staying.query("CALL consumers_unregister_with_retry ('qa-reassign', NULL);");
    const racing = writer.query("CALL consumers_unregister_other_with_retry ('qa-reassign', $1, NULL);", [stayingId]).then(() => null, error => error);
    const lockDeadline = Date.now() + 3000;
    let waited = false;
    while (!waited && Date.now() < lockDeadline)
    {
      waited = (await client.query("SELECT\n  wait_event_type = 'Lock' AS waits\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [writerPid])).rows[0]?.waits === true;
      if (!waited) await delay(10);
    }
    await staying.query('COMMIT');
    const raced = await racing;
    assert.ok(waited, 'the administrator waits for the group lock of the self unregistration');
    assert.equal(raced?.code, '55000', 'after the lock, the administrator finds the consumer offline and appends nothing');
    assert.equal(await byWriter(), before, 'the administrator appends no second "consumer unregistered"');
    // The check under the group lock needs the latest state, so another isolation level is
    // refused at once. The consumer unregisters itself in an open transaction, which holds
    // the group lock. A refused call does not wait for that lock. SET TRANSACTION must come
    // first in a transaction, so pgTAP cannot test it.
    await register(staying);
    await staying.query('BEGIN');
    try
    {
      await staying.query("CALL consumers_unregister_with_retry ('qa-reassign', NULL);");
      for (const level of ['REPEATABLE READ', 'SERIALIZABLE'])
      {
        await writer.query(`BEGIN ISOLATION LEVEL ${level}`);
        try
        {
          const started = Date.now();
          const refused = await writer.query("CALL consumers_unregister_other_with_retry ('qa-reassign', $1, NULL);", [stayingId]).then(() => null, error => error);
          assert.equal(refused?.code, '25000', `the administrator entry point refuses ${level}`);
          assert.ok(Date.now() - started < 1000, `the administrator entry point refuses ${level} at once, and does not wait for the group lock`);
        }
        finally
        {
          await writer.query('ROLLBACK');
        }
      }
    }
    finally
    {
      await staying.query('COMMIT');
    }
    // The consumer is offline now. The isolation check comes first, so the call gives 25000,
    // not the 55000 of the online check.
    await writer.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    try
    {
      await assert.rejects(writer.query("CALL consumers_unregister_other_with_retry ('qa-reassign', $1, NULL);", [stayingId]), { code: '25000' }, 'the administrator entry point refuses REPEATABLE READ before the online check');
    }
    finally
    {
      await writer.query('ROLLBACK');
    }
    console.log('Consumer unregister passed: reassignment after commit, with the publication tuple, release, the notification of an administrator unregister, the check under the group lock, and READ COMMITTED for an administrator unregister');
  }
  finally
  {
    await Promise.allSettled([writer.end(), leaving.end(), staying.end()]);
  }
}
