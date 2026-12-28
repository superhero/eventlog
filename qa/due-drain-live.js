import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { windowMaximum } from './capacity-core.js';

// RFC 0035, design C1: a confirmation assigns due work, at the same time as the pacer job. In a
// paced group, four consumers on their own connections drain a due backlog while the job runs.
// No window has more assignments than the pace, each event is assigned one time, and no due work
// stays. Without the job, the group stops when its window is full, so the job must continue it.
export async function validateDueDrainLive(client, connectionUri)
{
  console.log('Due drain: confirmations and the pacer job share the window of a paced group');
  const group = 'qa-due-live';
  const [pace, seconds, events] = [10, 1, 60];
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [group]);
  await client.query("CALL log_insert ('system consumer coordination', $1, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $1::TEXT, 'event', 'created'::TEXT, 'version', '1.0'::TEXT));", [group]);
  await client.query("CALL log_insert ('system consumer coordination', $1, 'consumer group paced', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'events', $2::INTEGER, 'seconds', $3::INTEGER));", [group, pace, seconds]);
  for (let event = 0; event < events; event++) await client.query("CALL log_insert_and_queue_due ($1, '1', 'created', '1.0', '{}'::JSONB, pg_catalog.now() - INTERVAL '1 minute', NULL, NULL);", [group]);
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const consumers = Array.from({ length: 4 }, () => new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000 }));
  let confirmed = 0;
  // Two whole gaps between two runs of the job, and the time of the pace.
  const until = Date.now() + 150_000;
  const consume = async connection =>
  {
    const { connection_id: id } = (await connection.query('CALL connections_identify (NULL);')).rows[0];
    while (confirmed < events && Date.now() < until)
    {
      const held = (await client.query("SELECT\n  event_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = $1\n  AND consumer_id = $2\n  AND consumer_confirmed_queued_event IS NULL;", [group, id])).rows;
      for (const { event_id: event } of held)
      {
        await connection.query('CALL consumers_confirm_with_retry ($1, $2, NULL);', [group, event]);
        confirmed++;
        await connection.query('CALL consumers_finalize_with_retry ($1, $2, NULL);', [group, event]);
      }
      if (!held.length) await delay(20);
    }
  };
  try
  {
    await Promise.all(consumers.map(consumer => consumer.connect()));
    await Promise.all(consumers.map(consumer => consumer.query('CALL consumers_register_with_retry ($1, NULL);', [group])));
    await Promise.all(consumers.map(consume));
    const rows = (await client.query("SELECT\n  e.event_body ->> 'event_id' AS event,\n  EXTRACT(EPOCH FROM e.recorded_at)::FLOAT8 * 1000 AS at,\n  n.pg_session_user = 'owner_log' AS pacer\nFROM\n  log AS e\n  LEFT JOIN connections AS n ON n.connection_id = e.connection_id\nWHERE\n  e.aggregate = 'system consumer coordination'\n  AND e.event = 'event assigned'\n  AND e.event_body -> 'consumer_group_names' ? $1;", [group])).rows;
    const byPacer = rows.filter(row => row.pacer).length;
    const largest = windowMaximum(rows.map(row => row.at), seconds);
    console.log(`Due drain: ${rows.length} assignments, ${byPacer} by the pacer, and at most ${largest} in ${seconds} s`);
    assert.equal(confirmed, events, 'the consumers confirm each due event, so no due work stays');
    assert.equal(rows.length, events, 'no event has two assignments');
    assert.equal(new Set(rows.map(row => row.event)).size, events, 'each event has one assignment');
    assert.ok(largest <= pace, `no window of ${seconds} s has more than ${pace} assignments: ${largest}`);
    assert.ok(byPacer > 0 && byPacer < events, `the pacer and the consumers each assign a part: ${byPacer} of ${events} by the pacer`);
    console.log('Due drain passed: the window holds, and each event is assigned one time');
  }
  finally
  {
    await Promise.allSettled(consumers.map(consumer => consumer.end()));
  }
}
