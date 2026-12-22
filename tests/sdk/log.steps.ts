import assert from 'node:assert/strict';
import { Given, Then, When } from 'quickpickle';
import * as sdk from '../../src/sdk/index.js';
import type { Login } from './logins.js';
import type { SdkWorld } from './world.js';
// The world defines the parameter type {login}, which the steps use.
import './world.js';

// The one text form of an event ID (RFC 0056).
const eventIdText = /^(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/u;

Given('the {login} registers a contract for aggregate {string} and event {string}', async (world: SdkWorld, login: Login, aggregate: string, event: string) =>
{
  await world.append(async () => sdk.registerContract(await world.as(login), { aggregate: world.name(aggregate), event, schema: { type: 'object' } }));
});

Given('the {login} registers an idempotent contract for aggregate {string} and event {string}', async (world: SdkWorld, login: Login, aggregate: string, event: string) =>
{
  await world.append(async () => sdk.registerContract(await world.as(login), { aggregate: world.name(aggregate), event, schema: { type: 'object' }, idempotent: true }));
});

// A second append to the same root: the result is the returned ID, and the first ID stays the
// event of the scenario.
When('the {login} appends event {string} to aggregate {string} with root {string} again, with body {string}', async (world: SdkWorld, login: Login, event: string, aggregate: string, root: string, body: string) =>
{
  await world.attempt(async () => sdk.logInsertWithRetry(await world.as(login), { aggregate: world.name(aggregate), root, event, version: '1.0', eventBody: JSON.parse(body) }));
});

Then('the SDK returns the ID of the first event', (world: SdkWorld) =>
{
  assert.equal(world.result<string>(), world.id);
});

Then('the first two event IDs are equal, and the third is another', (world: SdkWorld) =>
{
  const ids = world.result<string[]>();
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[2], ids[0]);
});

When('the {login} appends event {string} to aggregate {string} with root {string} and body {string}', async (world: SdkWorld, login: Login, event: string, aggregate: string, root: string, body: string) =>
{
  await world.append(async () => sdk.logInsertWithRetry(await world.as(login), { aggregate: world.name(aggregate), root, event, version: '1.0', eventBody: JSON.parse(body) }));
});

When('the {login} publishes event {string} to aggregate {string} with root {string} and body {string}', async (world: SdkWorld, login: Login, event: string, aggregate: string, root: string, body: string) =>
{
  await world.append(async () => sdk.logInsertAndQueueWithRetry(await world.as(login), { aggregate: world.name(aggregate), root, event, version: '1.0', eventBody: JSON.parse(body) }));
});

When('the {login} reads the event', async (world: SdkWorld, login: Login) =>
{
  await world.attempt(async () => sdk.eventRead(await world.as(login), world.id));
});

When('the {login} reads the event {string}', async (world: SdkWorld, login: Login, eventId: string) =>
{
  await world.attempt(async () => sdk.eventRead(await world.as(login), eventId));
});

Then('the event has aggregate {string}, root {string}, event {string} and version {string}', (world: SdkWorld, aggregate: string, root: string, event: string, version: string) =>
{
  const read = world.result<sdk.LoggedEvent | null>();
  assert.deepEqual([read?.eventId, read?.aggregate, read?.root, read?.event, read?.version], [world.id, world.name(aggregate), root, event, version]);
  assert.ok(read?.recordedAt instanceof Date, 'the event has the time of its append');
});

Then('the event has the body {string}', (world: SdkWorld, body: string) =>
{
  assert.deepEqual(world.result<sdk.LoggedEvent | null>()?.eventBody, JSON.parse(body));
});

Then('the event has the login {string} and the connection of the {login}', async (world: SdkWorld, user: string, login: Login) =>
{
  const read = world.result<sdk.LoggedEvent | null>();
  assert.equal(read?.pgSessionUser, `sdk_${user}`);
  assert.ok(read?.connectionId, 'the event has no connection');
  assert.equal(read?.connectionId, await sdk.connectionsCurrent(await world.as(login)));
});

Then('the event has event {string}', (world: SdkWorld, event: string) =>
{
  assert.equal(world.result<sdk.LoggedEvent | null>()?.event, event);
});

// The root of a coordination event is the normalized name, with the suffix of the scenario.
Then('the event has the root {string}', (world: SdkWorld, root: string) =>
{
  assert.equal(world.result<sdk.LoggedEvent | null>()?.root, world.name(root));
});

// The root of a contract event is aggregate.event.version, so the suffix is on the aggregate.
Then('the event has the root {string} of a contract', (world: SdkWorld, root: string) =>
{
  assert.equal(world.result<sdk.LoggedEvent | null>()?.root, root.replace(/^[^.]+/u, aggregate => world.name(aggregate)));
});

Then('the SDK returns null', (world: SdkWorld) =>
{
  assert.equal(world.result(), null);
});

Then('the SDK returns an event ID', (world: SdkWorld) =>
{
  assert.equal(typeof world.result(), 'string', 'the event ID is text');
  assert.match(String(world.result()), eventIdText);
});

Then('the call fails with SQLSTATE {string}', (world: SdkWorld, code: string) =>
{
  const error = world.error();
  assert.equal(error.code, code, error.message);
});

Then('the call fails with a message that contains {string}', (world: SdkWorld, text: string) =>
{
  assert.ok(world.error().message.includes(text), world.error().message);
});

const items = (roots: string[]): sdk.BatchItem[] => roots.map(root => ({ root, eventBody: { root } }));

When('the {login} appends a batch of event {string} to aggregate {string} with the roots {string}, {string} and {string}', async (world: SdkWorld, login: Login, event: string, aggregate: string, first: string, second: string, third: string) =>
{
  await world.attempt(async () => sdk.logInsertBatchWithRetry(await world.as(login), { aggregate: world.name(aggregate), event, version: '1.0', items: items([first, second, third]) }));
});

When('the {login} appends a batch of event {string} to aggregate {string} with the bodies {string} and {string}', async (world: SdkWorld, login: Login, event: string, aggregate: string, first: string, second: string) =>
{
  await world.attempt(async () => sdk.logInsertBatchWithRetry(await world.as(login), { aggregate: world.name(aggregate), event, version: '1.0', items: [{ root: '1', eventBody: JSON.parse(first) }, { root: '2', eventBody: JSON.parse(second) }] }));
});

When('the {login} publishes a batch of event {string} to aggregate {string} with the roots {string} and {string}', async (world: SdkWorld, login: Login, event: string, aggregate: string, first: string, second: string) =>
{
  await world.attempt(async () => sdk.logInsertAndQueueBatchWithRetry(await world.as(login), { aggregate: world.name(aggregate), event, version: '1.0', items: items([first, second]) }));
});

When('the {login} publishes a due batch of event {string} to aggregate {string} with the roots {string} and {string}', async (world: SdkWorld, login: Login, event: string, aggregate: string, first: string, second: string) =>
{
  const dueAt = new Date(Date.now() + 3_600_000);
  const deadlineAt = new Date(dueAt.getTime() + 60_000);
  await world.attempt(async () => sdk.logInsertAndQueueDueBatchWithRetry(await world.as(login), { aggregate: world.name(aggregate), event, version: '1.0', items: [{ ...items([first])[0]!, dueAt }, { ...items([second])[0]!, dueAt, deadlineAt }] }));
});

Then('the SDK returns {int} event IDs', (world: SdkWorld, count: number) =>
{
  const ids = world.result<string[]>();
  assert.equal(ids.length, count);
  for (const id of ids)
  {
    assert.equal(typeof id, 'string', 'each event ID is text');
    assert.match(id, eventIdText);
  }
});

Then('the {login} reads the events of the batch with the roots {string}, {string} and {string}, in this order', async (world: SdkWorld, login: Login, first: string, second: string, third: string) =>
{
  const ids = world.result<string[]>();
  assert.deepEqual([...ids].sort(), ids, 'the event IDs do not have the order of the items');
  const reader = await world.as(login);
  const read = await Promise.all(ids.map(async id => sdk.eventRead(reader, id)));
  assert.deepEqual(read.map(event => [event?.root, event?.eventBody]), [first, second, third].map(root => [root, { root }]));
});
