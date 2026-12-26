import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// RFC 0069: the limits need real concurrent transactions. Each case ends with a sweep of the
// committed events of its group: the group lock gives them their order, so the sweep sees each
// state that committed, not only the states that a poll meets.
export async function validateBackpressureLimits(client, connectionUri)
{
  console.log('Backpressure limits: races for a slot, a refused confirmation, a crash, an old snapshot, many consumers, and a pace');
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const open = [];
  const connect = async () =>
  {
    const connection = new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000 });
    // The crash case ends a backend on purpose.
    connection.on('error', () =>
    {});
    open.push(connection);
    await connection.connect();
    return connection;
  };
  const text = 'system consumer coordination';
  const append = (event, group, body) => client.query("CALL log_insert_with_retry ($1, $2, $3, '1.0', $4::JSONB, NULL);", [text, group, event, JSON.stringify({ consumer_group_name: group, ...body })]);
  const groupWith = async (group, limits, recovery = {}) =>
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [group]);
    await append('consumer group subscription registered', group, { aggregate: group, event: 'created', version: '1.0', ...recovery });
    if (limits) await append('consumer group limited', group, limits);
  };
  // A consumer with a handler listens before it registers, because the registration can assign work.
  const consumer = async (group, handler = null) =>
  {
    const connection = await connect();
    const { connection_id: id, channel } = (await connection.query('CALL connections_identify (NULL);')).rows[0];
    const self = { connection, id, channel };
    if (handler)
    {
      connection.on('notification', notice => handler(self, JSON.parse(notice.payload)[0]));
      await connection.query(`LISTEN ${pg.escapeIdentifier(channel)};`);
    }
    await connection.query('CALL consumers_register_with_retry ($1, NULL);', [group]);
    return self;
  };
  const idOf = result => result.rows[0].event_id;
  const publish = (connection, group) => connection.query("CALL log_insert_and_queue_with_retry ($1, '1', 'created', '1.0', '{}'::JSONB, NULL);", [group]).then(idOf);
  const confirm = ({ connection }, group, event) => connection.query('CALL consumers_confirm_with_retry ($1, $2, NULL);', [group, event]).then(() => 'ok', error => error.code);
  const finalize = ({ connection }, group, event) => connection.query('CALL consumers_finalize_with_retry ($1, $2, NULL);', [group, event]).then(() => 'ok', error => error.code);
  const owner = async (group, event) => (await client.query("SELECT\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = $1\n  AND event_id = $2;", [group, event])).rows[0]?.consumer_id ?? null;
  const pidOf = async connection => (await connection.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
  // Waits until a call of the connection waits for a lock, so the two transactions race.
  const blocked = async pid =>
  {
    for (const until = Date.now() + 5000; Date.now() < until; await delay(10))
    {
      if ((await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_locks\nWHERE\n  pid = $1\n  AND locktype = 'advisory'\n  AND NOT granted;", [pid])).rowCount) return;
    }
    assert.fail('the second transaction does not wait for the first');
  };
  const until = async (test, message, milliseconds = 20_000) =>
  {
    for (const end = Date.now() + milliseconds; Date.now() < end; await delay(20)) if (await test()) return;
    assert.fail(message);
  };
  // Goes through the committed events of the group, and gives the largest count of each state after
  // any event, for one consumer and for the group.
  const sweep = async group =>
  {
    const events = (await client.query(`SELECT
  e.event,
  e.event_body ->> 'event_id' AS item,
  COALESCE
  (
    e.event_body ->> 'consumer_id', e.event_body -> 'consumer_ids' ->>
    (
      pg_catalog.array_position
      (
        ARRAY
        (
          SELECT
            pg_catalog.jsonb_array_elements_text(e.event_body -> 'consumer_group_names')
        ), $1::TEXT
      ) - 1
    )
  ) AS consumer
FROM
  log AS e
WHERE
  e.aggregate = 'system consumer coordination'
  AND e.event IN ('event queued', 'event assigned', 'event confirmed', 'event finalized', 'event released', 'event recovered', 'event dead-lettered')
  AND (e.event_body ->> 'consumer_group_name' = $1 OR e.event_body -> 'consumer_group_names' ? $1)
ORDER BY
  e.event_id;`, [group])).rows;
    const held = new Map();
    const most = { consumer_unconfirmed: 0, consumer_ongoing: 0, consumer_unfinished: 0, group_unconfirmed: 0, group_ongoing: 0, group_unfinished: 0 };
    const counts = {};
    for (const { event, item, consumer: id } of events)
    {
      counts[event] = (counts[event] ?? 0) + 1;
      if (event === 'event queued' || event === 'event assigned')
      {
        if (id) held.set(item, { id, state: 'unconfirmed' });
      }
      else if (event === 'event confirmed') held.set(item, { id: held.get(item).id, state: 'ongoing' });
      else held.delete(item);
      const byConsumer = new Map();
      const all = { unconfirmed: 0, ongoing: 0 };
      for (const work of held.values())
      {
        const own = byConsumer.get(work.id) ?? { unconfirmed: 0, ongoing: 0 };
        own[work.state]++;
        all[work.state]++;
        byConsumer.set(work.id, own);
      }
      for (const [scope, value] of [['group', all], ...[...byConsumer.values()].map(own => ['consumer', own])])
      {
        most[`${scope}_unconfirmed`] = Math.max(most[`${scope}_unconfirmed`], value.unconfirmed);
        most[`${scope}_ongoing`] = Math.max(most[`${scope}_ongoing`], value.ongoing);
        most[`${scope}_unfinished`] = Math.max(most[`${scope}_unfinished`], value.unconfirmed + value.ongoing);
      }
    }
    return { most, counts, events, held };
  };
  try
  {
    const [first, second] = [await connect(), await connect()];
    const [firstPid, secondPid] = [await pidOf(first), await pidOf(second)];

    // 1: two publications race for one slot of the unfinished work. The winner commits, or rolls back.
    for (const end of ['COMMIT', 'ROLLBACK'])
    {
      const group = `qa-limit-slot-${end.toLowerCase()}`;
      await groupWith(group, { group_unfinished: 1 });
      await consumer(group);
      await consumer(group);
      await first.query('BEGIN');
      await publish(first, group);
      const pending = publish(second, group);
      await blocked(secondPid);
      await first.query(end);
      const event = await pending;
      const { most, held } = await sweep(group);
      assert.equal(most.group_unfinished, 1, 'two publications never fill one slot two times');
      assert.equal(held.size, 1, 'one event has the slot');
      assert.equal(await owner(group, event) !== null, end === 'ROLLBACK', `after the ${end} of the first publication, the second ${end === 'ROLLBACK' ? 'gets the slot' : 'waits'}`);
    }

    // 2: two confirmations race for the last ongoing slot.
    for (const end of ['COMMIT', 'ROLLBACK'])
    {
      const group = `qa-limit-ongoing-${end.toLowerCase()}`;
      await groupWith(group, { group_ongoing: 1 });
      const consumers = [await consumer(group), await consumer(group)];
      const events = [await publish(first, group), await publish(first, group)];
      if (await owner(group, events[0]) !== consumers[0].id) consumers.reverse();
      const pid = await pidOf(consumers[1].connection);
      await consumers[0].connection.query('BEGIN');
      assert.equal(await confirm(consumers[0], group, events[0]), 'ok');
      const pending = confirm(consumers[1], group, events[1]);
      await blocked(pid);
      await consumers[0].connection.query(end);
      const [winner, loser] = end === 'COMMIT' ? [0, 1] : [1, 0];
      assert.equal(await pending, end === 'COMMIT' ? '53400' : 'ok', `after the ${end} of the first confirmation`);
      if (end === 'ROLLBACK') assert.equal(await confirm(consumers[loser], group, events[loser]), '53400', 'the rolled back confirmation has no slot');
      assert.equal(await owner(group, events[loser]), consumers[loser].id, 'the refused event stays assigned');
      assert.equal(await finalize(consumers[winner], group, events[winner]), 'ok');
      assert.equal(await confirm(consumers[loser], group, events[loser]), 'ok', 'after the finalization, the refused consumer is admitted');
      assert.equal(await finalize(consumers[loser], group, events[loser]), 'ok');
      const { most, counts } = await sweep(group);
      assert.equal(most.group_ongoing, 1, 'two confirmations never fill one ongoing slot two times');
      assert.deepEqual([counts['event confirmed'], counts['event finalized']], [2, 2], 'each event is confirmed and finalized one time');
    }

    // 3: one consumer, one ongoing slot and room for two unfinished events. B is refused, A
    // finalizes on the same connection, and then B confirms. Nothing is published between them.
    {
      const group = 'qa-limit-progress';
      await groupWith(group, { consumer_ongoing: 1, consumer_unfinished: 2 });
      const only = await consumer(group);
      const [a, b] = [await publish(first, group), await publish(first, group)];
      assert.equal(await confirm(only, group, a), 'ok');
      assert.equal(await owner(group, b), only.id, 'B is assigned while A is ongoing');
      assert.equal(await confirm(only, group, b), '53400');
      assert.equal(await finalize(only, group, a), 'ok');
      assert.equal(await confirm(only, group, b), 'ok');
      const { events } = await sweep(group);
      assert.deepEqual(events.map(row => [row.event, row.item === a ? 'a' : 'b']), [['event queued', 'a'], ['event queued', 'b'], ['event confirmed', 'a'], ['event assigned', 'b'], ['event finalized', 'a'], ['event confirmed', 'b']], 'the committed order');
    }

    // 4: a finalization races a publication, and a finalization that rolls back frees nothing.
    {
      const group = 'qa-limit-finalize';
      await groupWith(group, { group_unfinished: 1 });
      const only = await consumer(group);
      const [a, b] = [await publish(first, group), await publish(first, group)];
      assert.equal(await confirm(only, group, a), 'ok');
      await only.connection.query('BEGIN');
      assert.equal(await finalize(only, group, a), 'ok');
      await only.connection.query('ROLLBACK');
      assert.equal(await owner(group, b), null, 'a finalization that rolls back assigns nothing');
      await only.connection.query('BEGIN');
      assert.equal(await finalize(only, group, a), 'ok');
      assert.equal(await owner(group, b), null, 'another session does not see the assignment before the commit');
      const pending = publish(second, group);
      await blocked(secondPid);
      await only.connection.query('COMMIT');
      const c = await pending;
      assert.equal(await owner(group, b), only.id, 'the finalization assigns the oldest event');
      assert.equal(await owner(group, c), null, 'the publication that waited sees the full slot');
    }

    // 5: a consumer crashes with ongoing work in a full group, and nothing else happens in the
    // group. The connection watcher recovers the work, and the other consumer gets it.
    {
      const group = 'qa-limit-crash';
      await groupWith(group, { group_unfinished: 1 }, { recovery_mode: 'DLQ_RECOVERY', recovery_limit: 1 });
      const crashed = await consumer(group);
      const pid = await pidOf(crashed.connection);
      const [a, b] = [await publish(first, group), await publish(first, group)];
      assert.equal(await confirm(crashed, group, a), 'ok');
      const other = await consumer(group);
      assert.equal(await owner(group, b), null, 'the ongoing work of the first consumer has the slot');
      await client.query("SELECT\n  pg_catalog.pg_terminate_backend($1);", [pid]);
      const runner = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 5000 });
      open.push(runner);
      await runner.connect();
      const run = runner.query("CALL connections_watch (every => '200 milliseconds', run_for => '3 seconds');");
      await until(async () => await owner(group, a) === other.id, 'the crashed consumer keeps its slot', 5000);
      await run;
      assert.equal(await owner(group, b), null, 'the recovery frees one slot, for one event');
      assert.equal(await confirm(other, group, a), 'ok');
      assert.equal(await finalize(other, group, a), 'ok');
      assert.equal(await owner(group, b), other.id, 'the group continues');
      assert.equal((await sweep(group)).most.group_unfinished, 1);
    }

    // 6: under REPEATABLE READ, a snapshot from before another assignment must not count the old
    // work. The call fails with 40001, and the retry sees the full slot (ADR C02).
    {
      const group = 'qa-limit-snapshot';
      await groupWith(group, { group_unfinished: 1, group_ongoing: 1 });
      const consumers = [await consumer(group), await consumer(group)];
      await second.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await second.query('SELECT 1');
      await publish(first, group);
      assert.equal(await publish(second, group).then(() => 'ok', error => error.code), '40001', 'a publication with an old snapshot fails');
      await second.query('ROLLBACK');
      await publish(second, group);
      const { most } = await sweep(group);
      assert.equal(most.group_unfinished, 1);
      assert.equal(consumers.length, 2);
    }

    // 6b: a finalization with an old snapshot does not see the event that waits, and a publication
    // with an old snapshot does not see the slot that a finalization freed. Each would leave the event with
    // a free consumer, and no later call. So each fails with 40001, and its retry assigns the event.
    {
      const group = 'qa-limit-snapshot-free';
      await groupWith(group, { group_unfinished: 1 });
      const only = await consumer(group);
      const a = await publish(first, group);
      assert.equal(await confirm(only, group, a), 'ok');
      await only.connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await only.connection.query('SELECT 1');
      const b = await publish(first, group);
      assert.equal(await finalize(only, group, a), '40001', 'a finalization with an old snapshot fails');
      await only.connection.query('ROLLBACK');
      assert.equal(await finalize(only, group, a), 'ok');
      assert.equal(await owner(group, b), only.id, 'the retry assigns the event that waits');
      assert.equal(await confirm(only, group, b), 'ok');
      await second.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await second.query('SELECT 1');
      assert.equal(await finalize(only, group, b), 'ok', 'a finalization with no waiting work');
      assert.equal(await publish(second, group).then(() => 'ok', error => error.code), '40001', 'a publication with a snapshot from before a finalization fails');
      await second.query('ROLLBACK');
      assert.equal(await owner(group, await publish(second, group)), only.id, 'the retry sees the free slot');
    }

    // 7: 60 events wait. Then six consumers work from their notifications only, and three publishers
    // publish 60 more at the same time. No limit is exceeded in any committed state, and all work ends with no later event:
    // each freed slot gave work to a consumer (no lost wake-up).
    {
      const group = 'qa-limit-many';
      const limits = { consumer_unconfirmed: 2, consumer_ongoing: 1, consumer_unfinished: 2, group_unconfirmed: 5, group_ongoing: 3, group_unfinished: 7 };
      await groupWith(group, limits);
      const failures = [];
      let refused = 0;
      let done = 0;
      const work = async (worker, event) =>
      {
        let result = await confirm(worker, group, event);
        while (result === '53400')
        {
          refused++;
          await delay(5 + Math.random() * 10);
          result = await confirm(worker, group, event);
        }
        assert.equal(result, 'ok');
        await delay(Math.random() * 60);
        assert.equal(await finalize(worker, group, event), 'ok');
        done++;
      };
      for (let n = 0; n < 60; n++) await publish(first, group);
      // The handlers of one consumer run at the same time, so its second event waits for its first.
      await Promise.all(Array.from({ length: 6 }, () => consumer(group, (worker, event) =>
      {
        work(worker, event).catch(error => failures.push(error));
      })));
      const publishers = [first, second, await connect()];
      await Promise.all(publishers.map(async publisher =>
      {
        for (let n = 0; n < 20; n++) await publish(publisher, group);
      }));
      await until(() => done === 120 || failures.length, `only ${done} of 120 events ended`, 60_000).catch(error => failures.push(error));
      assert.deepEqual(failures, []);
      const { most, counts, held } = await sweep(group);
      for (const [name, limit] of Object.entries(limits)) assert.ok(most[name] <= limit, `${name}: ${most[name]} is above ${limit}`);
      assert.deepEqual([counts['event queued'], counts['event confirmed'], counts['event finalized'], held.size], [120, 120, 120, 0], 'each event is confirmed and finalized one time');
      console.log(`Backpressure limits: 120 events, ${refused} refused confirmations, and at most ${JSON.stringify(most)}`);
    }

    // 8: a pace of 100 assignments in each second, with queued work, concurrent publishers and
    // concurrent steps. In the committed times, assignment i + 100 comes at least 1 second after i.
    {
      const group = 'qa-limit-pace';
      await groupWith(group, { consumer_unconfirmed: 1000 });
      await append('consumer group paced', group, { events: 100, seconds: 1 });
      const publishers = [first, second, await connect()];
      for (let n = 0; n < 250; n++) await publish(first, group);
      await consumer(group);
      const assigned = async () => (await client.query("SELECT\n  1\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = $1\n  AND consumer_id IS NOT NULL;", [group])).rowCount;
      assert.equal(await assigned(), 100, 'the registration fills the window, so the pace decides from here');
      await consumer(group);
      let publishing = true;
      const steppers = [await connectAdmin(), await connectAdmin()].map(async stepper =>
      {
        while (publishing || await waiting(group))
        {
          await stepper.query('CALL consumer_queues_step ($1, pg_catalog.clock_timestamp());', [group]);
          await delay(20);
        }
      });
      await Promise.all(publishers.map(async publisher =>
      {
        for (let n = 0; n < 40; n++) await publish(publisher, group);
      }));
      publishing = false;
      await Promise.all(steppers);
      const times = (await client.query(`SELECT
  EXTRACT(EPOCH FROM e.recorded_at)::NUMERIC AS at
FROM
  log AS e
WHERE
  e.aggregate = 'system consumer coordination'
  AND e.event IN ('event queued', 'event assigned')
  AND e.event_body -> 'consumer_group_names' ? $1
  AND e.event_body -> 'consumer_ids' ->> 0 IS NOT NULL
ORDER BY
  e.event_id;`, [group])).rows.map(row => BigInt(row.at.replace('.', '')));
      assert.equal(times.length, 370, 'each event is assigned one time');
      const shortest = times.slice(100).reduce((least, time, i) => time - times[i] < least ? time - times[i] : least, 10n ** 12n);
      assert.ok(shortest >= 1_000_000n, `101 assignments in ${shortest} microseconds`);
      console.log(`Backpressure limits: at a pace of 100 in 1 s, 101 assignments take at least ${Number(shortest) / 1e6} s`);
    }
    console.log('Backpressure limits passed: no committed state is above a limit, and each free slot gets waiting work');
  }
  finally
  {
    await Promise.allSettled(open.map(connection => connection.end()));
  }

  async function connectAdmin()
  {
    const connection = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 30_000 });
    open.push(connection);
    await connection.connect();
    return connection;
  }
  async function waiting(group)
  {
    return (await client.query("SELECT\n  1\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = $1\n  AND consumer_id IS NULL\nLIMIT 1;", [group])).rowCount > 0;
  }
}
