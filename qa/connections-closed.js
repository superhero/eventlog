import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// The closed-connection check reads live connections, so these cases need real connections
// (RFC 0026): a connection that started after the checking transaction first read the
// statistics, two groups that find one closed connection at once, and a real close.
export async function validateConnectionsClosed(client, connectionUri)
{
  console.log('Connections closed: fresh statistics, concurrent closure, a real close, an unconfirmed dead letter, a closure under REPEATABLE READ, the connection watcher and a cancel of the watcher');
  // The last group has NO_RECOVERY, so a real closure makes its unconfirmed work a dead letter
  // (RFC 0057). The replay order probe then checks such a dead letter.
  for (const [aggregate, mode] of [['qa-closed-snapshot', null], ['qa-closed-one', null], ['qa-closed-two', null], ['qa-closed-no-recovery', 'NO_RECOVERY'], ['qa-closed-rr-one', null], ['qa-closed-rr-two', null], ['qa-closed-watched', null]])
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [aggregate]);
    await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $1::TEXT, 'event', 'created'::TEXT, 'version', '1.0') || CASE WHEN $2::TEXT IS NULL THEN\n    '{}'::JSONB\n  ELSE\n    jsonb_build_object('recovery_mode', $2::TEXT)\n  END);", [aggregate, mode]);
  }
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const options = { connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  const writerA = new pg.Client(options);
  const writerB = new pg.Client(options);
  const late = new pg.Client(options);
  const closing = new pg.Client(options);
  const closingLater = new pg.Client(options);
  const closingUnconfirmed = new pg.Client(options);
  const closingRepeatable = new pg.Client(options);
  const repeatable = new pg.Client(options);
  const watchedClosing = new pg.Client(options);
  const watchedStaying = new pg.Client(options);
  // The integration run pauses the connection watcher, so cases 8 to 15 decide when a closure is
  // found. Cases 14 and 15 run the watcher as the owner.
  const runner = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 5000 });
  const publish = (writer, aggregate) => writer.query("CALL log_insert_and_queue_with_retry ($1, '1', 'created', '1.0', '{}'::JSONB, NULL);", [aggregate]);
  const closures = async id => (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = 'system connection'\n  AND event = 'connection closed'\n  AND event_body ->> 'connection_id' = $1;", [id])).rows[0].count;
  const owner = async (group, event) => (await client.query("SELECT\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = $1\n  AND event_id = $2;", [group, event])).rows[0]?.consumer_id ?? null;
  try
  {
    await Promise.all([writerA.connect(), writerB.connect(), closing.connect(), closingLater.connect()]);
    const id = async connection => (await connection.query('CALL connections_identify (NULL);')).rows[0].connection_id;
    await id(writerA);
    await id(writerB);

    // 8: the writer reads the statistics, then a new connection registers as a consumer.
    await writerA.query('BEGIN');
    await writerA.query("SELECT\n  COUNT(*)\nFROM\n  pg_catalog.pg_stat_activity;");
    await late.connect();
    const lateId = await id(late);
    await late.query("CALL consumers_register_with_retry ('qa-closed-snapshot', NULL);");
    const { event_id: snapshotEvent } = (await publish(writerA, 'qa-closed-snapshot')).rows[0];
    await writerA.query('COMMIT');
    assert.equal(await closures(lateId), 0, 'a connection that started after the statistics were first read is not closed');
    assert.equal(await owner('qa-closed-snapshot', snapshotEvent), lateId, 'that connection gets the event');

    // 9 and 10: a real connection in two groups closes, with work in the second group.
    const closingId = await id(closing);
    const closingPid = (await closing.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    await closing.query("CALL consumers_register_with_retry ('qa-closed-one', NULL);");
    await closing.query("CALL consumers_register_with_retry ('qa-closed-two', NULL);");
    const { event_id: stuck } = (await publish(writerA, 'qa-closed-two')).rows[0];
    assert.equal(await owner('qa-closed-two', stuck), closingId);
    const gone = async (connection, pid) =>
    {
      await connection.end();
      const deadline = Date.now() + 5000;
      while ((await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [pid])).rowCount && Date.now() < deadline) await delay(25);
    };
    await gone(closing, closingPid);
    // Writer A finds the closure in group one, and assigns in group two too, where the
    // connection holds work (RFC 0027). It holds group two's lock until it commits.
    await writerA.query('BEGIN');
    await publish(writerA, 'qa-closed-one');
    const pending = publish(writerB, 'qa-closed-two').then(() => 'done');
    assert.equal(await Promise.race([pending, delay(300).then(() => 'waiting')]), 'waiting', 'a writer in the other group waits for the transaction that assigns there');
    await writerA.query('COMMIT');
    await pending;
    assert.equal(await closures(closingId), 1, 'two groups that find one closed connection record it once');
    assert.equal(await owner('qa-closed-two', stuck), null, 'the closure releases the work of the real closed connection in its other group at once');
    const offline = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumers\nWHERE\n  consumer_id = $1\n  AND consumer_offline IS NULL;", [closingId])).rows[0].count;
    assert.equal(offline, 0, 'the closed connection is offline in both groups');

    // 11: the other group is busy, so the closing transaction skips it and does not wait.
    const laterId = await id(closingLater);
    const laterPid = (await closingLater.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    await closingLater.query("CALL consumers_register_with_retry ('qa-closed-one', NULL);");
    await closingLater.query("CALL consumers_register_with_retry ('qa-closed-two', NULL);");
    const held = (await client.query("SELECT\n  event_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-closed-two'\n  AND consumer_id = $1\n  AND consumer_confirmed_queued_event IS NULL;", [laterId])).rows[0].event_id;
    await writerB.query('BEGIN');
    await publish(writerB, 'qa-closed-two');
    await gone(closingLater, laterPid);
    const started = Date.now();
    await publish(writerA, 'qa-closed-one');
    assert.ok(Date.now() - started < 2000, 'the closing transaction does not wait for a busy group');
    assert.equal(await closures(laterId), 1);
    assert.equal(await owner('qa-closed-two', held), laterId, 'a busy group is skipped, and keeps the work');
    await writerB.query('COMMIT');
    await publish(writerB, 'qa-closed-two');
    assert.equal(await owner('qa-closed-two', held), null, 'the next assignment in the skipped group releases the work');

    // 12: NO_RECOVERY makes the unconfirmed work of a real closed connection a dead letter.
    await closingUnconfirmed.connect();
    const unconfirmedId = await id(closingUnconfirmed);
    const unconfirmedPid = (await closingUnconfirmed.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    await closingUnconfirmed.query("CALL consumers_register_with_retry ('qa-closed-no-recovery', NULL);");
    const { event_id: unconfirmed } = (await publish(writerA, 'qa-closed-no-recovery')).rows[0];
    assert.equal(await owner('qa-closed-no-recovery', unconfirmed), unconfirmedId);
    await gone(closingUnconfirmed, unconfirmedPid);
    await publish(writerA, 'qa-closed-no-recovery');
    const dead = (await client.query("SELECT\n  consumer_id,\n  consumer_confirmed_queued_event,\n  consumer_dead_lettered_queued_event\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-closed-no-recovery'\n  AND event_id = $1;", [unconfirmed])).rows[0];
    assert.equal(dead.consumer_id, unconfirmedId, 'the dead letter keeps its consumer');
    assert.equal(dead.consumer_confirmed_queued_event, null, 'the dead letter was not confirmed');
    assert.notEqual(dead.consumer_dead_lettered_queued_event, null, 'NO_RECOVERY makes unconfirmed work of a closed connection a dead letter');

    // 13: under REPEATABLE READ, the snapshot is from before the closure lock, so it does not see
    // a closure that another group committed after it. The second record then fails with 40001,
    // not with the unique violation of connections_closed (ADR C02, RFC 0057 review W2).
    await Promise.all([closingRepeatable.connect(), repeatable.connect()]);
    const repeatableId = await id(closingRepeatable);
    const repeatablePid = (await closingRepeatable.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    await id(repeatable);
    await closingRepeatable.query("CALL consumers_register_with_retry ('qa-closed-rr-one', NULL);");
    await closingRepeatable.query("CALL consumers_register_with_retry ('qa-closed-rr-two', NULL);");
    await gone(closingRepeatable, repeatablePid);
    await repeatable.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await repeatable.query('SELECT 1');
    await publish(writerA, 'qa-closed-rr-two');
    assert.equal(await closures(repeatableId), 1, 'the other group records the closure');
    const raced = await publish(repeatable, 'qa-closed-rr-one').then(() => null, failure => failure);
    await repeatable.query('ROLLBACK');
    console.log(`Connections closed: the old snapshot gave ${raced ? `${raced.code} ${raced.message}` : 'no error'}`);
    assert.equal(raced?.code, '40001', 'a closure that an old snapshot does not see fails with a serialization failure');
    await publish(repeatable, 'qa-closed-rr-one');
    assert.equal(await closures(repeatableId), 1, 'the retry sees the closure, and does not record it again');

    // 14: the connection watcher finds a real closure in a quiet group, and the work goes to the
    // other consumer without a new event or registration (RFC 0057, question 7). The job stays
    // paused, so a run of 4 seconds here decides when, and it shows the length of a run.
    await Promise.all([watchedClosing.connect(), watchedStaying.connect(), runner.connect()]);
    const watchedId = await id(watchedClosing);
    const watchedPid = (await watchedClosing.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    const stayingId = await id(watchedStaying);
    await watchedClosing.query("CALL consumers_register_with_retry ('qa-closed-watched', NULL);");
    const { event_id: watchedEvent } = (await publish(writerA, 'qa-closed-watched')).rows[0];
    assert.equal(await owner('qa-closed-watched', watchedEvent), watchedId);
    await watchedStaying.query("CALL consumers_register_with_retry ('qa-closed-watched', NULL);");
    assert.equal(await owner('qa-closed-watched', watchedEvent), watchedId, 'a registration does not take assigned work');
    const runStarted = performance.now();
    const run = runner.query("CALL connections_watch (every => '1 second', run_for => '4 seconds');").then(() => performance.now() - runStarted);
    await delay(500);
    await gone(watchedClosing, watchedPid);
    const closedAt = performance.now();
    const deadline = Date.now() + 3_000;
    while (await owner('qa-closed-watched', watchedEvent) !== stayingId && Date.now() < deadline) await delay(50);
    const found = performance.now() - closedAt;
    assert.equal(await owner('qa-closed-watched', watchedEvent), stayingId, `the connection watcher recovers the work of a closed consumer in a quiet group within about one interval, and assigns it to the online consumer (${found.toFixed(0)} ms)`);
    const lasted = await run;
    console.log(`Connections closed: the watcher found the closure in ${found.toFixed(0)} ms, and its run of 4 seconds lasted ${lasted.toFixed(0)} ms`);
    assert.ok(lasted >= 4000 && lasted < 5500, `a run of the watcher lasts the time that it is given: ${lasted.toFixed(0)} ms for 4 seconds`);
    assert.equal(await closures(watchedId), 1, 'the watcher records the closure once');

    // 15: a cancel leaves no lock of the watcher in its session (RFC 0057, reviews L1 and L2).
    // The run holds a transaction lock, so the abort of the cancel releases it. The first
    // timeout comes in the second sleep. Shorter timeouts then come at other statements of the
    // run, such as the scan, and a lock on the run rows holds the run in its delete. A kept lock would make each later run return at once
    // until this session ends.
    const runnerPid = (await runner.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    const watcherLocks = async () => (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS count\nFROM\n  pg_catalog.pg_locks AS l\nWHERE\n  l.pid = $1\n  AND l.locktype = 'advisory'\n  AND l.classid = pg_catalog.hashtext('eventlog:connection-watcher')::OID\n  AND l.objid = 0\n  AND l.objsubid = 2;", [runnerPid])).rows[0].count;
    const cancel = async (timeout, every) =>
    {
      await runner.query(`SET statement_timeout = '${timeout}ms';`);
      const failure = await runner.query(`CALL connections_watch (every => '${every}', run_for => '10 seconds');`).then(() => null, error => error);
      await runner.query('RESET statement_timeout;');
      return failure;
    };
    const canceled = await cancel(1500, '1 second');
    assert.equal(canceled?.code, '57014', `a statement timeout cancels the run of the watcher: ${canceled ? `${canceled.code} ${canceled.message}` : 'no error'}`);
    assert.match(canceled.where ?? '', /pg_sleep/, `the cancel comes in the sleep: ${canceled.where}`);
    assert.equal(await watcherLocks(), 0, 'a cancel during the sleep of the watcher leaves no advisory lock in its session');
    const places = new Set();
    for (const timeout of [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144])
    {
      const failure = await cancel(timeout, '100 milliseconds');
      assert.equal(failure?.code, '57014', `a timeout of ${timeout} ms cancels the run of the watcher: ${failure ? `${failure.code} ${failure.message}` : 'no error'}`);
      places.add(/connections_watch\(interval,interval\) (line \d+ at [^\n]+)/.exec(failure.where ?? '')?.[1] ?? 'no line');
      assert.equal(await watcherLocks(), 0, `a cancel after ${timeout} ms leaves no advisory lock in the session of the watcher`);
    }
    // A cancel in the block of the delete: the run waits there for a lock on the run rows.
    await client.query("BEGIN;");
    let deleting;
    try
    {
      await client.query("LOCK TABLE cron.job_run_details IN ACCESS EXCLUSIVE MODE;");
      deleting = await cancel(300, '1 second');
    }
    finally
    {
      // The lock stops pg_cron from writing run rows of each job, so it never stays after an error.
      await client.query("ROLLBACK;");
    }
    assert.equal(deleting?.code, '57014', `a timeout cancels the delete of the watcher: ${deleting ? `${deleting.code} ${deleting.message}` : 'no error'}`);
    assert.match(deleting.where ?? '', /DELETE FROM cron\.job_run_details/, `the cancel comes in the delete: ${deleting.where}`);
    places.add(/connections_watch\(interval,interval\) (line \d+ at [^\n]+)/.exec(deleting.where ?? '')?.[1] ?? 'no line');
    assert.equal(await watcherLocks(), 0, 'a cancel in the delete of the watcher leaves no advisory lock in its session');
    console.log(`Connections closed: the cancels came at ${[...places].join('; ')}, and left no lock`);
    console.log('Connections closed passed: fresh statistics, one closure across groups, release in other groups, busy group skipped, unconfirmed dead letter, 40001 under REPEATABLE READ, the connection watcher, no lock after a cancel');
  }
  finally
  {
    await Promise.allSettled([writerA.end(), writerB.end(), late.end(), closing.end(), closingLater.end(), closingUnconfirmed.end(), closingRepeatable.end(), repeatable.end(), watchedClosing.end(), watchedStaying.end(), runner.end()]);
  }
}
