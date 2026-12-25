import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { standInChannel, standInConnections } from './stand-in.js';

export async function validateQueueNotifications(client, connectionUri)
{
  console.log('Queue notifications: full tuples, multiple groups, byte limits and transactions');
  const consumers = ['21267647932558653966460912964485513217', '21267647932558653966460912964485513218', '21267647932558653966460912964485513219'];
  const aggregateName = 'qa-notifications';
  await standInConnections(client, consumers);
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-notifications'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
  await client.query("INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\n  VALUES ('qa-notifications', 'qa-notifications', 'created', '1.0');");
  for (const consumer of consumers) await client.query("CALL log_insert ('system consumer coordination', 'qa-notifications', 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-notifications', 'consumer_id', $1::TEXT), NULL, $1::NUMERIC);", [consumer]);
  await client.query("CALL log_insert ('system consumer coordination', 'qa-notifications', 'consumer unregistered', '1.0', jsonb_build_object('consumer_group_name', 'qa-notifications', 'consumer_id', $1::TEXT), NULL, $1::NUMERIC);", [consumers[2]]);
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const options = { connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  const listener = new pg.Client(options);
  const writer = new pg.Client(options);
  let writerConnected = false;
  const notices = [];
  const expected = [];
  // Delivered events. A consumer gets new work in a group only after it confirms (RFC 0023),
  // so each publication first confirms the delivered events, as their consumers would.
  const outstanding = new Set();
  listener.on('notification', notice =>
  {
    let payload;
    try
    {
      payload = JSON.parse(notice.payload);
    }
    catch (error)
    {
      payload = { invalidJson: notice.payload, error: error.message };
    }
    notices.push({ channel: notice.channel, payload, bytes: Buffer.byteLength(notice.payload, 'utf8') });
    if (Array.isArray(payload)) outstanding.add(payload[0]);
  });
  async function confirmOutstanding()
  {
    for (const id of outstanding)
    {
      const rows = (await client.query("SELECT\n  consumer_group_name,\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  event_id = $1\n  AND consumer_id IS NOT NULL\n  AND consumer_confirmed_queued_event IS NULL\nORDER BY\n  consumer_group_name;", [id])).rows;
      for (const row of rows) await client.query("CALL consumers_confirm ($1, $2, $3);", [row.consumer_group_name, row.consumer_id, id]);
      outstanding.delete(id);
    }
  }
  async function publish(body = {}, aggregate = aggregateName, event = 'created', version = '1.0')
  {
    await confirmOutstanding();
    const result = (await writer.query("CALL log_insert_and_queue_with_retry($1, '1', $2, $3, $4::JSONB, NULL)", [aggregate, event, version, JSON.stringify(body)])).rows[0];
    assert.ok(result.event_id);
    return result.event_id;
  }
  async function assertCommittedEvent(id, body, aggregate = aggregateName)
  {
    // Independent observer visibility proves the successful CALL committed the event.
    const event = await client.query("SELECT\n  aggregate,\n  event_body\nFROM\n  log\nWHERE\n  event_id = $1;", [id]);
    assert.deepEqual(event.rows, [{ aggregate: aggregate, event_body: body }]);
  }
  async function queueRows(id)
  {
    return (await client.query("SELECT\n  consumer_group_name,\n  consumer_id,\n  consumer_assigned_queued_event,\n  consumer_confirmed_queued_event,\n  consumer_finalized_queued_event\nFROM\n  consumer_queues\nWHERE\n  event_id = $1\nORDER BY\n  consumer_group_name;", [id])).rows;
  }
  async function waitForNotices(count)
  {
    const deadline = Date.now() + 3000;
    while (notices.length < count && Date.now() < deadline) await delay(25);
    assert.ok(notices.length >= count, 'committed event notifications arrive');
  }
  // The seventh element lists the consumer's groups for this event, as the queue records them.
  async function assignedGroups(id)
  {
    const rows = (await client.query("SELECT\n  consumer_id,\n  array_agg(consumer_group_name ORDER BY consumer_group_name) AS groups\nFROM\n  consumer_queues\nWHERE\n  event_id = $1\n  AND consumer_id IS NOT NULL\nGROUP BY\n  consumer_id;", [id])).rows;
    return Object.fromEntries(rows.map(row => [row.consumer_id, row.groups]));
  }
  function message(consumer, id, aggregate, event, body, groups, tooLarge = false, version = '1.0')
  {
    return { channel: standInChannel(consumer), payload: [id, aggregate, aggregate === null ? null : '1', event, version, body, tooLarge, groups[consumer], 1] };
  }
  function visible(messages)
  {
    return messages.map(({ channel, payload }) => ({ channel, payload }))
      .sort((a, b) => `${a.channel}/${a.payload[0]}`.localeCompare(`${b.channel}/${b.payload[0]}`));
  }
  async function expectEvent(body, recipients, { tooLarge = false, omitMetadata = false, aggregate = aggregateName, event = 'created', version = '1.0' } = {})
  {
    const id = await publish(body, aggregate, event, version);
    const groups = await assignedGroups(id);
    assert.deepEqual(Object.keys(groups).sort(), [...new Set(recipients)].sort(), 'the expected consumers are assigned');
    const messages = [...new Set(recipients)].map(consumer => message(consumer, id, omitMetadata ? null : aggregate, omitMetadata ? null : event, tooLarge ? null : body, groups, tooLarge, version));
    expected.push(...messages);
    await waitForNotices(expected.length);
    assert.deepEqual(visible(notices), visible(expected), 'every selected consumer receives the tuple and no unassigned group does');
    return { id, notices: notices.filter(notice => notice.payload[0] === id) };
  }
  try
  {
    await listener.connect();
    await writer.connect();
    writerConnected = true;
    for (const consumer of consumers) await listener.query(`LISTEN "${standInChannel(consumer)}"`);
    const body = { order_id: 7, note: 'quote " and slash \\', unicode: 'é🦜' };
    await writer.query('BEGIN');
    const first = await publish(body);
    await listener.query('SELECT 1');
    await delay(50);
    assert.equal(notices.length, 0, 'uncommitted publication sends no notification');
    await writer.query('COMMIT');
    expected.push(message(consumers[0], first, aggregateName, 'created', body, await assignedGroups(first)));
    await waitForNotices(1);
    assert.deepEqual(visible(notices), visible(expected));
    await writer.query('BEGIN');
    const rolledBack = await publish();
    await writer.query('ROLLBACK');
    const absent = await client.query("SELECT\n  event_id\nFROM\n  log\nWHERE\n  event_id = $1;", [rolledBack]);
    assert.equal(absent.rowCount, 0);
    const duplicate = await client.query("INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)\nSELECT\n  'qa-notifications',\n  event_id,\n  aggregate\nFROM\n  log\nWHERE\n  event_id = $1\nON CONFLICT\n  DO NOTHING;", [first]);
    assert.equal(duplicate.rowCount, 0);
    for (const consumer of consumers) await client.query("CALL log_insert ('system consumer coordination', 'qa-notifications', 'consumer unregistered', '1.0', jsonb_build_object('consumer_group_name', 'qa-notifications', 'consumer_id', $1::TEXT), NULL, $1::NUMERIC);", [consumer]);
    const unassigned = await publish();
    const queued = await client.query("SELECT\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-notifications'\n  AND event_id = $1;", [unassigned]);
    assert.equal(queued.rows[0]?.consumer_id, null);
    // Waiting work goes first to the next free consumer. pgTAP tests that order, so this probe
    // removes the waiting row.
    await client.query("DELETE FROM consumer_queues\nWHERE event_id = $1;", [unassigned]);
    await client.query("UPDATE\n  consumers\nSET\n  consumer_offline = NULL\nWHERE\n  consumer_group_name = 'qa-notifications'\n  AND consumer_id = $1;", [consumers[1]]);
    await expectEvent({ after: true }, [consumers[1]]);
    // Other groups still receive their assignments/notices when some groups cannot assign.
    await client.query("CALL log_insert ('system consumer coordination', 'qa-notifications-secondary', 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-notifications-secondary', 'consumer_id', $1::TEXT), NULL, $1::NUMERIC);", [consumers[0]]);
    await client.query("CALL log_insert ('system consumer coordination', 'qa-notifications-empty', 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-notifications-empty', 'consumer_id', $1::TEXT), NULL, $1::NUMERIC);", [consumers[2]]);
    await client.query("CALL log_insert ('system consumer coordination', 'qa-notifications-empty', 'consumer unregistered', '1.0', jsonb_build_object('consumer_group_name', 'qa-notifications-empty', 'consumer_id', $1::TEXT), NULL, $1::NUMERIC);", [consumers[2]]);
    await client.query("INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\n  VALUES ('qa-notifications-secondary', 'qa-notifications', 'created', '1.0'),\n  ('qa-notifications-empty', 'qa-notifications', 'created', '1.0'),\n  ('qa-notifications-absent', 'qa-notifications', 'created', '1.0');");
    const multiple = await expectEvent({ groups: true }, [consumers[0], consumers[1]]);
    await assertCommittedEvent(multiple.id, { groups: true });
    const groups = await queueRows(multiple.id);
    assert.deepEqual(groups.map(row => ({ group: row.consumer_group_name, consumer: row.consumer_id, assigned: row.consumer_assigned_queued_event !== null, confirmed: row.consumer_confirmed_queued_event, finalized: row.consumer_finalized_queued_event })), [
      { group: 'qa-notifications', consumer: consumers[1], assigned: true, confirmed: null, finalized: null },
      { group: 'qa-notifications-absent', consumer: null, assigned: false, confirmed: null, finalized: null },
      { group: 'qa-notifications-empty', consumer: null, assigned: false, confirmed: null, finalized: null },
      { group: 'qa-notifications-secondary', consumer: consumers[0], assigned: true, confirmed: null, finalized: null },
    ], 'offline and unregistered groups remain queued while online groups are assigned');
    assert.equal(multiple.notices.length, 2, 'only the two assigned consumers receive notifications');
    // A consumer in two matching groups gets one notification that lists both groups.
    await client.query("CALL log_insert ('system consumer coordination', 'qa-notifications-shared', 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-notifications-shared', 'consumer_id', $1::TEXT), NULL, $1::NUMERIC);", [consumers[1]]);
    await client.query("INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\n  VALUES ('qa-notifications-shared', 'qa-notifications', 'created', '1.0');");
    const shared = await expectEvent({ shared: true }, [consumers[0], consumers[1]]);
    assert.deepEqual(shared.notices.find(notice => notice.channel === standInChannel(consumers[1])).payload[7], ['qa-notifications', 'qa-notifications-shared']);
    // Version is taken from this publication, including overflow fallbacks.
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-notifications'::TEXT, 'event', 'created'::TEXT, 'change', 'major'::TEXT, 'schema', '{}'::JSONB));");
    await client.query("INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\nSELECT\n  consumer_group_name,\n  aggregate_pattern,\n  event_pattern,\n  '2.0'\nFROM\n  consumer_groups\nWHERE\n  aggregate_pattern = 'qa-notifications'\n  AND version_pattern = '1.0';");
    await expectEvent({ versioned: true }, [consumers[0], consumers[1]], { version: '2.0' });
    await expectEvent(null, [consumers[0], consumers[1]]);
    const emptyString = await expectEvent('', [consumers[0], consumers[1]]);
    // NUMERIC length and metadata are fixed; adding ASCII body bytes changes the envelope one-for-one.
    // The form follows the recipient with the longest group list, so the largest notice decides.
    const overhead = Math.max(...emptyString.notices.map(notice => notice.bytes));
    const exactFit = await expectEvent('a'.repeat(7999 - overhead), [consumers[0], consumers[1]]);
    assert.equal(Math.max(...exactFit.notices.map(notice => notice.bytes)), 7999, '7999-byte tuple is sent in full');
    const oversizedBody = 'a'.repeat(8000 - overhead);
    const oversized = await expectEvent(oversizedBody, [consumers[0], consumers[1]], { tooLarge: true });
    const stored = await client.query("SELECT\n  event_body\nFROM\n  log\nWHERE\n  event_id = $1;", [oversized.id]);
    assert.equal(stored.rows[0]?.event_body, oversizedBody, 'fallback does not truncate the stored event');
    await expectEvent('🦜'.repeat(2100), [consumers[0], consumers[1]], { tooLarge: true });
    await expectEvent(oversizedBody, [consumers[0], consumers[1]], { tooLarge: true, version: '2.0' });
    // Distinct events sent to the same channels must remain distinct within one transaction.
    const batchStart = notices.length;
    await writer.query('BEGIN');
    const batchFirst = await publish({ batch: 1 });
    const batchSecond = await publish({ batch: 2 }, aggregateName, 'created', '2.0');
    await listener.query('SELECT 1');
    await delay(50);
    assert.equal(notices.length, batchStart, 'no batch notification is delivered before commit');
    await writer.query('COMMIT');
    // The second event waits until the consumers confirm the first. Each confirmation is in
    // one group, so a consumer in two groups gets the second event once for each group.
    const firstGroups = await assignedGroups(batchFirst);
    assert.deepEqual(await assignedGroups(batchSecond), {}, 'busy consumers get no second event');
    for (const consumer of consumers.slice(0, 2)) expected.push(message(consumer, batchFirst, aggregateName, 'created', { batch: 1 }, firstGroups));
    await waitForNotices(expected.length);
    await confirmOutstanding();
    const secondGroups = await assignedGroups(batchSecond);
    for (const consumer of consumers.slice(0, 2))
    {
      for (const group of secondGroups[consumer]) expected.push(message(consumer, batchSecond, aggregateName, 'created', { batch: 2 }, { [consumer]: [group] }, false, '2.0'));
    }
    await waitForNotices(expected.length);
    assert.deepEqual(visible(notices), visible(expected));
    for (const consumer of consumers.slice(0, 2))
    {
      assert.deepEqual([...new Set(notices.slice(batchStart).filter(notice => notice.channel === standInChannel(consumer)).map(notice => notice.payload[0]))], [batchFirst, batchSecond], 'each consumer receives both distinct events in publication order');
    }
    await writer.query('BEGIN');
    const rollbackIds = [await publish({ batch: 'rollback-1' }), await publish({ batch: 'rollback-2' }, aggregateName, 'created', '2.0')];
    await writer.query('ROLLBACK');
    const discardedEvents = await client.query("SELECT\n  event_id\nFROM\n  log\nWHERE\n  event_id = ANY ($1::NUMERIC[]);", [rollbackIds]);
    const discardedQueues = await client.query("SELECT\n  event_id\nFROM\n  consumer_queues\nWHERE\n  event_id = ANY ($1::NUMERIC[]);", [rollbackIds]);
    assert.equal(discardedEvents.rowCount, 0);
    assert.equal(discardedQueues.rowCount, 0);
    // Reject a later group after earlier groups have been processed: all effects must roll back.
    const beforeFailure = await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name LIKE 'qa-notifications%';");
    await client.query("ALTER TABLE consumer_queues\n  ADD CONSTRAINT qa_notify_reject_secondary CHECK (consumer_group_name <> 'qa-notifications-secondary') NOT VALID;");
    try
    {
      const attemptedBody = { rejected_group: 'secondary' };
      const failed = await writer.query("CALL log_insert_and_queue_with_retry($1, '1', $2, $3, $4::JSONB, NULL)", [aggregateName, 'created', '1.0', JSON.stringify(attemptedBody)]).then(() => null, error => error);
      assert.equal(failed?.code, '23514');
      assert.equal(failed.constraint, 'qa_notify_reject_secondary');
      const rejectedEvent = await client.query("SELECT\n  event_id\nFROM\n  log\nWHERE\n  aggregate = $1\n  AND event_body = $2::JSONB;", [aggregateName, JSON.stringify(attemptedBody)]);
      const afterFailure = await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name LIKE 'qa-notifications%';");
      assert.equal(rejectedEvent.rowCount, 0);
      assert.equal(afterFailure.rows[0].count, beforeFailure.rows[0].count, 'no partial group queue rows survive');
    }
    finally
    {
      await client.query("ALTER TABLE consumer_queues\n  DROP CONSTRAINT qa_notify_reject_secondary;");
    }
    // Valid, compressible metadata can itself exceed the notification limit. A word has at
    // most 255 characters (RFC 0038), so the name has many words.
    const largeName = Array.from({ length: 33 }, () => 'e'.repeat(250)).join(' ');
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-notify-metadata'::TEXT, 'event', $1::TEXT, 'schema', '{}'::JSONB));", [largeName]);
    await client.query("CALL log_insert ('system consumer coordination', 'qa-notify-metadata', 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-notify-metadata', 'consumer_id', $1::TEXT), NULL, $1::NUMERIC);", [consumers[2]]);
    await client.query("INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\n  VALUES ('qa-notify-metadata', 'qa-notify-metadata', '*', '1.0');");
    await expectEvent({}, [consumers[2]], { tooLarge: true, omitMetadata: true, aggregate: 'qa-notify-metadata', event: largeName });
    // No subscription matches this event, even though consumers are online elsewhere.
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-notify-no-groups'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
    const onlineElsewhere = await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumers\nWHERE\n  consumer_offline IS NULL;");
    assert.ok(onlineElsewhere.rows[0].count > 0);
    const beforeNoSubscriptions = notices.length;
    const unsubscribedBody = { subscriptions: 'none' };
    const unsubscribed = await publish(unsubscribedBody, 'qa-notify-no-groups');
    await assertCommittedEvent(unsubscribed, unsubscribedBody, 'qa-notify-no-groups');
    assert.deepEqual(await queueRows(unsubscribed), [], 'no matching subscription commits the event without queue rows');
    await listener.query('SELECT 1');
    await delay(50);
    assert.equal(notices.length, beforeNoSubscriptions, 'no matching subscription sends no notification');
    // All consumers in this disposable database are now offline, across every group.
    await client.query("UPDATE\n  consumers\nSET\n  consumer_offline = clock_timestamp()\nWHERE\n  consumer_offline IS NULL;");
    const onlineAnywhere = await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumers\nWHERE\n  consumer_offline IS NULL;");
    assert.equal(onlineAnywhere.rows[0].count, 0, 'there are no online consumers anywhere');
    const beforeNoOnline = notices.length;
    const noOnlineBody = { availability: 'none-online' };
    const noOnline = await publish(noOnlineBody);
    await assertCommittedEvent(noOnline, noOnlineBody);
    const unassignedGroups = await queueRows(noOnline);
    assert.deepEqual(unassignedGroups.map(row => row.consumer_group_name), [
      'qa-notifications', 'qa-notifications-absent', 'qa-notifications-empty', 'qa-notifications-secondary', 'qa-notifications-shared',
    ], 'every matching subscription group gets a queue row even with no online consumers anywhere');
    assert.ok(unassignedGroups.every(row => row.consumer_id === null && row.consumer_assigned_queued_event === null && row.consumer_confirmed_queued_event === null && row.consumer_finalized_queued_event === null), 'all queue rows are unassigned with NULL lifecycle timestamps');
    await listener.query('SELECT 1');
    await delay(50);
    assert.equal(notices.length, beforeNoOnline, 'no online consumers means no notifications on any subscribed consumer channel');
    await client.query("DELETE FROM consumer_queues\nWHERE event_id = $1;", [noOnline]);
    // Restore only this probe's online recipients and use a final delivery as a notification barrier.
    for (const [group, consumer] of [['qa-notifications', consumers[1]], ['qa-notifications-secondary', consumers[0]], ['qa-notifications-shared', consumers[1]]])
    {
      await client.query("UPDATE\n  consumers\nSET\n  consumer_offline = NULL\nWHERE\n  consumer_group_name = $1\n  AND consumer_id = $2;", [group, consumer]);
    }
    await expectEvent({ sentinel: true }, [consumers[0], consumers[1]]);
    await listener.query('SELECT 1');
    await delay(50);
    assert.deepEqual(visible(notices), visible(expected), 'rollback, skipped insert and no-recipient publications emit no extra notices');
    assert.ok(notices.every(notice => notice.bytes < 8000), 'every notification obeys the byte limit');
    console.log('Queue notifications passed: mixed offline/unregistered and online groups, globally no online consumers, no subscriptions with committed events, versioned tuples/fallbacks, batch/partial-group atomicity and byte limits');
  }
  finally
  {
    try
    {
      if (writerConnected) await writer.query('ROLLBACK');
    }
    finally
    {
      await Promise.allSettled([writer.end(), listener.end()]);
    }
  }
}
