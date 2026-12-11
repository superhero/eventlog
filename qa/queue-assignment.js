import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { standInConnections } from './stand-in.js';

// Different aggregates share a consumer group, so only the assignment lock serializes them.
export async function validateQueueAssignment(client, connectionUri)
{
  console.log('Queue assignment: concurrent publications and transaction rollback');
  for (const aggregate of ['qa-assignment-a', 'qa-assignment-b', 'qa-assignment-c'])
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{\"type\":\"object\"}'::JSONB));", [aggregate]);
  }
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const options = { connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  const writerA = new pg.Client(options);
  const writerB = new pg.Client(options);
  let pending;
  try
  {
    await writerA.connect();
    await writerB.connect();
    const pid = (await writerB.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const consumers = ['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002'];
    await standInConnections(client, consumers);
    for (const end of ['COMMIT', 'ROLLBACK'])
    {
      const group = `qa-assignment-${end.toLowerCase()}`;
      for (const consumer of consumers) await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'consumer_id', $2::TEXT), NULL, $2::UUID);", [group, consumer]);
      await client.query("INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\n  VALUES ($1, 'qa-assignment-a', 'created', '1.0'),\n  ($1, 'qa-assignment-b', 'created', '1.0');", [group]);
      await writerA.query('BEGIN');
      const first = (await writerA.query("CALL log_insert_and_queue_with_retry('qa-assignment-a', '1', 'created', '1.0', '{}'::JSONB, NULL)")).rows[0];
      assert.ok(first.event_id);
      pending = writerB.query("CALL log_insert_and_queue_with_retry('qa-assignment-b', '1', 'created', '1.0', '{}'::JSONB, NULL)")
        .then(result => ({ result }), error => ({ error }));
      const deadline = Date.now() + 3000;
      let blocked = false;
      while (Date.now() < deadline)
      {
        const activity = await client.query("SELECT\n  wait_event\nFROM\n  pg_stat_activity\nWHERE\n  pid = $1\n  AND wait_event_type = 'Lock';", [pid]);
        if (activity.rows[0]?.wait_event === 'advisory')
        {
          blocked = true;
          break;
        }
        await delay(25);
      }
      assert.ok(blocked, 'the second publication waits for the publication lock');
      await writerA.query(end);
      const second = await pending;
      pending = undefined;
      if (second.error) throw second.error;
      const assignment = await client.query("SELECT\n  consumer_id,\n  consumer_assigned_queued_event\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = $1\n  AND event_id = $2;", [group, second.result.rows[0].event_id]);
      assert.equal(assignment.rows[0]?.consumer_id, end === 'COMMIT' ? consumers[1] : consumers[0], 'waiting publication sees committed history and ignores rolled-back history');
      assert.ok(assignment.rows[0].consumer_assigned_queued_event);
      const firstAssignment = await client.query("SELECT\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = $1\n  AND event_id = $2;", [group, first.event_id]);
      assert.equal(firstAssignment.rowCount, end === 'COMMIT' ? 1 : 0);
      if (firstAssignment.rowCount) assert.equal(firstAssignment.rows[0].consumer_id, consumers[0]);
      const firstEvent = await client.query("SELECT\n  event_id\nFROM\n  log\nWHERE\n  event_id = $1;", [first.event_id]);
      assert.equal(firstEvent.rowCount, end === 'COMMIT' ? 1 : 0, 'event and assignment have the same transaction outcome');
    }
    // Publications to unrelated groups do not wait for each other (RFC 0019, alternative 2).
    for (const [group, aggregate] of [['qa-assignment-left', 'qa-assignment-a'], ['qa-assignment-right', 'qa-assignment-c']])
    {
      await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'consumer_id', $2::TEXT), NULL, $2::UUID);", [group, consumers[0]]);
      await client.query("INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\n  VALUES ($1, $2, 'created', '1.0');", [group, aggregate]);
    }
    await client.query("DELETE FROM consumer_groups\nWHERE consumer_group_name IN ('qa-assignment-commit', 'qa-assignment-rollback');");
    await writerA.query('BEGIN');
    await writerA.query("CALL log_insert_and_queue_with_retry('qa-assignment-a', '1', 'created', '1.0', '{}'::JSONB, NULL)");
    const independent = await writerB.query("SET lock_timeout = 1000; CALL log_insert_and_queue_with_retry('qa-assignment-c', '1', 'created', '1.0', '{}'::JSONB, NULL)");
    assert.ok(independent[1].rows[0].event_id, 'a publication to another group does not wait');
    await writerA.query('COMMIT');
    console.log('Queue assignment passed: group serialization across aggregates, independent groups and commit/rollback visibility');
  }
  finally
  {
    // Release the first writer before awaiting a possibly blocked second writer.
    try
    {
      await writerA.query('ROLLBACK');
    }
    finally
    {
      if (pending) await pending;
      await Promise.allSettled([writerA.end(), writerB.end()]);
    }
  }
}
