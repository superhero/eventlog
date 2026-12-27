import assert from 'node:assert/strict';
import { Then, When } from 'quickpickle';
import * as sdk from '../../src/sdk/index.js';
import type { Login } from './logins.js';
import type { SdkWorld } from './world.js';
// The world defines the parameter type {login}, which the steps use.
import './world.js';

// The UTC day of the statistics, as YYYY-MM-DD.
const today = (): string => new Date().toISOString().slice(0, 10);

Then('the administrator reads the contract {string} {word} of aggregate {string}, in the format {word}, not idempotent', async (world: SdkWorld, event: string, version: string, aggregate: string, format: string) =>
{
  const contracts = await sdk.structureReadContracts(await world.as('administrator'));
  assert.deepEqual(contracts.filter(contract => contract.aggregate === world.name(aggregate)), [{ aggregate: world.name(aggregate), event, version, format, schema: { type: 'object' }, idempotent: false }]);
});

Then('the administrator reads the subscription of group {string} to aggregate {string}, event {string} and version {string}, with recovery mode {string} and limit {int}', async (world: SdkWorld, group: string, aggregate: string, event: string, version: string, recoveryMode: string, recoveryLimit: number) =>
{
  const subscriptions = await sdk.structureReadSubscriptions(await world.as('administrator'));
  assert.deepEqual(subscriptions.filter(subscription => subscription.consumerGroupName === world.name(group)),
    [{ consumerGroupName: world.name(group), aggregatePattern: world.name(aggregate), eventPattern: event, versionPattern: version, recoveryMode, recoveryLimit }]);
});

Then('the administrator reads the pace of group {string}: {int} events in {int} seconds', async (world: SdkWorld, group: string, events: number, seconds: number) =>
{
  world.result();
  const paces = await sdk.structureReadPaces(await world.as('administrator'));
  assert.deepEqual(paces.filter(pace => pace.consumerGroupName === world.name(group)), [{ consumerGroupName: world.name(group), paceEvents: events, paceSeconds: seconds }]);
});

Then('the administrator reads the limits of group {string}: {int} ongoing and {int} unfinished events for each consumer', async (world: SdkWorld, group: string, ongoing: number, unfinished: number) =>
{
  const limits = await sdk.structureReadLimits(await world.as('administrator'));
  assert.deepEqual(limits.filter(limit => limit.consumerGroupName === world.name(group)), [{
    consumerGroupName: world.name(group), consumerUnconfirmed: 1, consumerOngoing: ongoing, consumerUnfinished: unfinished,
    groupUnconfirmed: null, groupOngoing: null, groupUnfinished: null,
  }]);
});

Then('the administrator reads the consumer of group {string} as online, with the login {string}', async (world: SdkWorld, group: string, user: string) =>
{
  const consumers = await sdk.consumerQueueReadConsumers(await world.as('administrator'), { groupFilter: world.name(group) });
  assert.deepEqual(consumers.map(consumer => [consumer.consumerId, consumer.pgSessionUser]), [[world.consumerId, `sdk_${user}`]]);
  assert.ok(consumers[0]?.consumerOnline instanceof Date);
});

When('the administrator saves the profile name {string}, title {string} and email {string}', async (world: SdkWorld, name: string, title: string, email: string) =>
{
  await sdk.loginProfilesSaveWithRetry(await world.as('administrator'), { name, title, email });
});

Then('the administrator reads its profile: {string}, {string} and {string}', async (world: SdkWorld, name: string, title: string, email: string) =>
{
  assert.deepEqual(await sdk.loginProfilesRead(await world.as('administrator')), { login: 'sdk_administrator', name, title, email });
});

When('the {login} reads the roots of aggregate {string}', async (world: SdkWorld, login: Login, aggregate: string) =>
{
  await world.attempt(async () => sdk.aggregateReadRoots(await world.as(login), { aggregate: world.name(aggregate) }));
});

Then('the roots are {string} and {string}, in root order', (world: SdkWorld, first: string, second: string) =>
{
  const roots = world.result<sdk.Root[]>();
  assert.deepEqual(roots.map(root => root.root), [first, second]);
  assert.equal(roots[0]?.lastEvent, 'placed');
  assert.ok(roots[0] && roots[0].created < roots[0].updated, 'a root with two events has a created time before its updated time');
});

Then('the page of {int} row after root {string} has root {string}', async (world: SdkWorld, rows: number, after: string, root: string) =>
{
  const roots = await sdk.aggregateReadRoots(await world.as('administrator'), { aggregate: world.name('order'), afterRoot: after, rowLimit: rows });
  assert.deepEqual(roots.map(row => row.root), [root]);
});

Then('the page of {int} row in descending order after root {string} has root {string}', async (world: SdkWorld, rows: number, after: string, root: string) =>
{
  const roots = await sdk.aggregateReadRoots(await world.as('administrator'), { aggregate: world.name('order'), afterRoot: after, descending: true, rowLimit: rows });
  assert.deepEqual(roots.map(row => row.root), [root]);
});

Then('the timeline of root {string} has the bodies {string} and {string}, oldest first', async (world: SdkWorld, root: string, first: string, second: string) =>
{
  const events = await sdk.aggregateReadEvents(await world.as('administrator'), { aggregate: world.name('order'), root });
  assert.deepEqual(events.map(event => event.eventBody), [JSON.parse(first), JSON.parse(second)]);
  assert.deepEqual(events.map(event => [event.event, event.version, event.deadLettered]), [['placed', '1.0', false], ['placed', '1.0', false]]);
  assert.ok(events[0] && events[0].recorded instanceof Date);
});

When('the administrator reads the events of the last {int} days', async (world: SdkWorld, days: number) =>
{
  await world.attempt(async () => sdk.statisticsReadEvents(await world.as('administrator'), days));
});

Then('today has {int} event of aggregate {string}, which one group got', (world: SdkWorld, events: number, aggregate: string) =>
{
  const rows = world.result<sdk.DailyEvents[]>().filter(row => row.aggregate === world.name(aggregate));
  assert.deepEqual(rows, [{ day: today(), aggregate: world.name(aggregate), events, eventsOneGroup: events, eventsManyGroups: 0 }]);
});

Then('the administrator reads the time to assignment of aggregate {string}, event {string} and group {string}', async (world: SdkWorld, aggregate: string, event: string, group: string) =>
{
  // The assignment is at once, because the consumer of the group is online.
  const rows = (await sdk.statisticsReadAssignment(await world.as('administrator'))).filter(row => row.aggregate === world.name(aggregate));
  assert.deepEqual(rows.map(row => [row.event, row.consumerGroupName, row.dailyP95Milliseconds.length]), [[event, world.name(group), 7]]);
  assert.equal(typeof rows[0]?.p95Milliseconds, 'number');
  assert.equal(typeof rows[0]?.dailyP95Milliseconds[6], 'number');
});

Then('the administrator reads a log growth with bytes for the current week', async (world: SdkWorld) =>
{
  const weeks = await sdk.statisticsReadLogGrowth(await world.as('administrator'), 1);
  assert.equal(weeks.length, 1);
  assert.ok(weeks[0] && weeks[0].events > 0 && weeks[0].bytes > 0);
  assert.match(weeks[0].week, /^\d{4}-\d{2}-\d{2}$/u);
});

// The system finds a closed connection at the next assignment in its group, so the publisher
// publishes until the confirmed event is a dead letter. PostgreSQL ends the closed backend a
// moment after the client ends.
When('the connection of the consumer closes, and the next assignment finds it closed', async (world: SdkWorld) =>
{
  world.result();
  const eventId = world.id;
  await world.disconnect('consumer');
  const reader = await world.as('administrator');
  const deadline = Date.now() + 15_000;
  for (let attempt = 0; ; attempt++)
  {
    await sdk.logInsertAndQueueWithRetry(await world.as('publisher'), { aggregate: world.name('order'), root: `closure-${attempt}`, event: 'placed', version: '1.0', eventBody: {} });
    const letters = await sdk.consumerQueueReadDeadLetters(reader, { groupFilter: world.name('billing') });
    const letter = letters.find(found => found.eventId === eventId);
    if (letter)
    {
      // The dead letter has the time of its event, which comes before its assignment.
      assert.ok(letter.recorded instanceof Date && letter.recorded <= letter.consumerAssignedQueuedEvent, `the dead letter has the time of its event: ${String(letter.recorded)}`);
      break;
    }
    assert.ok(Date.now() < deadline, `event ${eventId} did not become a dead letter`);
    await new Promise(done => setTimeout(done, 200));
  }
  world.eventId = eventId;
});

// Two rows, so a lost sort column or direction gives the wrong order.
Then('the dead letters of group {string} sorted by root are {string} and {string} in descending order, and {string} and {string} in ascending order', async (world: SdkWorld, group: string, first: string, second: string, third: string, fourth: string) =>
{
  const reader = await world.as('administrator');
  const down = await sdk.consumerQueueReadDeadLetters(reader, { groupFilter: world.name(group), sortColumn: 'root', descending: true });
  assert.deepEqual(down.map(letter => [letter.aggregate, letter.root, letter.event]), [[world.name('order'), first, 'placed'], [world.name('order'), second, 'placed']]);
  const up = await sdk.consumerQueueReadDeadLetters(reader, { groupFilter: world.name(group), sortColumn: 'root', descending: false });
  assert.deepEqual(up.map(letter => letter.root), [third, fourth]);
});

Then('the administrator reads {int} dead letters of aggregate {string} in the last {int} days', async (world: SdkWorld, count: number, aggregate: string, days: number) =>
{
  const rows = (await sdk.statisticsReadDeadLetters(await world.as('administrator'), days)).filter(row => row.aggregate === world.name(aggregate));
  assert.deepEqual(rows, [{ aggregate: world.name(aggregate), deadLetters: count, formerDeadLetters: 0 }]);
});

When('the administrator reads the projections in an open transaction', async (world: SdkWorld) =>
{
  const reader = await world.as('administrator');
  await reader.query('BEGIN');
  await world.attempt(() => sdk.catalogReadProjections(reader));
});

// Another session, for example autovacuum, can add a page between two reads. So the read of the SDK
// stands between two equal reads of the partitions, in the open transaction of the reader.
Then('the size of the projection {string} is the size of all its partitions', async (world: SdkWorld, name: string) =>
{
  const [owner, reader] = [await world.as('owner'), await world.as('administrator')];
  const measure = async () => (await owner.query<{ bytes: string; partitions: string }>('SELECT pg_catalog.sum(pg_catalog.pg_total_relation_size(t.relid)) AS bytes, pg_catalog.count(*) FILTER (WHERE t.isleaf) AS partitions FROM pg_catalog.pg_partition_tree($1::pg_catalog.regclass) AS t', [name])).rows[0];
  const reads: unknown[] = [];
  for (let attempt = 0; attempt < 20; attempt++)
  {
    const before = await measure();
    const summary = (await sdk.catalogReadProjections(reader)).find(projection => projection.name === name);
    const after = await measure();
    assert.ok(Number(after?.partitions) > 0, 'the projection has partitions');
    reads.push([before?.bytes, summary?.bytes, after?.bytes]);
    if (before?.bytes !== after?.bytes) continue;
    assert.equal(summary?.bytes, Number(after?.bytes));
    return;
  }
  assert.fail(`the partitions changed in each read: ${JSON.stringify(reads)}`);
});

Then('that transaction holds no lock on a partition of an aggregate', async (world: SdkWorld) =>
{
  const reader = await world.as('administrator');
  const { rows } = await reader.query("SELECT c.relname FROM pg_catalog.pg_locks AS k JOIN pg_catalog.pg_class AS c ON c.oid = k.relation WHERE k.pid = pg_catalog.pg_backend_pid() AND c.relnamespace = 'aggregate_partitions'::pg_catalog.regnamespace");
  await reader.query('ROLLBACK');
  assert.deepEqual(rows, []);
});
