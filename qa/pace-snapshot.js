import assert from 'node:assert/strict';
import pg from 'pg';

// RFC 0035: the window check updates the pace row before it reads it. Under REPEATABLE READ,
// a publication whose snapshot is older than another assignment in the group must fail with
// 40001, not count the old window and assign above the pace (ADR C02).
export async function validatePaceSnapshot(client, connectionUri)
{
  console.log('Pace snapshot: an old snapshot does not assign above the pace');
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-pace-rr'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
  await client.query("CALL log_insert ('system consumer coordination', 'qa-pace-rr', 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-pace-rr'::TEXT, 'aggregate', 'qa-pace-rr'::TEXT, 'event', 'created'::TEXT, 'version', '1.0'::TEXT));");
  await client.query("CALL log_insert ('system consumer coordination', 'qa-pace-rr', 'consumer group paced', '1.0', jsonb_build_object('consumer_group_name', 'qa-pace-rr'::TEXT, 'events', 1, 'seconds', 3600));");
  const options = { connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 30_000 };
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const consumers = [new pg.Client({ ...options, connectionString: uri.toString() }), new pg.Client({ ...options, connectionString: uri.toString() })];
  const writer = new pg.Client(options);
  const late = new pg.Client(options);
  const publish = connection => connection.query("CALL log_insert_and_queue ('qa-pace-rr', '1', 'created', '1.0', '{}'::JSONB, NULL);");
  const assigned = async () => (await client.query("SELECT\n  1\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-pace-rr'\n  AND consumer_id IS NOT NULL;")).rowCount;
  try
  {
    await Promise.all([writer.connect(), late.connect(), ...consumers.map(consumer => consumer.connect())]);
    for (const consumer of consumers) await consumer.query("CALL consumers_register_with_retry ('qa-pace-rr', NULL);");

    // The late publisher takes its snapshot. Then the writer's publication fills the window.
    await late.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await late.query('SELECT 1');
    await publish(writer);
    assert.equal(await assigned(), 1, 'the first publication is assigned at once');

    const error = await publish(late).then(() => null, failure => failure);
    await late.query('ROLLBACK');
    console.log(`Pace snapshot: the old snapshot gave ${error ? `${error.code} ${error.message}` : 'no error'}`);
    assert.equal(error?.code, '40001', 'the publication with an old snapshot fails with a serialization failure');
    await publish(late);
    assert.equal(await assigned(), 1, 'the retry waits, because the window is full');
    // Committed due work that expires, so the replay order rules see "event expired".
    await writer.query("CALL log_insert_and_queue_due ('qa-pace-rr', '1', 'created', '1.0', '{}'::JSONB, pg_catalog.now(), pg_catalog.now() + INTERVAL '1 second', NULL);");
    await client.query("CALL consumer_queues_step ('qa-pace-rr', pg_catalog.clock_timestamp() + INTERVAL '2 hours');");
    const expired = await client.query("SELECT\n  1\nFROM\n  consumer_queue_read_expired (NULL, 'qa-pace-rr');");
    assert.equal(expired.rowCount, 1, 'the step expires the due work after its deadline');
    console.log('Pace snapshot passed: the retry publishes, the group stays at its pace, and due work expires');
  }
  finally
  {
    await Promise.allSettled([writer.end(), late.end(), ...consumers.map(consumer => consumer.end())]);
  }
}
