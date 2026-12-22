import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// RFC 0036, DL1: a closure found in one group must not dead-letter work in another group.
// The dead letter locks that group out of name order, so the publication waits for a writer
// that holds it, and can deadlock with it. Writer B holds group a with a plain advisory
// lock, so the test needs no real deadlock: writer A must not wait for it.
export async function validateDeadLetterLock(client, connectionUri)
{
  console.log('Dead-letter lock: a closure dead-letters work only in the group that found it');
  for (const [aggregate, group] of [['qa-dl-x', 'qa-dl-a'], ['qa-dl-z', 'qa-dl-z']])
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [aggregate]);
    await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $2::TEXT, 'event', 'created'::TEXT, 'version', '1.0'));", [group, aggregate]);
  }
  const options = { connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 30_000 };
  const writerA = new pg.Client(options);
  const writerB = new pg.Client(options);
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const closing = new pg.Client({ ...options, connectionString: uri.toString() });
  const handler = new pg.Client({ ...options, connectionString: uri.toString() });
  const publish = (writer, aggregate) => writer.query("CALL log_insert_and_queue ($1, '1', 'created', '1.0', '{}'::JSONB, NULL);", [aggregate]);
  const deadLetters = async () => (await client.query("SELECT\n  1\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-dl-a'\n  AND consumer_dead_lettered_queued_event IS NOT NULL;")).rowCount;
  try
  {
    await Promise.all([writerA.connect(), writerB.connect(), closing.connect()]);
    // A consumer in groups a and z confirms work in a, and its connection closes.
    const closingPid = (await closing.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    await closing.query("CALL consumers_register_with_retry ('qa-dl-a', NULL);");
    await closing.query("CALL consumers_register_with_retry ('qa-dl-z', NULL);");
    const confirmed = (await publish(writerA, 'qa-dl-x')).rows[0].event_id;
    await closing.query("CALL consumers_confirm_with_retry ('qa-dl-a', $1::NUMERIC, NULL);", [confirmed]);
    await closing.end();
    const deadline = Date.now() + 5000;
    while ((await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [closingPid])).rowCount && Date.now() < deadline) await delay(25);

    // Writer B holds group a. Writer A publishes for group z only, and finds the closure.
    await writerB.query('BEGIN');
    await writerB.query("SELECT\n  pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('eventlog:consumer-group'), pg_catalog.hashtext('qa-dl-a'));");
    await writerA.query("SET statement_timeout = '3s';");
    const error = await publish(writerA, 'qa-dl-z').then(() => null, failure => failure);
    await writerB.query('ROLLBACK');
    assert.equal(error?.code, undefined, 'writer A does not wait for group a');
    assert.equal(await deadLetters(), 0, 'the closure found in group z does not dead-letter work in group a');

    // The next assignment in group a dead-letters its work.
    await publish(writerA, 'qa-dl-x');
    assert.equal(await deadLetters(), 1, 'the next assignment in group a dead-letters its work');

    // The group's service handles the dead letter on its own connection, so the replay-order
    // rule of "dead letter handled" sees events from more than one session (RFC 0029).
    await handler.connect();
    await handler.query("CALL consumers_register_with_retry ('qa-dl-a', NULL);");
    await handler.query("CALL consumers_handle_dead_letter_with_retry ('qa-dl-a', $1::NUMERIC, NULL);", [confirmed]);
    const open = await client.query("SELECT\n  1\nFROM\n  consumer_queue_read_dead_letters (group_filter => 'qa-dl-a');");
    assert.equal(open.rowCount, 0, 'a handled dead letter leaves the dead-letter list');
    await handler.query("CALL consumers_unregister_with_retry ('qa-dl-a', NULL);");
    console.log('Dead-letter lock passed: each group dead-letters its own work');
  }
  finally
  {
    await Promise.allSettled([writerA.end(), writerB.end(), closing.end(), handler.end()]);
  }
}

// RFC 0036, DL4: under REPEATABLE READ, the publication reads the queue as it was before a
// finalization that committed while it waited. It must fail and be retried, not dead-letter
// finalized work (ADR C02).
export async function validateDeadLetterSnapshot(client, connectionUri)
{
  console.log('Dead-letter snapshot: an old snapshot does not dead-letter finalized work');
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-dl-rr'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
  await client.query("CALL log_insert ('system consumer coordination', 'qa-dl-rr', 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-dl-rr'::TEXT, 'aggregate', 'qa-dl-rr'::TEXT, 'event', 'created'::TEXT, 'version', '1.0'::TEXT));");
  const options = { connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 30_000 };
  const writer = new pg.Client(options);
  const late = new pg.Client(options);
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const closing = new pg.Client({ ...options, connectionString: uri.toString() });
  const publish = connection => connection.query("CALL log_insert_and_queue ('qa-dl-rr', '1', 'created', '1.0', '{}'::JSONB, NULL);");
  try
  {
    await Promise.all([writer.connect(), late.connect(), closing.connect()]);
    const closingPid = (await closing.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    await closing.query("CALL consumers_register_with_retry ('qa-dl-rr', NULL);");
    const consumerId = (await client.query("SELECT\n  consumer_id\nFROM\n  consumers\nWHERE\n  consumer_group_name = 'qa-dl-rr';")).rows[0].consumer_id;
    const eventId = (await publish(writer)).rows[0].event_id;
    await closing.query("CALL consumers_confirm_with_retry ('qa-dl-rr', $1::NUMERIC, NULL);", [eventId]);

    // The late publisher takes its snapshot. Then the consumer finalizes and its connection closes.
    await late.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await late.query('SELECT 1');
    await closing.query("CALL log_insert_with_retry ('system consumer coordination', 'qa-dl-rr', 'event finalized', '1.0', jsonb_build_object('event_id', $1::TEXT, 'consumer_group_name', 'qa-dl-rr'::TEXT, 'consumer_id', $2::TEXT), NULL);", [eventId, consumerId]);
    await closing.end();
    const deadline = Date.now() + 5000;
    while ((await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [closingPid])).rowCount && Date.now() < deadline) await delay(25);

    const error = await publish(late).then(() => null, failure => failure);
    await late.query('ROLLBACK');
    console.log(`Dead-letter snapshot: the old snapshot gave ${error ? `${error.code} ${error.message}` : 'no error'}`);
    const dead = await client.query("SELECT\n  1\nFROM\n  consumer_queues\nWHERE\n  event_id = $1\n  AND consumer_dead_lettered_queued_event IS NOT NULL;", [eventId]);
    assert.equal(dead.rowCount, 0, 'finalized work is never a dead letter');
    assert.equal(error?.code, '40001', 'the publication with an old snapshot fails with a serialization failure');
    await publish(late);
    console.log('Dead-letter snapshot passed: the retry publishes, and finalized work stays finalized');
  }
  finally
  {
    await Promise.allSettled([writer.end(), late.end(), closing.end()]);
  }
}
