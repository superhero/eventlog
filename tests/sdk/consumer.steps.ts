import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import type { ClientBase } from 'pg';
import { Given, Then, When } from 'quickpickle';
import * as sdk from '../../src/sdk/index.js';
import { query } from '../../src/sdk/serial.js';
import type { Login } from './logins.js';
import type { SdkWorld } from './world.js';
// The world defines the parameter type {login}, which the steps use.
import './world.js';

const day = 86_400_000;
const largeBody = (bytes: number) => ({ text: 'x'.repeat(bytes) });

// One repeated character: the root is in the primary key of aggregates, and a btree entry
// holds about 2700 bytes after compression.
const largeRoot = (bytes: number) => 'r'.repeat(bytes);

// The groups that a scenario adds to the group of the Background, by world, in name order.
const moreGroups = new WeakMap<SdkWorld, string[]>();

function consumerId(world: SdkWorld): string
{
  assert.ok(world.consumerId, 'the consumer did not identify its connection');
  return world.consumerId;
}

function consumerChannel(world: SdkWorld): string
{
  assert.ok(world.channel, 'the consumer did not identify its connection');
  return world.channel;
}

// Listen before the registration, because a registration can assign work at once (SOP 0010).
Given('the consumer identifies its connection, listens, and registers in group {string}', async (world: SdkWorld, group: string) =>
{
  const consumer = await world.as('consumer');
  const { connectionId, channel } = await sdk.connectionsIdentify(consumer);
  world.consumerId = connectionId;
  world.channel = channel;
  await sdk.listen(consumer, channel, notification => void world.notifications.push(notification), error => void world.listenErrors.push(error), notification => void world.unregistrations.push(notification));
  await sdk.consumersRegisterWithRetry(consumer, world.name(group));
});

When('the consumer identifies its connection again', async (world: SdkWorld) =>
{
  await world.attempt(async () => sdk.connectionsIdentify(await world.as('consumer')));
});

Then('the consumer gets the same ID and the same channel', (world: SdkWorld) =>
{
  assert.deepEqual(world.result(), { connectionId: consumerId(world), channel: consumerChannel(world) });
});

// Another login that knows the consumer ID (ADR E03). LISTEN needs no privilege.
When('the reader listens on the channel "consumer_" and the consumer ID', async (world: SdkWorld) =>
{
  const reader = await world.as('reader');
  const guessed = `consumer_${consumerId(world)}`;
  reader.on('notification', notice => void world.overheard.push({ channel: notice.channel, payload: notice.payload }));
  await reader.query(`LISTEN ${reader.escapeIdentifier(guessed)}`);
});

// Silence needs a barrier (SOP 0021, step 5): PostgreSQL delivers the notifications of
// different transactions in commit order. The barrier comes on the same channel after the
// notification of the consumer, so the reader would have that notification before it.
Then('the reader gets nothing on that channel before a later notification on it', async (world: SdkWorld) =>
{
  const channel = `consumer_${consumerId(world)}`;
  await (await world.as('writer')).query('SELECT pg_catalog.pg_notify($1, $2)', [channel, 'barrier']);
  const deadline = Date.now() + 10_000;
  while (!world.overheard.some(notice => notice.payload === 'barrier'))
  {
    assert.ok(Date.now() < deadline, `no barrier on ${channel}: ${JSON.stringify(world.overheard)}`);
    await new Promise(done => setTimeout(done, 25));
  }
  assert.deepEqual(world.overheard, [{ channel, payload: 'barrier' }]);
});

Then('the channel of the consumer has a random token, and no consumer ID', (world: SdkWorld) =>
{
  const channel = consumerChannel(world);
  assert.match(channel, /^consumer_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
});

// The consumer ID is the ID of the "connection registered" event, so each reader can ask for it.
Then('the reader and the administrator read the connection event of the consumer without the channel token', async (world: SdkWorld) =>
{
  const id = consumerId(world);
  const token = consumerChannel(world).slice('consumer_'.length);
  const event = await sdk.eventRead(await world.as('reader'), id);
  const [listed] = await sdk.aggregateReadEvents(await world.as('administrator'), { aggregate: 'system connection', root: id });
  for (const read of [event, listed])
  {
    assert.ok(read, `no connection event ${id}`);
    assert.deepEqual(Object.keys(read.eventBody as object).sort(), ['pg_backend_pid', 'pg_backend_start']);
    assert.equal(JSON.stringify(read).includes(token), false, `the token is in the read: ${JSON.stringify(read)}`);
  }
});

Then('the current connection of the consumer is that ID', async (world: SdkWorld) =>
{
  assert.equal(await sdk.connectionsCurrent(await world.as('consumer')), consumerId(world));
});

When('the {login} subscribes group {string} to aggregate {string} and event {string}', async (world: SdkWorld, login: Login, group: string, aggregate: string, event: string) =>
{
  await world.append(async () => sdk.registerSubscription(await world.as(login), { consumerGroupName: world.name(group), aggregate: world.name(aggregate), event, version: '1.0' }));
});

When('the {login} publishes event {string} to aggregate {string} with root {string} and a body of {int} bytes', async (world: SdkWorld, login: Login, event: string, aggregate: string, root: string, bytes: number) =>
{
  await world.append(async () => sdk.logInsertAndQueueWithRetry(await world.as(login), { aggregate: world.name(aggregate), root, event, version: '1.0', eventBody: largeBody(bytes) }));
});

When('the {login} publishes event {string} to aggregate {string} with root {string}, due tomorrow', async (world: SdkWorld, login: Login, event: string, aggregate: string, root: string) =>
{
  const dueAt = new Date(Date.now() + day);
  world.dueAt = dueAt;
  await world.append(async () => sdk.logInsertAndQueueDueWithRetry(await world.as(login), { aggregate: world.name(aggregate), root, event, version: '1.0', eventBody: {}, dueAt, deadlineAt: new Date(dueAt.getTime() + 60_000) }));
});

Given('the consumer gets the notification', async (world: SdkWorld) =>
{
  await world.notification(world.id);
});

Then('the consumer gets a notification with root {string} and body {string}', async (world: SdkWorld, root: string, body: string) =>
{
  const notification = await world.notification(world.id);
  assert.deepEqual([notification.root, notification.eventBody, notification.bodyLeftOut], [root, JSON.parse(body), false]);
});

Then('the notification lists group {string}', async (world: SdkWorld, group: string) =>
{
  assert.deepEqual((await world.notification(world.id)).groups, [world.name(group)]);
});

Then('the consumer gets a notification without its body', async (world: SdkWorld) =>
{
  const notification = await world.notification(world.id);
  assert.deepEqual([notification.bodyLeftOut, notification.eventBody], [true, undefined]);
});

Then('the consumer completes the notification with the body of {int} bytes and group {string}', async (world: SdkWorld, bytes: number, group: string) =>
{
  const complete = await sdk.completeNotification(await world.as('consumer'), await world.as('reader'), await world.notification(world.id));
  assert.deepEqual(complete.eventBody, largeBody(bytes));
  assert.deepEqual(complete.groups, [world.name(group)]);
});

// NOTIFY takes fewer than 8000 bytes (lineage/0044). The JSON text of a root of 9000 bytes is
// above that limit alone, so the server leaves out the body and the names: form 3 of SOP
// 0010, step 5. That form has 100 bytes with the group of the Background.
When('the {login} publishes event {string} to aggregate {string} with a root of {int} bytes and body {string}', async (world: SdkWorld, login: Login, event: string, aggregate: string, bytes: number, body: string) =>
{
  await world.append(async () => sdk.logInsertAndQueueWithRetry(await world.as(login), { aggregate: world.name(aggregate), root: largeRoot(bytes), event, version: '1.0', eventBody: JSON.parse(body) }));
});

// The smallest form has 82 bytes without the groups, and each name adds its length and 4
// bytes (lineage/0075). 30 names of 300 characters and the group of the Background give 9220
// bytes, so the groups do not fit. A name of 300 characters fits a btree entry as it is.
// The numbers have one width, so the build order is the name order.
Given('the {login} subscribes {int} more groups, with names of {int} characters, to aggregate {string} and event {string}, and the consumer registers in each', async (world: SdkWorld, login: Login, count: number, length: number, aggregate: string, event: string) =>
{
  const width = String(count).length;
  const names = Array.from({ length: count }, (_, index) => world.name(`wide-${String(index + 1).padStart(width, '0')}`).padEnd(length, 'g'));
  moreGroups.set(world, names);
  await sdk.registerSubscriptions(await world.as(login), names.map(name => ({ consumerGroupName: name, aggregate: world.name(aggregate), event, version: '1.0' })));
  const consumer = await world.as('consumer');
  for (const name of names) await sdk.consumersRegisterWithRetry(consumer, name);
});

// The values that show the form of a notification, as the listener got them. Without this
// check, a scenario also passes on a form that leaves out less.
function form(notification: sdk.EventNotification): unknown[]
{
  return [notification.aggregate, notification.root, notification.event, notification.eventBody, notification.bodyLeftOut, notification.groups, notification.attempt];
}

Then('the consumer gets a notification without its body and its names, with group {string}', async (world: SdkWorld, group: string) =>
{
  assert.deepEqual(form(await world.notification(world.id)), [null, null, null, undefined, true, [world.name(group)], 1]);
});

Then('the consumer gets a notification without its body, its names and its groups', async (world: SdkWorld) =>
{
  assert.deepEqual(form(await world.notification(world.id)), [null, null, null, undefined, true, null, 1]);
});

// No step confirms before the completion: the read of the groups leaves out the confirmed ones.
async function assertComplete(world: SdkWorld, aggregate: string, bytes: number, event: string, body: string, groups: string[]): Promise<void>
{
  const complete = await sdk.completeNotification(await world.as('consumer'), await world.as('reader'), await world.notification(world.id));
  assert.deepEqual(complete, { eventId: world.id, aggregate: world.name(aggregate), root: largeRoot(bytes), event, version: '1.0', eventBody: JSON.parse(body), groups, attempt: 1 });
}

Then('the consumer completes the notification with aggregate {string}, the root of {int} bytes, event {string}, body {string} and group {string}', async (world: SdkWorld, aggregate: string, bytes: number, event: string, body: string, group: string) =>
{
  await assertComplete(world, aggregate, bytes, event, body, [world.name(group)]);
});

Then('the consumer completes the notification with aggregate {string}, the root of {int} bytes, event {string}, body {string}, group {string} and the {int} more groups, in name order', async (world: SdkWorld, aggregate: string, bytes: number, event: string, body: string, group: string, count: number) =>
{
  const more = moreGroups.get(world);
  assert.equal(more?.length, count, 'the scenario did not add these groups');
  await assertComplete(world, aggregate, bytes, event, body, [world.name(group), ...more ?? []]);
});

Then('the unconfirmed list of group {string} has the event, with a latency in milliseconds', async (world: SdkWorld, group: string) =>
{
  const list = await sdk.consumerQueueReadUnconfirmed(await world.as('reader'), { groupFilter: world.name(group), consumerFilter: consumerId(world) });
  assert.deepEqual(list.map(work => work.eventId), [world.id]);
  assert.equal(typeof list[0]?.latencyMilliseconds, 'number');
  assert.ok(list[0]?.consumerAssignedQueuedEvent instanceof Date);
});

Then('the consumer reads group {string} for the event', async (world: SdkWorld, group: string) =>
{
  assert.deepEqual(await sdk.consumerQueueReadGroups(await world.as('consumer'), world.id), [world.name(group)]);
});

When('the consumer confirms the event in group {string}', async (world: SdkWorld, group: string) =>
{
  await world.attempt(async () => sdk.consumersConfirmWithRetry(await world.as('consumer'), world.name(group), world.id));
});

When('the consumer finalizes the event in group {string}', async (world: SdkWorld, group: string) =>
{
  await world.attempt(async () => sdk.consumersFinalizeWithRetry(await world.as('consumer'), world.name(group), world.id));
});

When('the consumer handles the event as a dead letter in group {string}', async (world: SdkWorld, group: string) =>
{
  await world.attempt(async () => sdk.consumersHandleDeadLetterWithRetry(await world.as('consumer'), world.name(group), world.id));
});

When('the consumer unregisters from group {string}', async (world: SdkWorld, group: string) =>
{
  await world.attempt(async () => sdk.consumersUnregisterWithRetry(await world.as('consumer'), world.name(group)));
});

Then('the ongoing list of group {string} has the event of this consumer', async (world: SdkWorld, group: string) =>
{
  world.result();
  const list = await sdk.consumerQueueReadOngoing(await world.as('reader'), { groupFilter: world.name(group) });
  assert.deepEqual(list.map(work => [work.eventId, work.consumerId]), [[world.id, consumerId(world)]]);
  assert.ok(list[0]?.consumerConfirmedQueuedEvent instanceof Date);
});

Then('the ongoing list of group {string} is empty', async (world: SdkWorld, group: string) =>
{
  world.result();
  assert.deepEqual(await sdk.consumerQueueReadOngoing(await world.as('reader'), { groupFilter: world.name(group) }), []);
});

Then('the unassigned list of aggregate {string} has the event, due tomorrow', async (world: SdkWorld, aggregate: string) =>
{
  const list = await sdk.consumerQueueReadUnassigned(await world.as('reader'), { aggregateFilter: world.name(aggregate), rowLimit: 10 });
  assert.deepEqual(list.map(work => work.eventId), [world.id]);
  assert.equal(list[0]?.consumerDueQueuedEvent?.getTime(), world.dueAt?.getTime());
  assert.equal(typeof list[0]?.latencyMilliseconds, 'number');
});

Then('the expired list of group {string} is empty', async (world: SdkWorld, group: string) =>
{
  assert.deepEqual(await sdk.consumerQueueReadExpired(await world.as('reader'), { groupFilter: world.name(group) }), []);
});

Then('the dead-letter list of group {string} is empty', async (world: SdkWorld, group: string) =>
{
  assert.deepEqual(await sdk.consumerQueueReadDeadLetters(await world.as('reader'), { groupFilter: world.name(group) }), []);
});

When('the {login} unregisters the consumer from group {string}', async (world: SdkWorld, login: Login, group: string) =>
{
  await world.append(async () => sdk.consumersUnregisterOtherWithRetry(await world.as(login), world.name(group), consumerId(world)));
});

Then('the consumer gets an unregistration from group {string} by the connection of the {login}', async (world: SdkWorld, group: string, login: Login) =>
{
  const notification = await world.unregistration(world.id);
  assert.deepEqual([notification.consumerGroupName, notification.consumerId, notification.connectionId], [world.name(group), consumerId(world), await sdk.connectionsCurrent(await world.as(login))]);
});

Then('the consumer gets no unregistration', async (world: SdkWorld) =>
{
  world.result();
  await new Promise(done => setTimeout(done, 200));
  assert.deepEqual(world.unregistrations, []);
});

When('the {login} subscribes group {string} to aggregate {string} and event {string}, with recovery mode {string} and limit {int}', async (world: SdkWorld, login: Login, group: string, aggregate: string, event: string, recoveryMode: sdk.RecoveryMode, recoveryLimit: number) =>
{
  await world.append(async () => sdk.registerSubscription(await world.as(login), { consumerGroupName: world.name(group), aggregate: world.name(aggregate), event, version: '1.0', recoveryMode, recoveryLimit }));
});

Given('the consumer registers in group {string}', async (world: SdkWorld, group: string) =>
{
  await sdk.consumersRegisterWithRetry(await world.as('consumer'), world.name(group));
});

Given('the consumer gets the notification with attempt {int}', async (world: SdkWorld, attempt: number) =>
{
  assert.equal((await world.notification(world.id)).attempt, attempt);
});

// The client ends the connection. The server process ends after it, so the step waits until
// pg_stat_activity no longer lists it: only then does the next assignment find the closure.
When('the connection of the consumer closes', async (world: SdkWorld) =>
{
  const consumer = await world.as('consumer');
  const pid = (await consumer.query<{ pid: number }>('SELECT pg_catalog.pg_backend_pid() AS pid')).rows[0]?.pid;
  assert.ok(pid, 'the consumer has no server process');
  await world.disconnect('consumer');
  const owner = await world.as('owner');
  const deadline = Date.now() + 10_000;
  while ((await owner.query('SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid = $1', [pid])).rowCount)
  {
    assert.ok(Date.now() < deadline, `the server process ${pid} of the consumer did not end`);
    await new Promise(done => setTimeout(done, 50));
  }
});

// The sequence of the event IDs moves above 2^53 one time, so this scenario and the next ones get
// such IDs. Only the owner can move it.
const aboveDoublePrecision = 2n ** 53n + 1000n;
Given('the event IDs of the database are above 2^53', async (world: SdkWorld) =>
{
  const owner = await world.as('owner');
  await owner.query("SELECT\n  pg_catalog.setval('log_event_id', GREATEST ($1::BIGINT, (SELECT s.last_value FROM log_event_id AS s)));", [aboveDoublePrecision.toString()]);
});

const aboveText = (id: unknown, label: string): void =>
{
  assert.equal(typeof id, 'string', `${label} is text`);
  assert.ok(BigInt(id as string) > 2n ** 53n, `${label} ${String(id)} is above 2^53`);
};

Then('the event ID, the consumer ID, the notification, the read of the event and the unconfirmed list give each ID as the same text above 2^53', async (world: SdkWorld) =>
{
  aboveText(world.id, 'the event ID of the append');
  aboveText(world.consumerId, 'the consumer ID');
  const notification = await world.notification(world.id);
  assert.equal(notification.eventId, world.id, 'the notification gives the ID of the append');
  const read = await sdk.eventRead(await world.as('reader'), world.id);
  assert.equal(read?.eventId, world.id, 'the read gives the ID of the append');
  const list = await sdk.consumerQueueReadUnconfirmed(await world.as('reader'), { groupFilter: world.name('billing'), consumerFilter: world.consumerId });
  assert.deepEqual(list.map(work => [work.eventId, work.consumerId]), [[world.id, world.consumerId]], 'the unconfirmed list gives the IDs of the append and the consumer');
});

Then('a batch of the publisher gives its event IDs as text above 2^53', async (world: SdkWorld) =>
{
  const ids = await sdk.logInsertAndQueueBatchWithRetry(await world.as('publisher'), { aggregate: world.name('order'), event: 'placed', version: '1.0', items: [{ root: 'big-1', eventBody: {} }, { root: 'big-2', eventBody: {} }] });
  assert.equal(ids.length, 2);
  for (const id of ids) aboveText(id, 'an event ID of the batch');
  assert.equal(BigInt(ids[1] as string) - BigInt(ids[0] as string) > 0n, true, 'the IDs keep their order');
});

// A new connection is a new consumer (ADR B05).
When('the consumer connects again, listens, and registers in group {string}', async (world: SdkWorld, group: string) =>
{
  const consumer = await world.as('consumer');
  const { connectionId, channel } = await sdk.connectionsIdentify(consumer);
  world.consumerId = connectionId;
  world.channel = channel;
  await sdk.listen(consumer, channel, notification => void world.notifications.push(notification), error => void world.listenErrors.push(error));
  await sdk.consumersRegisterWithRetry(consumer, world.name(group));
});

Then('the consumer gets the notification with attempt {int}, for group {string}', async (world: SdkWorld, attempt: number, group: string) =>
{
  const notification = await world.notification(world.id, attempt);
  assert.deepEqual(notification.groups, [world.name(group)]);
});

Then('the consumer completes the notification with attempt {int}', async (world: SdkWorld, attempt: number) =>
{
  const complete = await sdk.completeNotification(await world.as('consumer'), await world.as('reader'), await world.notification(world.id, attempt));
  assert.equal(complete.attempt, attempt);
});

// The handlers of overlapping notifications (SOP 0010, step 5), and the cost of the chain of a
// client (src/sdk/serial.ts). The state of a scenario, by world.
interface Overlap
{
  published: string[];
  results: { eventId: string; groups: string[]; confirmed: string; finalized: string }[];
  errors: unknown[];
  current: (string | null)[];
  failed?: unknown;
  // The statements that the consumer client has now, and the most at one time.
  active: number;
  most: number;
  restore: () => void;
}

const overlaps = new WeakMap<SdkWorld, Overlap>();

function overlap(world: SdkWorld): Overlap
{
  const found = overlaps.get(world);
  assert.ok(found, 'the consumer does not listen with the handlers of this scenario');
  return found;
}

// Each handler awaits its SDK calls, as a consumer of SOP 0010 does. The handler of a new
// notification starts while the handler of the last one still finalizes. A count around the
// query function of the client shows how many statements it had at one time.
Given('the consumer listens with handlers that complete, confirm and finalize each event', async (world: SdkWorld) =>
{
  const consumer = await world.as('consumer');
  const reader = await world.as('reader');
  const group = world.name('billing');
  const id = consumerId(world);
  const original = consumer.query.bind(consumer) as (...values: unknown[]) => Promise<unknown>;
  const state: Overlap = {
    published: [], results: [], errors: [], current: [], active: 0, most: 0,
    restore: () =>
    {
      delete (consumer as unknown as { query?: unknown }).query;
    },
  };
  overlaps.set(world, state);
  const settle = (): void => void (state.active -= 1);
  (consumer as unknown as { query: (...values: unknown[]) => Promise<unknown> }).query = (...values: unknown[]) =>
  {
    state.active += 1;
    state.most = Math.max(state.most, state.active);
    const result = original(...values);
    result.then(settle, settle);
    return result;
  };
  await sdk.listen(consumer, consumerChannel(world), async notification =>
  {
    const work = await sdk.completeNotification(consumer, reader, notification);
    const confirmed = await sdk.consumersConfirmWithRetry(consumer, group, work.eventId);
    const finalized = await sdk.consumersFinalizeWithRetry(consumer, group, work.eventId);
    state.results.push({ eventId: work.eventId, groups: work.groups, confirmed, finalized });
  }, error => void state.errors.push(error));
});

When('the publisher publishes {int} events {string} to aggregate {string}, {int} without their body in the notification, while the consumer sends other SDK calls and a failed call', async (world: SdkWorld, count: number, event: string, aggregate: string, large: number) =>
{
  const state = overlap(world);
  const consumer = await world.as('consumer');
  const publisher = await world.as('publisher');
  try
  {
    const others = Promise.all(Array.from({ length: count }, () => sdk.connectionsCurrent(consumer)));
    const failed = sdk.consumersConfirmWithRetry(consumer, world.name('billing'), '999999999999999999').then(() => undefined, (error: unknown) => error);
    for (let index = 0; index < count; index += 1) state.published.push(await sdk.logInsertAndQueueWithRetry(publisher, { aggregate: world.name(aggregate), root: `root-${index}`, event, version: '1.0', eventBody: index < large ? largeBody(9000) : { index } }));
    [state.current, state.failed] = await Promise.all([others, failed]);
    const deadline = Date.now() + 20_000;
    while (state.results.length < count && !state.errors.length && Date.now() < deadline) await new Promise(done => setTimeout(done, 50));
  }
  finally
  {
    state.restore();
  }
  await world.attempt(async () => state.results.length);
});

Then('each call gives its own result, and the failed call gives its own error', (world: SdkWorld) =>
{
  const state = overlap(world);
  assert.deepEqual(state.errors, []);
  assert.deepEqual(state.results.map(result => result.eventId).sort(), [...state.published].sort());
  for (const result of state.results)
  {
    assert.deepEqual(result.groups, [world.name('billing')]);
    assert.match(result.confirmed, /^[1-9][0-9]*$/u);
    assert.match(result.finalized, /^[1-9][0-9]*$/u);
  }
  assert.equal(new Set(state.results.flatMap(result => [result.confirmed, result.finalized])).size, state.results.length * 2);
  assert.deepEqual(state.current, state.current.map(() => consumerId(world)));
  assert.ok(state.failed instanceof Error, 'the confirmation of an unknown event did not fail');
  assert.match((state.failed as { code?: string }).code ?? '', /^[0-9A-Z]{5}$/u, `the failed call has no SQLSTATE: ${String(state.failed)}`);
});

// The count is the guard, not the warning of node-postgres: pg emits that warning with
// util.deprecate, so it shows only once in each process.
Then('the consumer client ran one statement at a time', (world: SdkWorld) =>
{
  const state = overlap(world);
  assert.equal(state.most, 1, `the consumer client had ${state.most} statements at one time`);
});

// The cost of the chain: isolated, on a client that answers at once, and overall, on the
// consumer connection. Each case runs the calls one after the other (an empty chain), and all
// at once (a full chain). The test reports the numbers and asserts no time limit, because the
// machine load changes them.
interface ChainCost
{
  isolated: { direct: number; empty: number; full: number };
  overall: { direct: number; empty: number; full: number };
}

const costs = new WeakMap<SdkWorld, ChainCost>();

async function timed(count: number, call: () => Promise<unknown>, atOnce: boolean): Promise<number>
{
  const start = performance.now();
  if (atOnce) await Promise.all(Array.from({ length: count }, call));
  else for (let index = 0; index < count; index += 1) await call();
  return (performance.now() - start) * 1000 / count;
}

When('the test runs {int} calls on a client that answers at once, and {int} calls on the consumer connection, through the chain and without it', async (world: SdkWorld, isolatedCount: number, overallCount: number) =>
{
  const answer = { rows: [] };
  const instant = { query: () => Promise.resolve(answer) } as unknown as ClientBase;
  const consumer = await world.as('consumer');
  const text = 'SELECT connections_current () AS connection_id';
  // A first round warms up the JIT compiler. Only the second round counts.
  let isolated = { direct: 0, empty: 0, full: 0 };
  for (let round = 0; round < 2; round += 1)
  {
    isolated = {
      direct: await timed(isolatedCount, () => instant.query(text), false),
      empty: await timed(isolatedCount, () => query(instant, text), false),
      full: await timed(isolatedCount, () => query(instant, text), true),
    };
  }
  const overall = {
    direct: await timed(overallCount, () => consumer.query(text), false),
    empty: await timed(overallCount, () => sdk.connectionsCurrent(consumer), false),
    full: await timed(overallCount, () => sdk.connectionsCurrent(consumer), true),
  };
  costs.set(world, { isolated, overall });
  await world.attempt(async () => overall);
});

Then('the test reports the cost of the chain for each call', (world: SdkWorld) =>
{
  const cost = costs.get(world);
  assert.ok(cost, 'the test did not measure the chain');
  const show = (values: { direct: number; empty: number; full: number }): string => `without the chain ${values.direct.toFixed(2)} µs, empty chain ${values.empty.toFixed(2)} µs, full chain ${values.full.toFixed(2)} µs`;
  console.log(`the chain of a client, for each call: isolated: ${show(cost.isolated)}; overall: ${show(cost.overall)}`);
});

// The two events of a scenario of the admission, and what its wait did.
const admissions = new WeakMap<SdkWorld, { first: string; second: string; waits: number; error?: unknown }>();
const admission = (world: SdkWorld): { first: string; second: string; waits: number; error?: unknown } =>
{
  const state = admissions.get(world);
  assert.ok(state, 'the scenario published no events');
  return state;
};

Given('the publisher publishes 2 events {string} to aggregate {string}, and the consumer confirms the first', async (world: SdkWorld, event: string, aggregate: string) =>
{
  const publisher = await world.as('publisher');
  const publish = () => sdk.logInsertAndQueueWithRetry(publisher, { aggregate: world.name(aggregate), root: '1', event, version: '1.0', eventBody: {} });
  const [first, second] = [await publish(), await publish()];
  await sdk.consumersConfirmWithRetry(await world.as('consumer'), world.name('billing'), first);
  admissions.set(world, { first, second, waits: 0 });
});

When('the consumer confirms the second when it is admitted, and finalizes the first during the wait', async (world: SdkWorld) =>
{
  const state = admission(world);
  const consumer = await world.as('consumer');
  await world.append(async () =>
  {
    await sdk.confirmWhenAdmitted(consumer, world.name('billing'), state.second, {
      wait: async () =>
      {
        state.waits += 1;
        await sdk.consumersFinalizeWithRetry(consumer, world.name('billing'), state.first);
      },
    });
    return state.second;
  });
});

Then('the confirmation waited one time', (world: SdkWorld) =>
{
  assert.equal(admission(world).waits, 1);
});

When('the consumer confirms the second when it is admitted, and its signal stops the wait', async (world: SdkWorld) =>
{
  const state = admission(world);
  const controller = new AbortController();
  // The default wait gets the signal, so its long pause ends at once.
  const pending = sdk.confirmWhenAdmitted(await world.as('consumer'), world.name('billing'), state.second, { pauseMilliseconds: 600_000, signal: controller.signal })
    .then(() => undefined, (error: unknown) => error);
  setImmediate(() => controller.abort());
  state.error = await pending;
});

Then('the wait ends with an abort, and the second event is unconfirmed', async (world: SdkWorld) =>
{
  const state = admission(world);
  assert.equal((state.error as Error | undefined)?.name, 'AbortError');
  const unconfirmed = await sdk.consumerQueueReadUnconfirmed(await world.as('reader'), { groupFilter: world.name('billing') });
  assert.deepEqual(unconfirmed.map(work => work.eventId), [state.second]);
});
