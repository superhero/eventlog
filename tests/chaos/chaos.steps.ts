import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';
import { After, Given, QuickPickleWorld, Then, When, setWorldConstructor } from 'quickpickle';
import * as sdk from '../../src/sdk/index.js';
import { defaultEvents, delay, size } from './protocol.ts';
import type { ConfirmProfile, ProducerItem } from './protocol.ts';
import { ChaosRun } from './run.ts';
import type { Consumer, KillMethod, Outcome, RecoveryMode, Target } from './run.ts';

// The size of the last scenario, and the base seed (make chaos EVENTS=... KILLS=... SEED=...).
// Each scenario derives its own seed from the base seed.
const baseSeed = size('CHAOS_SEED', 57);

interface Group
{
  name: string;
  mode: RecoveryMode;
  limit: number;
}

// The state of one scenario. The scenarios share one database, so each scenario adds its own
// suffix to its names.
export class ChaosWorld extends QuickPickleWorld
{
  readonly suffix = randomBytes(3).toString('hex');
  readonly groups = new Map<string, Group>();
  readonly named = new Map<string, Consumer>();
  aggregate = '';
  items: ProducerItem[] = [];
  deadlineEach = 0;
  randomKills = 0;
  // CHAOS_EVENTS and CHAOS_KILLS, when the scenario uses them.
  chaosEvents?: number;
  chaosKills?: number;
  crashProducer = false;
  killedAt = 0;
  private finished = false;
  private ownerClient?: pg.Client;
  private killerClient?: pg.Client;
  private writerClient?: pg.Client;
  private chaos?: ChaosRun;

  name(value: string): string
  {
    return `${value}-${this.suffix}`;
  }

  uri(login?: string): string
  {
    const uri = new URL(inject('databaseUri'));
    if (login)
    {
      uri.username = `sdk_${login}`;
      uri.password = 'qa-only';
    }
    return uri.toString();
  }

  async client(login?: string): Promise<pg.Client>
  {
    const client = new pg.Client({ connectionString: this.uri(login), statement_timeout: 30_000, lock_timeout: 5000 });
    await client.connect();
    return client;
  }

  async owner(): Promise<pg.Client>
  {
    this.ownerClient ??= await this.client();
    return this.ownerClient;
  }

  async writer(): Promise<pg.Client>
  {
    this.writerClient ??= await this.client('writer');
    return this.writerClient;
  }

  // The seed of the scenario. It depends on the scenario, so each scenario has its own random
  // values, and the same ones in each run with the same CHAOS_SEED.
  get seed(): number
  {
    return [...this.info.scenario].reduce((hash, character) => Math.imul(hash ^ character.charCodeAt(0), 16_777_619) >>> 0, baseSeed);
  }

  // Both seeds, and CHAOS_EVENTS and CHAOS_KILLS when the scenario uses them, for the output
  // and the failure messages.
  get seeds(): string
  {
    const sizes = [
      ...this.chaosEvents === undefined ? [] : [`CHAOS_EVENTS ${this.chaosEvents}`],
      ...this.chaosKills === undefined ? [] : [`CHAOS_KILLS ${this.chaosKills}`],
    ];
    return [`CHAOS_SEED ${baseSeed}`, ...sizes, `scenario seed ${this.seed}`].join(', ');
  }

  // One run for each scenario. It prints the seeds when it starts, so a failed run shows them.
  async run(): Promise<ChaosRun>
  {
    if (!this.chaos)
    {
      const seed = this.seed;
      console.log(`Chaos run of "${this.info.scenario}": ${this.seeds}`);
      this.killerClient ??= await this.client();
      this.chaos = new ChaosRun(await this.owner(), this.killerClient, { consumer: this.uri('consumer'), reader: this.uri('reader'), publisher: this.uri('publisher') }, seed);
    }
    return this.chaos;
  }

  group(name: string): Group
  {
    const group = this.groups.get(name);
    assert.ok(group, `group ${name} is not subscribed`);
    return group;
  }

  // The items of the input: item n has the root item-n. The poison item stops each consumer
  // that takes it, when it takes it, or in its task.
  input(count: number, poison?: number, stage: 'taken' | 'task' = 'taken'): ProducerItem[]
  {
    return Array.from({ length: count }, (_, index) => ({
      root: `item-${index + 1}`,
      ...poison === index + 1 ? { poison: stage } : {},
      ...this.deadlineEach && (index + 1) % this.deadlineEach === 0 ? { deadline: true } : {},
    }));
  }

  // Publishes the items with the random kills of the scenario, then waits until each event is
  // finalized or is a dead letter.
  async publish(items: ProducerItem[]): Promise<void>
  {
    const run = await this.run();
    this.items = items;
    // The plan shows the progress and the method of each kill, so two runs can be compared. It
    // prints also with no kills, so the output always shows the sizes of the run.
    const plan = this.randomKills ? run.killAtRandom(this.randomKills, items.length * this.groups.size) : [];
    console.log(`Random kills of "${this.info.scenario}" (${this.seeds}), at progress of ${items.length * this.groups.size}: ${plan.length ? plan.map(step => `${step.at} ${step.method}`).join(', ') : 'none'}`);
    await run.publish(this.aggregate, items, this.crashProducer ? { crashAt: Math.floor(items.length / 2) } : {});
    await this.finish();
  }

  // Waits until the work of each group is done, checks that each targeted and random kill
  // fired, and stops the processes. It runs once.
  async finish(): Promise<void>
  {
    if (this.finished) return;
    this.finished = true;
    const run = await this.run();
    await run.settle([...this.groups.values()].map(group => group.name), this.items.length);
    assert.deepEqual(run.pendingKills, [], 'each targeted kill fired');
    const planned = run.kills.length + run.pendingRandomKills;
    assert.equal(run.pendingRandomKills, 0, `each random kill fired: ${run.kills.length} of ${planned} fired. A kill needs a consumer with work in flight, so it can fail when there are too many kills for the work (${this.seeds})`);
    await run.stop();
  }

  async outcome(name: string): Promise<Outcome>
  {
    await this.finish();
    const group = this.group(name);
    return (await this.run()).outcome(group.name, group.mode, group.limit);
  }

  target(target: Target): { group: string; eventId: string; consumerId: string }
  {
    const found = this.chaos?.targets.get(target);
    assert.ok(found, `the kill "${target}" did not fire`);
    return found;
  }

  async close(): Promise<void>
  {
    await this.chaos?.stop();
    await Promise.all([this.ownerClient?.end(), this.killerClient?.end(), this.writerClient?.end()]);
  }
}

setWorldConstructor(ChaosWorld);

After(async (world: ChaosWorld) =>
{
  await world.close();
});

const method = (name: string): KillMethod =>
{
  assert.ok(name === 'SIGKILL' || name === 'pg_terminate_backend', `unknown kill method ${name}`);
  return name === 'SIGKILL' ? 'SIGKILL' : 'terminate';
};

const report = (title: string, rows: object[]): void =>
{
  console.log(title);
  console.table(rows);
};

// The checks of each event of a group (see the feature description).
async function checkGroup(world: ChaosWorld, name: string): Promise<Outcome>
{
  const outcome = await world.outcome(name);
  report(`Outcome of group "${name}" (${outcome.mode}, limit ${outcome.limit})`, [outcome.totals]);
  assert.deepEqual(outcome.problems, [], `group ${name} has events with a wrong outcome (${world.seeds})`);
  assert.equal(outcome.rows.length, world.items.length, `group ${name} has one publication of each item (${world.seeds})`);
  return outcome;
}

async function row(world: ChaosWorld, target: Target): Promise<{ outcome: Outcome; row: Outcome['rows'][number] }>
{
  const { group, eventId } = world.target(target);
  const outcome = await world.outcome([...world.groups].find(([, candidate]) => candidate.name === group)?.[0] ?? '');
  const found = outcome.rows.find(candidate => candidate.eventId === eventId);
  assert.ok(found, `event ${eventId} has no row`);
  return { outcome, row: found };
}

Given('the contract of event {string} of aggregate {string} is idempotent', async (world: ChaosWorld, event: string, aggregate: string) =>
{
  world.aggregate = world.name(aggregate);
  await sdk.registerContract(await world.writer(), { aggregate: world.aggregate, event, schema: { type: 'object' }, idempotent: true });
});

Given('group {string} subscribes to the tasks with recovery mode {string}', async (world: ChaosWorld, name: string, mode: RecoveryMode) =>
{
  const group = { name: world.name(name), mode, limit: 3 };
  await sdk.registerSubscription(await world.writer(), { consumerGroupName: group.name, aggregate: world.aggregate, event: 'requested', version: '1.0', recoveryMode: mode });
  world.groups.set(name, group);
});

Given('group {string} subscribes to the tasks with recovery mode {string} and limit {int}', async (world: ChaosWorld, name: string, mode: RecoveryMode, limit: number) =>
{
  const group = { name: world.name(name), mode, limit };
  await sdk.registerSubscription(await world.writer(), { consumerGroupName: group.name, aggregate: world.aggregate, event: 'requested', version: '1.0', recoveryMode: mode, recoveryLimit: limit });
  world.groups.set(name, group);
});

Given('group {string} subscribes to the tasks with the default recovery mode and limit', async (world: ChaosWorld, name: string) =>
{
  const group = { name: world.name(name), mode: 'ACK_RECOVERY' as const, limit: 3 };
  await sdk.registerSubscription(await world.writer(), { consumerGroupName: group.name, aggregate: world.aggregate, event: 'requested', version: '1.0' });
  world.groups.set(name, group);
});

async function start(world: ChaosWorld, name: string, profiles: ConfirmProfile[]): Promise<void>
{
  const run = await world.run();
  for (const profile of profiles) await run.startConsumer(world.group(name).name, profile);
}

Given('{int} consumers in group {string} confirm {word}', async (world: ChaosWorld, count: number, name: string, profile: string) =>
{
  assert.ok(profile === 'early' || profile === 'late');
  await start(world, name, Array.from({ length: count }, () => profile));
});

Given('{int} consumers in group {string} work serially', async (world: ChaosWorld, count: number, name: string) =>
{
  await start(world, name, Array.from({ length: count }, () => 'serial'));
});

Given('{int} consumers in each group, of which {int} confirms late', async (world: ChaosWorld, count: number, late: number) =>
{
  for (const name of world.groups.keys()) await start(world, name, Array.from({ length: count }, (_, index) => index < late ? 'late' : 'early'));
});

Given('each {int}th item has a deadline', (world: ChaosWorld, each: number) =>
{
  world.deadlineEach = each;
});

Given('the test kills a consumer in a task, with {word}', async (world: ChaosWorld, name: string) =>
{
  (await world.run()).killOnce('task', method(name));
});

Given('then the test kills a consumer before its confirmation, with {word}', async (world: ChaosWorld, name: string) =>
{
  (await world.run()).killOnce('before confirmation', method(name));
});

Given('then the test kills a consumer in the task of an item with a deadline, with {word}', async (world: ChaosWorld, name: string) =>
{
  (await world.run()).killOnce('deadline task', method(name));
});

Given(/^the test kills consumers at random times, CHAOS_KILLS times \(default (\d+)\)$/u, (world: ChaosWorld, fallback: string) =>
{
  world.randomKills = size('CHAOS_KILLS', Number(fallback));
  world.chaosKills = world.randomKills;
});

Given('the test kills the producer in the middle of its input', (world: ChaosWorld) =>
{
  world.crashProducer = true;
});

When('the producer publishes {int} items, and the run ends', async (world: ChaosWorld, count: number) =>
{
  await world.publish(world.input(count));
});

When('the producer publishes {int} items, of which item {int} is poison, and the run ends', async (world: ChaosWorld, count: number, poison: number) =>
{
  await world.publish(world.input(count, poison));
});

When('the producer publishes {int} items, of which item {int} is poison in its task, and the run ends', async (world: ChaosWorld, count: number, poison: number) =>
{
  await world.publish(world.input(count, poison, 'task'));
});

// The default comes from protocol.ts, and the feature must show the same value. The producer
// is killed in the middle of its input, so the run needs 3 items or more.
When(/^the producer publishes CHAOS_EVENTS items \(default (\d+)\), and the run ends$/u, async (world: ChaosWorld, fallback: string) =>
{
  assert.equal(Number(fallback), defaultEvents, `the feature shows default ${fallback}, but defaultEvents in protocol.ts is ${defaultEvents}`);
  const events = size('CHAOS_EVENTS', defaultEvents);
  world.chaosEvents = events;
  assert.ok(events >= 3, `CHAOS_EVENTS must be 3 or more, not ${events}`);
  assert.ok(world.randomKills >= 0, `CHAOS_KILLS must be 0 or more, not ${world.randomKills}`);
  // Each kill needs a consumer with work in flight. The progress counts the group and event
  // pairs (killAtRandom in run.ts). With more kills than pairs, a kill can wait for work that
  // does not come. This limit is only a basic check. It does not make sure that each kill fires.
  // With fewer kills than pairs, a kill can still find no work in flight. The "each random kill
  // fired" check finds that.
  const pairs = events * world.groups.size;
  assert.ok(world.randomKills <= pairs, `CHAOS_KILLS must be at most CHAOS_EVENTS × groups (${events} × ${world.groups.size} = ${pairs}), not ${world.randomKills}`);
  await world.publish(world.input(events));
});

When('the producer publishes {int} items, the test kills it after item {int}, and a new producer sends all items again', async (world: ChaosWorld, count: number, after: number) =>
{
  world.items = world.input(count);
  await (await world.run()).publish(world.aggregate, world.items, { crashAt: after - 1 });
});

Then('each event of group {string} is finalized once or is a dead letter with its cause', async (world: ChaosWorld, name: string) =>
{
  await checkGroup(world, name);
});

Then('in each group, each event is finalized once or is a dead letter with its cause', async (world: ChaosWorld) =>
{
  for (const name of world.groups.keys()) await checkGroup(world, name);
});

Then('the dead letters of group {string} include confirmed and unconfirmed work', async (world: ChaosWorld, name: string) =>
{
  const { rows } = await world.outcome(name);
  assert.ok(rows.some(candidate => candidate.deadLettered && candidate.confirmed), 'a confirmed dead letter');
  assert.ok(rows.some(candidate => candidate.deadLettered && !candidate.confirmed), 'an unconfirmed dead letter');
});

Then('group {string} recovered no event', async (world: ChaosWorld, name: string) =>
{
  assert.deepEqual((await world.outcome(name)).rows.filter(candidate => candidate.recoveries > 0), []);
});

Then('no task in group {string} ran two times', async (world: ChaosWorld, name: string) =>
{
  const run = await world.run();
  const group = world.group(name).name;
  assert.deepEqual((await world.outcome(name)).rows.filter(candidate => run.tasksOf(group, candidate.eventId).length > 1), []);
});

Then('the event of the kill in a task is a confirmed dead letter', async (world: ChaosWorld) =>
{
  const { row: found } = await row(world, 'task');
  assert.deepEqual([found.deadLettered, found.confirmed], [true, true]);
});

Then('the event of the kill before its confirmation is an unconfirmed dead letter', async (world: ChaosWorld) =>
{
  const { row: found } = await row(world, 'before confirmation');
  assert.deepEqual([found.deadLettered, found.confirmed], [true, false]);
});

Then('the event of the kill before its confirmation is finalized, with attempt {int} or more', async (world: ChaosWorld, attempt: number) =>
{
  const { row: found } = await row(world, 'before confirmation');
  assert.equal(found.finalized, true);
  assert.ok(found.recoveries + 1 >= attempt, `attempt ${found.recoveries + 1}`);
});

Then('the event of the kill in a task is finalized, with attempt {int} or more, and its task ran {int} times or more', async (world: ChaosWorld, attempt: number, times: number) =>
{
  const { row: found } = await row(world, 'task');
  const target = world.target('task');
  assert.equal(found.finalized, true);
  assert.ok(found.recoveries + 1 >= attempt, `attempt ${found.recoveries + 1}`);
  assert.ok((await world.run()).tasksOf(target.group, target.eventId).length >= times);
});

Then('the event of the kill in the task of an item with a deadline is a confirmed dead letter', async (world: ChaosWorld) =>
{
  const { outcome, row: found } = await row(world, 'deadline task');
  assert.deepEqual([found.deadLettered, found.confirmed, found.deadline, outcome.causes.get(found.eventId)], [true, true, true, 'DLQ_RECOVERY, deadline']);
});

Then('the test reports how many tasks in group {string} ran two times or more', async (world: ChaosWorld, name: string) =>
{
  const run = await world.run();
  const group = world.group(name).name;
  const twice = (await world.outcome(name)).rows.map(candidate => ({ event: candidate.eventId, tasks: run.tasksOf(group, candidate.eventId).map(record => record.attempt).join(', ') })).filter(candidate => candidate.tasks.includes(','));
  report(`Tasks that ran two times or more in group "${name}": ${twice.length} (attempt numbers of each task)`, twice);
  assert.ok(twice.length > 0, 'the kill in a task made at least one task run two times');
});

Then('the poison item is an unconfirmed dead letter of group {string} after {int} recoveries', async (world: ChaosWorld, name: string, recoveries: number) =>
{
  const run = await world.run();
  const index = world.items.findIndex(item => item.poison);
  const eventId = run.producers[0]?.get(world.items[index]?.root ?? '');
  const found = (await world.outcome(name)).rows.find(candidate => candidate.eventId === eventId);
  assert.deepEqual([found?.deadLettered, found?.confirmed, found?.recoveries], [true, false, recoveries]);
});

Then('the poison item is a confirmed dead letter of group {string} at the recovery limit, with tasks of attempts 1 to {int}', async (world: ChaosWorld, name: string, last: number) =>
{
  const run = await world.run();
  const group = world.group(name);
  const eventId = run.producers[0]?.get(world.items.find(item => item.poison)?.root ?? '') ?? '';
  const outcome = await world.outcome(name);
  const found = outcome.rows.find(candidate => candidate.eventId === eventId);
  assert.deepEqual([found?.deadLettered, found?.confirmed, found?.recoveries, outcome.causes.get(eventId)], [true, true, group.limit, 'recovery limit, confirmed']);
  assert.deepEqual(run.tasksOf(group.name, eventId).map(record => record.attempt), Array.from({ length: last }, (_, index) => index + 1));
});

Then('{int} consumers died when they took the poison item', async (world: ChaosWorld, count: number) =>
{
  assert.equal((await world.run()).deaths('poison').length, count);
});

Then('each other event of group {string} is finalized once', async (world: ChaosWorld, name: string) =>
{
  const run = await world.run();
  const poison = run.producers[0]?.get(world.items.find(item => item.poison)?.root ?? '');
  const others = (await world.outcome(name)).rows.filter(candidate => candidate.eventId !== poison);
  assert.equal(others.length, world.items.length - 1);
  assert.deepEqual(others.filter(candidate => !candidate.finalized || candidate.finalizations !== 1), []);
});

Given('consumer {string} in group {string} holds its work {word}', async (world: ChaosWorld, consumer: string, name: string, state: string) =>
{
  assert.ok(state === 'unconfirmed' || state === 'confirmed');
  world.named.set(consumer, await (await world.run()).startConsumer(world.group(name).name, 'early', { replace: false, hold: state }));
});

Given('the producer published {int} item, and consumer {string} holds it', async (world: ChaosWorld, count: number, consumer: string) =>
{
  const run = await world.run();
  const holder = world.named.get(consumer);
  assert.ok(holder);
  world.items = world.input(count);
  await run.publish(world.aggregate, world.items);
  const group = [...world.groups.values()][0]?.name ?? '';
  const eventId = run.producers[0]?.get(world.items[0]?.root ?? '') ?? '';
  const holds = (): boolean => run.takenOf(group, eventId)[0]?.consumerId === holder.consumerId && (holder.settings.hold !== 'confirmed' || run.confirmationsOf(group, eventId).at(-1)?.consumerId === holder.consumerId);
  const deadline = Date.now() + 10_000;
  while (!holds())
  {
    assert.ok(Date.now() < deadline, `consumer ${consumer} did not take the item`);
    await delay(50);
  }
});

Given('consumer {string} registers in group {string}', async (world: ChaosWorld, consumer: string, name: string) =>
{
  world.named.set(consumer, await (await world.run()).startConsumer(world.group(name).name, 'early', { replace: false }));
});

// The job starts a run each minute, and the run loops until the end of the minute. On a new
// database, the first run starts at the first minute boundary, so the kill waits for a run.
When('the test kills consumer {string} while the connection watcher runs, and no new event comes', async (world: ChaosWorld, consumer: string) =>
{
  const victim = world.named.get(consumer);
  assert.ok(victim);
  const owner = await world.owner();
  const runningBy = Date.now() + 70_000;
  const running = async () => (await owner.query<{ running: number }>("SELECT\n  pg_catalog.count(*)::INTEGER AS running\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  a.state = 'active'\n  AND a.query LIKE 'CALL connections_watch%'")).rows[0]?.running ?? 0;
  while (!await running())
  {
    assert.ok(Date.now() < runningBy, 'no run of the connection watcher started within 70 seconds');
    await delay(200);
  }
  world.killedAt = Date.now();
  await (await world.run()).kill(victim, 'SIGKILL');
});

// The interval comes from the setting connection_watcher.interval_ms, which each run of the
// watcher reads (RFC 0058), so a change of the setting does not need a change here.
Then('consumer {string} gets the item with attempt {int} within {int} intervals of the connection watcher', async (world: ChaosWorld, consumer: string, attempt: number, intervals: number) =>
{
  const run = await world.run();
  const owner = await world.owner();
  const milliseconds = Number((await owner.query<{ value: number }>("SELECT\n  (system_setting_value ('connection_watcher.interval_ms'))::INTEGER AS value")).rows[0]?.value);
  assert.ok(milliseconds > 0, `the setting connection_watcher.interval_ms is ${milliseconds}, not a positive number of milliseconds`);
  const seconds = milliseconds / 1000;
  const receiver = world.named.get(consumer);
  const group = [...world.groups.values()][0]?.name ?? '';
  const eventId = run.producers[0]?.get(world.items[0]?.root ?? '') ?? '';
  const limit = world.killedAt + intervals * seconds * 1000;
  let found;
  while (!(found = run.takenOf(group, eventId).find(record => record.consumerId === receiver?.consumerId)))
  {
    assert.ok(Date.now() < limit, `consumer ${consumer} did not get the item within ${intervals} intervals of ${seconds} s`);
    await delay(25);
  }
  report(`The connection watcher (each ${seconds} s) moved the work in ${found.at - world.killedAt} ms`, [{ consumer, attempt: found.attempt, milliseconds: found.at - world.killedAt }]);
  assert.equal(found.attempt, attempt);
});

Then('the new producer gets the same event ID for each item that the first producer sent', async (world: ChaosWorld) =>
{
  const [first, second] = (await world.run()).producers;
  assert.ok(first && second, 'the producer crashed, and a new producer ran');
  assert.ok(first.size > 0 && first.size < world.items.length, `the first producer sent ${first.size} of ${world.items.length} items`);
  assert.equal(second.size, world.items.length);
  for (const [root, eventId] of first) assert.equal(second.get(root), eventId, `the same event ID for ${root}`);
  console.log(`The first producer sent ${first.size} items, and the new producer sent all ${second.size} again: each sent item had the same event ID.`);
});

async function checkPublications(world: ChaosWorld, names: string[]): Promise<void>
{
  const owner = await world.owner();
  const roots = (await owner.query<{ root: string; events: number }>("SELECT\n  l.root,\n  COUNT(*)::INTEGER AS events\nFROM\n  log AS l\nWHERE\n  l.aggregate = $1\n  AND l.event = 'requested'\nGROUP BY\n  l.root", [world.aggregate])).rows;
  assert.deepEqual(roots.map(found => found.root).sort(), world.items.map(item => item.root).sort(), 'each item has an event');
  assert.deepEqual(roots.filter(found => found.events !== 1), [], 'each item has one event');
  for (const name of names)
  {
    const queued = (await owner.query<{ rows: number; events: number }>("SELECT\n  COUNT(*)::INTEGER AS rows,\n  COUNT(DISTINCT q.event_id)::INTEGER AS events\nFROM\n  consumer_queues AS q\nWHERE\n  q.consumer_group_name = $1", [world.group(name).name])).rows[0];
    assert.deepEqual(queued, { rows: world.items.length, events: world.items.length }, `one publication of each item to group ${name}`);
  }
}

Then('each item has one event in the log, and one publication to group {string}', async (world: ChaosWorld, name: string) =>
{
  await checkPublications(world, [name]);
});

Then('each item has one event in the log, and one publication to each group', async (world: ChaosWorld) =>
{
  await checkPublications(world, [...world.groups.keys()]);
});

Then('the test reports the totals of each group', async (world: ChaosWorld) =>
{
  const run = await world.run();
  const outcomes = [];
  for (const name of world.groups.keys()) outcomes.push((await world.outcome(name)).totals);
  report(`Totals of the chaos run (scenario seed ${run.seed}, from CHAOS_SEED ${baseSeed}, ${world.items.length} items, ${world.randomKills} random kills)`, outcomes);
  const deaths = run.deaths();
  const kills = [...world.groups.values()].map(group => ({
    group: group.name,
    SIGKILL: run.kills.filter(kill => kill.group === group.name && kill.method === 'SIGKILL').length,
    pg_terminate_backend: run.kills.filter(kill => kill.group === group.name && kill.method === 'terminate').length,
    'events in flight': run.kills.filter(kill => kill.group === group.name).reduce((sum, kill) => sum + kill.holds, 0),
  }));
  report('Random kills in each group', kills);
  report('Deaths', [{ SIGKILL: deaths.filter(consumer => consumer.cause === 'SIGKILL').length, pg_terminate_backend: run.terminated.length, poison: deaths.filter(consumer => consumer.cause === 'poison').length, 'consumer processes': run.consumers.length, consumers: run.consumers.length + run.terminated.length }]);
});
