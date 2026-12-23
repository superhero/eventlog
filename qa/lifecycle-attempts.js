import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { holdStatsQuery, lifecycleCountsQuery, lifecycleEventsQuery, lifecycleAttempts, lifecycleReport } from './capacity-core.js';

// The lifecycle report pairs the stages of each delivery attempt from the committed events
// (issue #24). A recovery and a release clear the times of the queue row, so the report reads
// the log. These cases assert counts, order and identity of the committed events, and no time.
export async function validateLifecycleAttempts(client, connectionUri)
{
  console.log('Lifecycle attempts: a recovery and a release start a second delivery attempt, and a confirmation with no finalization counts no finalization');
  const groups = ['qa-lifecycle-recovered', 'qa-lifecycle-released', 'qa-lifecycle-unfinished'];
  for (const group of groups)
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [group]);
    await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $1::TEXT, 'event', 'created'::TEXT, 'version', '1.0'));", [group]);
  }
  const lower = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS now;")).rows[0].now;
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const options = { connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  const connections = [];
  const open = async () =>
  {
    const connection = new pg.Client(options);
    connections.push(connection);
    await connection.connect();
    const id = (await connection.query('CALL connections_identify (NULL);')).rows[0].connection_id;
    const pid = (await connection.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    return { connection, id, pid };
  };
  const register = (consumer, group) => consumer.connection.query('CALL consumers_register_with_retry ($1, NULL);', [group]);
  const owner = async (group, event) => (await client.query("SELECT\n  consumer_id,\n  consumer_recoveries\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = $1\n  AND event_id = $2;", [group, event])).rows[0];
  const confirm = (consumer, group, event) => consumer.connection.query('CALL consumers_confirm_with_retry ($1, $2, NULL);', [group, event]);
  const finalize = (consumer, group, event) => consumer.connection.query("CALL log_insert_with_retry ('system consumer coordination', $1::TEXT, 'event finalized', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'consumer_id', $2::TEXT, 'event_id', $3::TEXT), NULL);", [group, consumer.id, event]);
  const report = async group =>
  {
    // A second session reads the committed events.
    const rows = (await client.query(lifecycleEventsQuery, [groups, lower])).rows;
    const { attempts, unpaired } = lifecycleAttempts(rows);
    return { attempts: attempts.filter(attempt => attempt.consumer_group_name === group), report: lifecycleReport(attempts, unpaired, { group, from: 0, to: Number.MAX_SAFE_INTEGER }), rows };
  };
  try
  {
    const writer = await open();
    const publish = async group => (await writer.connection.query("CALL log_insert_and_queue_with_retry ($1, '1', 'created', '1.0', '{}'::JSONB, NULL);", [group])).rows[0].event_id;

    // A: the connection of the first consumer ends with no confirmation. The registration of
    // the second consumer finds the closure, recovers the event and assigns it again.
    {
      const group = groups[0];
      const first = await open();
      await register(first, group);
      const event = await publish(group);
      assert.equal((await owner(group, event)).consumer_id, first.id, 'the first consumer gets the event');
      await first.connection.end();
      const deadline = Date.now() + 5000;
      while ((await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [first.pid])).rowCount && Date.now() < deadline) await delay(25);
      const second = await open();
      await register(second, group);
      const after = await owner(group, event);
      assert.equal(after.consumer_id, second.id, 'the second consumer gets the recovered event');
      assert.equal(after.consumer_recoveries, 1, 'a recovery adds one to the recoveries of the row');
      await confirm(second, group, event);
      await finalize(second, group, event);
      const { attempts, report: stages, rows } = await report(group);
      assert.deepEqual(attempts.map(attempt => [attempt.delivery_attempt, attempt.consumer_id, attempt.confirmed_ms !== null, attempt.finalized_ms !== null, attempt.end]),
        [[1, first.id, false, false, 'recovered'], [2, second.id, true, true, 'finalized']], `the attempts of a recovery: ${JSON.stringify(rows)}`);
      assert.deepEqual([stages.assignment.count, stages.confirmation.count, stages.finalization.count], [2, 1, 1]);
      const assigned = rows.find(row => row.event === 'event assigned' && row.consumer_id === second.id);
      assert.equal(attempts[1].assigned_ms, assigned?.at_ms, 'attempt 2 starts at its "event assigned"');
    }

    // B: the first consumer unregisters before its confirmation. The release gives the event to
    // the second consumer, and the recoveries of the row do not change.
    {
      const group = groups[1];
      const first = await open();
      const second = await open();
      await register(first, group);
      const event = await publish(group);
      assert.equal((await owner(group, event)).consumer_id, first.id, 'the first consumer gets the event');
      await register(second, group);
      await first.connection.query('CALL consumers_unregister_with_retry ($1, NULL);', [group]);
      const after = await owner(group, event);
      assert.equal(after.consumer_id, second.id, 'the second consumer gets the released event');
      assert.equal(after.consumer_recoveries, 0, 'a release does not add to the recoveries');
      await confirm(second, group, event);
      await finalize(second, group, event);
      const { attempts, report: stages, rows } = await report(group);
      assert.deepEqual(attempts.map(attempt => [attempt.delivery_attempt, attempt.consumer_id, attempt.confirmed_ms !== null, attempt.finalized_ms !== null, attempt.end]),
        [[1, first.id, false, false, 'released'], [2, second.id, true, true, 'finalized']], `the attempts of a release: ${JSON.stringify(rows)}`);
      assert.deepEqual([stages.assignment.count, stages.confirmation.count, stages.finalization.count], [2, 1, 1]);
    }

    // C: a consumer confirms and does not finalize.
    {
      const group = groups[2];
      const consumer = await open();
      await register(consumer, group);
      const event = await publish(group);
      await confirm(consumer, group, event);
      const { report: stages } = await report(group);
      assert.deepEqual([stages.assignment.count, stages.confirmation.count, stages.finalization.count], [1, 1, 0]);
      assert.equal(stages.latency.confirmation_to_finalization.samples, 0, 'no interval ends at a finalization');
      assert.equal(stages.latency.assignment_to_finalization.samples, 0, 'no interval ends at a finalization');
      assert.equal(stages.incomplete.not_finalized, 1);
    }

    // D: the report of each group holds only its own events.
    const { rows } = await report(groups[0]);
    for (const group of groups)
    {
      const { attempts } = await report(group);
      assert.ok(attempts.every(attempt => attempt.consumer_group_name === group), `the attempts of ${group} are its own`);
    }
    assert.ok(rows.every(row => groups.includes(row.consumer_group_name)), 'the read returns only the named groups');
    // E: the count in SQL of a hold (lifecycleCountsQuery) gives the counts of the full read in the
    // same span, and the duration record (holdStatsQuery) has a count of each table. A first form
    // of the duration record gave null counts, and only a smoke found it (RFC 0065).
    const to = Date.now() + 3_600_000;
    const counts = (await client.query(lifecycleCountsQuery, [groups, 0, to, lower])).rows[0];
    const assignments = rows.filter(row => row.event === 'event queued' || row.event === 'event assigned').length;
    const finalizations = rows.filter(row => row.event === 'event finalized').length;
    assert.deepEqual([counts.assignments, counts.finalizations, counts.rows], [assignments, finalizations, rows.length], 'the count in SQL agrees with the full read');
    assert.ok(assignments > 0 && finalizations > 0, 'the span has assignments and finalizations');
    const none = (await client.query(lifecycleCountsQuery, [groups, 0, 1, lower])).rows[0];
    assert.deepEqual([none.assignments, none.finalizations, none.rows], [0, 0, rows.length], 'a span with no event counts no stage, and the rows stay');
    const stats = (await client.query(holdStatsQuery)).rows[0];
    assert.equal(typeof stats.checkpointer?.num_timed, 'number', 'the checkpointer row is known');
    for (const table of ['log', 'consumer_queues'])
      for (const key of ['tables', 'autovacuum_count', 'autoanalyze_count', 'vacuum_count', 'analyze_count'])
        assert.equal(typeof stats.tables?.[table]?.[key], 'number', `the ${key} of ${table} is known`);
    assert.ok(stats.database_bytes > 0, 'the database size is known');
  }
  finally
  {
    await Promise.allSettled(connections.map(connection => connection.end()));
  }
}
