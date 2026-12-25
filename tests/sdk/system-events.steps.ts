import assert from 'node:assert/strict';
import { Then, When } from 'quickpickle';
import * as sdk from '../../src/sdk/index.js';
import type { Login } from './logins.js';
import type { SdkWorld } from './world.js';
// The world defines the parameter type {login}, which the steps use.
import './world.js';

// A function name must be an identifier, so its suffix follows an underscore.
const functionName = (world: SdkWorld, name: string) => `${name}_${world.suffix}`;

When('the {login} removes version {string} of the contract for aggregate {string} and event {string}', async (world: SdkWorld, login: Login, version: string, aggregate: string, event: string) =>
{
  await world.append(async () => sdk.removeContract(await world.as(login), { aggregate: world.name(aggregate), event, version }));
});

When('the {login} removes the subscription of group {string} to aggregate {string} and event {string}', async (world: SdkWorld, login: Login, group: string, aggregate: string, event: string) =>
{
  await world.append(async () => sdk.removeSubscription(await world.as(login), { consumerGroupName: world.name(group), aggregate: world.name(aggregate), event, version: '1.0' }));
});

When('the {login} paces group {string} to {int} events in {int} second(s)', async (world: SdkWorld, login: Login, group: string, events: number, seconds: number) =>
{
  await world.append(async () => sdk.paceConsumerGroup(await world.as(login), { consumerGroupName: world.name(group), events, seconds }));
});

When('the {login} unpaces group {string}', async (world: SdkWorld, login: Login, group: string) =>
{
  await world.append(async () => sdk.unpaceConsumerGroup(await world.as(login), world.name(group)));
});

When('the {login} limits group {string} to {int} ongoing and {int} unfinished events for each consumer', async (world: SdkWorld, login: Login, group: string, ongoing: number, unfinished: number) =>
{
  await world.append(async () => sdk.limitConsumerGroup(await world.as(login), { consumerGroupName: world.name(group), consumerOngoing: ongoing, consumerUnfinished: unfinished }));
});

When('the {login} removes the limits of group {string}', async (world: SdkWorld, login: Login, group: string) =>
{
  await world.append(async () => sdk.unlimitConsumerGroup(await world.as(login), world.name(group)));
});

When('the {login} registers schedule {string} of event {string} to aggregate {string} with root {string}', async (world: SdkWorld, login: Login, schedule: string, event: string, aggregate: string, root: string) =>
{
  await world.append(async () => sdk.registerSchedule(await world.as(login), {
    scheduleName: world.name(schedule), aggregate: world.name(aggregate), root, event, version: '1.0', body: {},
    dueAt: new Date(Date.now() + 86_400_000), intervalSeconds: 86_400, deadlineSeconds: 3600,
  }));
});

When('the {login} removes schedule {string}', async (world: SdkWorld, login: Login, schedule: string) =>
{
  await world.append(async () => sdk.removeSchedule(await world.as(login), world.name(schedule)));
});

When('the {login} creates function {string}', async (world: SdkWorld, login: Login, name: string) =>
{
  const routine = functionName(world, name);
  await world.append(async () => sdk.appendStructureEvent(await world.as(login), 'function created', { name: routine, definition: `CREATE FUNCTION ${routine} () RETURNS INTEGER LANGUAGE sql AS $$ SELECT 42 $$;` }));
});

When('the {login} drops function {string}', async (world: SdkWorld, login: Login, name: string) =>
{
  const routine = functionName(world, name);
  await world.append(async () => sdk.appendStructureEvent(await world.as(login), 'function dropped', { name: routine, definition: `DROP FUNCTION ${routine} ();` }));
});

// The owner reads the catalog, because the client roles cannot call the new function.
Then('function {string} returns {int}', async (world: SdkWorld, name: string, value: number) =>
{
  world.result();
  const owner = await world.as('owner');
  assert.equal((await owner.query(`SELECT ${functionName(world, name)} () AS value`)).rows[0]?.value, value);
});

Then('function {string} does not exist', async (world: SdkWorld, name: string) =>
{
  world.result();
  const owner = await world.as('owner');
  assert.equal((await owner.query('SELECT pg_catalog.to_regproc($1) AS routine', [functionName(world, name)])).rows[0]?.routine, null);
});

When('the {login} schedules index {string} with the definition {string}', async (world: SdkWorld, login: Login, index: string, definition: string) =>
{
  await world.attempt(async () => sdk.concurrentIndexesScheduleWithRetry(await world.as(login), index, 'drop', definition));
});

When('the {login} registers the contracts for aggregate {string} and the events {string} and {string} in bulk', async (world: SdkWorld, login: Login, aggregate: string, first: string, second: string) =>
{
  await world.attempt(async () => sdk.registerContracts(await world.as(login), [first, second].map(event => ({ aggregate: world.name(aggregate), event, schema: { type: 'object' } }))));
});

When('the {login} subscribes the groups {string} and {string} to aggregate {string} and event {string} in bulk', async (world: SdkWorld, login: Login, first: string, second: string, aggregate: string, event: string) =>
{
  await world.attempt(async () => sdk.registerSubscriptions(await world.as(login), [first, second].map(group => ({ consumerGroupName: world.name(group), aggregate: world.name(aggregate), event, version: '1.*' }))));
});

// The root of a contract event is aggregate.event.version, so the suffix is on the aggregate.
Then('the {login} reads the events of the bulk with the roots {string} and {string} of a contract', async (world: SdkWorld, login: Login, first: string, second: string) =>
{
  const reader = await world.as(login);
  const read = await Promise.all(world.result<string[]>().map(async id => sdk.eventRead(reader, id)));
  assert.deepEqual(read.map(event => event?.root), [first, second].map(root => root.replace(/^[^.]+/u, aggregate => world.name(aggregate))));
});
