import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';
import { After, Given, QuickPickleWorld, Then, When, setWorldConstructor } from 'quickpickle';
import * as sdk from '../../src/sdk/index.js';
import { defaultEvents, delay, size } from './protocol.ts';
import type { ConfirmProfile, ProducerItem } from './protocol.ts';
import { ChaosRun } from './run.ts';
import type { Consumer, KillMethod, Outcome, QueueRow, RecoveryMode, Target } from './run.ts';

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
  private readerClient?: pg.Client;
  private administratorClient?: pg.Client;
  private chaos?: ChaosRun;
  // The root of the item of each named consumer, and the last dead-letter list and calls.
  readonly itemOf = new Map<string, string>();
  deadLetters: sdk.DeadLetter[] = [];
  handleCalls = 0;
  // The consumer ID of each consumer before a restart of the server.
  readonly before = new Map<Consumer, string | undefined>();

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

  async reader(): Promise<pg.Client>
  {
    this.readerClient ??= await this.client('reader');
    return this.readerClient;
  }

  async administrator(): Promise<pg.Client>
  {
    this.administratorClient ??= await this.client('administrator');
    return this.administratorClient;
  }

  consumer(name: string): Consumer
  {
    const found = this.named.get(name);
    assert.ok(found, `no consumer ${name}`);
    return found;
  }

  // Crashes the server: a server process ends with SIGKILL, so PostgreSQL ends all connections,
  // recovers and starts again, in the same container, with the same port. The owner of the
  // disposable test database is a superuser, so COPY TO PROGRAM can run the kill. Then the
  // test connects again, and gives the run its new owner and killer connections.
  async crash(): Promise<void>
  {
    const ignore = (): void => undefined;
    const clients = [this.ownerClient, this.killerClient, this.writerClient, this.readerClient, this.administratorClient].filter(client => client !== undefined);
    for (const client of clients) client.on('error', ignore);
    const crasher = await this.client();
    crasher.on('error', ignore);
    await crasher.query("COPY (SELECT 1) TO PROGRAM 'kill -9 $PPID'").then(
      () => assert.fail('the server process did not end'),
      (error: unknown) => console.log(`The crash ended the statement: ${error instanceof Error ? error.message : String(error)}`),
    );
    for (const client of [crasher, ...clients]) await client.end().catch(ignore);
    delete this.ownerClient;
    delete this.killerClient;
    delete this.writerClient;
    delete this.readerClient;
    delete this.administratorClient;
    const deadline = Date.now() + 120_000;
    for (;;)
    {
      const client = new pg.Client({ connectionString: this.uri(), statement_timeout: 30_000, lock_timeout: 5000 });
      client.on('error', ignore);
      try
      {
        await client.connect();
        await client.query('SELECT 1');
        this.ownerClient = client;
        break;
      }
      catch (error)
      {
        await client.end().catch(ignore);
        assert.ok(Date.now() < deadline, `the server did not start again within 120 s: ${String(error)}`);
        await delay(200);
      }
    }
    this.killerClient = await this.client();
    const run = await this.run();
    run.owner = this.ownerClient;
    run.killer = this.killerClient;
  }

  // The event ID of item n, from any producer of the run.
  async item(index: number): Promise<string>
  {
    return (await this.run()).eventId(`item-${index}`);
  }

  // Publishes more items, after the items of the scenario, and waits until the producer sent
  // them. The roots continue: a root that exists would be skipped as idempotent.
  async more(count: number, options: { gate?: number } = {}): Promise<ProducerItem[]>
  {
    const first = this.items.length + 1;
    const items: ProducerItem[] = Array.from({ length: count }, (_, index) => ({ root: `item-${first + index}`, ...options.gate === first + index ? { gate: true as const } : {} }));
    await (await this.run()).publish(this.aggregate, items);
    this.items.push(...items);
    return items;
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
    await Promise.all([this.ownerClient?.end(), this.killerClient?.end(), this.writerClient?.end(), this.readerClient?.end(), this.administratorClient?.end()]);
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
  world.itemOf.set(consumer, world.items[0]?.root ?? '');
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
  assert.ok(victim.alive, `the process of consumer ${consumer} runs before the kill`);
  const owner = await world.owner();
  const runningBy = Date.now() + 70_000;
  const running = async () => (await owner.query<{ running: number }>("SELECT\n  pg_catalog.count(*)::INTEGER AS running\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  a.state = 'active'\n  AND a.query LIKE 'CALL connections_watch%'")).rows[0]?.running ?? 0;
  while (!await running())
  {
    assert.ok(Date.now() < runningBy, 'no run of the connection watcher started within 70 seconds');
    await delay(200);
  }
  // A process that ended during the wait would make the kill a silent no-op.
  assert.ok(victim.alive, `the process of consumer ${consumer} runs when the watcher runs`);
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

// The steps of the graceful stop, the hung consumer, the long side effect, the dead letters of
// an incident and the crash of the server (RFC 0057, "Graceful stop, hung consumer, long side
// effect and restart"). Each step reads a state, and waits for it with ChaosRun.until. No step
// asserts a time.

// The group of the scenarios that have one group.
const only = (world: ChaosWorld): string => [...world.groups.values()][0]?.name ?? '';

async function named(world: ChaosWorld, consumer: string, name: string, profile: ConfirmProfile, options: { whenUnregistered?: 'stay' } = {}): Promise<void>
{
  world.named.set(consumer, await (await world.run()).startConsumer(world.group(name).name, profile, { replace: false, ...options }));
}

Given('consumer {string} in group {string} works serially', async (world: ChaosWorld, consumer: string, name: string) =>
{
  await named(world, consumer, name, 'serial');
});

Given('consumer {string} in group {string} confirms early', async (world: ChaosWorld, consumer: string, name: string) =>
{
  await named(world, consumer, name, 'early');
});

Given('consumer {string} in group {string} confirms early, and stays when another connection unregisters it', async (world: ChaosWorld, consumer: string, name: string) =>
{
  await named(world, consumer, name, 'early', { whenUnregistered: 'stay' });
});

Given('consumer {string} in group {string} confirms each item at once, and does one task at a time', async (world: ChaosWorld, consumer: string, name: string) =>
{
  await named(world, consumer, name, 'ahead');
});

Given(/^the producer published (\d+) items, of which item (\d+) has a side effect that (?:the test ends|does not end)$/u, async (world: ChaosWorld, count: string, gate: string) =>
{
  await world.more(Number(count), { gate: Number(gate) });
});

Given(/^the producer published 1 more item, with a side effect that (?:the test ends|does not end), and consumer "([^"]+)" started its task$/u, async (world: ChaosWorld, consumer: string) =>
{
  const [item] = await world.more(1, { gate: world.items.length + 1 });
  assert.ok(item);
  world.itemOf.set(consumer, item.root);
  const run = await world.run();
  const eventId = run.eventId(item.root);
  const owner = world.consumer(consumer);
  await run.until(async () => run.tasksOf(only(world), eventId), tasks => tasks.some(task => task.consumerId === owner.consumerId && task.attempt === 1), `consumer ${consumer} starts the task of ${item.root}`);
});

// The task of item n runs with attempt 1 on the consumer.
async function startedTask(world: ChaosWorld, consumer: string, index: number, group = only(world)): Promise<void>
{
  const run = await world.run();
  const eventId = await world.item(index);
  const owner = world.consumer(consumer);
  await run.until(async () => run.tasksOf(group, eventId), tasks => tasks.some(task => task.consumerId === owner.consumerId && task.attempt === 1), `consumer ${consumer} starts the task of item ${index}`);
}

// Item n is assigned to the consumer, not confirmed, and the helper gave it to the handler.
async function holdsUnconfirmed(world: ChaosWorld, consumer: string, index: number, group = only(world)): Promise<void>
{
  const run = await world.run();
  const eventId = await world.item(index);
  const owner = world.consumer(consumer);
  await run.until(() => run.row(group, eventId), found => found?.consumerId === owner.consumerId && found?.confirmed === false && owner.notified.has(eventId), `consumer ${consumer} holds item ${index} unconfirmed`);
}

Given('consumer {string} started the task of item {int}, holds item {int} unconfirmed, and item {int} waits', async (world: ChaosWorld, consumer: string, task: number, held: number, waiting: number) =>
{
  await startedTask(world, consumer, task);
  await holdsUnconfirmed(world, consumer, held);
  const run = await world.run();
  const found = await run.row(only(world), await world.item(waiting));
  assert.equal(found?.consumerId, null, `item ${waiting} waits with no consumer: ${JSON.stringify(found)}`);
});

Given('consumer {string} started the task of item {int}, and holds item {int} unconfirmed', async (world: ChaosWorld, consumer: string, task: number, held: number) =>
{
  await startedTask(world, consumer, task);
  await holdsUnconfirmed(world, consumer, held);
});

Given('consumer {string} started the task of item {int}, and confirmed items {int} and {int}', async (world: ChaosWorld, consumer: string, task: number, first: number, second: number) =>
{
  await startedTask(world, consumer, task);
  const run = await world.run();
  const owner = world.consumer(consumer);
  for (const index of [first, second])
  {
    const eventId = await world.item(index);
    await run.until(async () => run.confirmationsOf(only(world), eventId), records => records.some(record => record.consumerId === owner.consumerId), `consumer ${consumer} confirms item ${index}`);
  }
});

When('the test stops consumer {string}', async (world: ChaosWorld, consumer: string) =>
{
  (await world.run()).stopConsumer(world.consumer(consumer));
});

When('the test gives the stop of consumer {string} a time limit of {int} milliseconds', async (world: ChaosWorld, consumer: string, milliseconds: number) =>
{
  (await world.run()).limitStop(world.consumer(consumer), milliseconds);
});

Then('the stop of consumer {string} ends, and its process ends with code 0', async (world: ChaosWorld, consumer: string) =>
{
  const run = await world.run();
  const owner = world.consumer(consumer);
  await run.until(async () => owner.alive, alive => !alive, `the process of consumer ${consumer} ends`);
  await run.until(async () => owner.sawStopped ?? false, Boolean, `consumer ${consumer} reports the end of its stop`, 10_000);
  assert.deepEqual({ cause: owner.cause, code: owner.code }, { cause: 'graceful', code: 0 });
});

Then('consumer {string} is unregistered from group {string}, and its connection stays open', async (world: ChaosWorld, consumer: string, name: string) =>
{
  const run = await world.run();
  const owner = world.consumer(consumer);
  const consumerId = owner.consumerId ?? '';
  await run.until(() => run.consumerState(world.group(name).name, consumerId), state => state?.offline === true, `consumer ${consumer} is offline in group ${name}`);
  assert.equal(await run.connectionOpen(consumerId), true, `the connection of consumer ${consumer} is open`);
});

// The row of the item is assigned to the consumer, confirmed, and neither finalized nor a dead
// letter.
async function staysConfirmed(world: ChaosWorld, eventId: string, consumer: string): Promise<void>
{
  const found = await (await world.run()).row(only(world), eventId);
  const owner = world.consumer(consumer);
  assert.deepEqual(
    { consumerId: found?.consumerId, confirmed: found?.confirmed, finalized: found?.finalized, deadLettered: found?.deadLettered },
    { consumerId: owner.consumerId, confirmed: true, finalized: false, deadLettered: false },
    `the item stays confirmed with consumer ${consumer}`,
  );
}

Then('item {int} stays confirmed with consumer {string}', async (world: ChaosWorld, index: number, consumer: string) =>
{
  await staysConfirmed(world, await world.item(index), consumer);
});

Then('items {int} and {int} wait in group {string}, with no recovery', async (world: ChaosWorld, first: number, second: number, name: string) =>
{
  const run = await world.run();
  for (const index of [first, second])
  {
    const found = await run.row(world.group(name).name, await world.item(index));
    assert.deepEqual(
      { consumerId: found?.consumerId, confirmed: found?.confirmed, finalized: found?.finalized, deadLettered: found?.deadLettered, recoveries: found?.recoveries },
      { consumerId: null, confirmed: false, finalized: false, deadLettered: false, recoveries: 0 },
      `item ${index} waits with no recovery`,
    );
  }
});

Then('the stop of consumer {string} has not ended', async (world: ChaosWorld, consumer: string) =>
{
  const owner = world.consumer(consumer);
  assert.equal(await (await world.run()).ping(owner), true, `the process of consumer ${consumer} answers`);
  assert.equal(owner.sawStopped ?? false, false, `the stop of consumer ${consumer} has not ended`);
});

When('the test ends the side effect of item {int}', async (world: ChaosWorld, index: number) =>
{
  const run = await world.run();
  const eventId = await world.item(index);
  const consumerId = run.tasksOf(only(world), eventId).at(-1)?.consumerId;
  const owner = run.consumers.find(candidate => candidate.consumerId === consumerId);
  assert.ok(owner, `no consumer runs the task of item ${index}`);
  run.release(owner);
});

When('the test ends the side effect of consumer {string}', async (world: ChaosWorld, consumer: string) =>
{
  (await world.run()).release(world.consumer(consumer));
});

Then('consumer {string} finalizes item {int}, and its process ends with code 0', async (world: ChaosWorld, consumer: string, index: number) =>
{
  const run = await world.run();
  const owner = world.consumer(consumer);
  await owner.exited;
  await run.until(async () => owner.sawStopped ?? false, Boolean, `consumer ${consumer} reports the end of its stop`, 10_000);
  assert.deepEqual({ cause: owner.cause, code: owner.code }, { cause: 'graceful', code: 0 });
  const found = await run.row(only(world), await world.item(index));
  assert.deepEqual({ consumerId: found?.consumerId, finalized: found?.finalized, finalizations: found?.finalizations }, { consumerId: owner.consumerId, finalized: true, finalizations: 1 });
});

Then('the confirmation of item {int} by consumer {string} is refused with SQLSTATE 55000, and consumer {string} starts no task for it', async (world: ChaosWorld, index: number, consumer: string) =>
{
  const run = await world.run();
  const owner = world.consumer(consumer);
  const eventId = await world.item(index);
  assert.deepEqual(owner.refusals.map(refusal => [refusal.eventId, refusal.code]), [[eventId, '55000']], `consumer ${consumer} reports one refusal`);
  assert.deepEqual(run.tasksOf(only(world), eventId).filter(task => task.consumerId === owner.consumerId), [], `consumer ${consumer} starts no task for item ${index}`);
  assert.deepEqual(run.confirmationsOf(only(world), eventId).filter(record => record.consumerId === owner.consumerId), [], `consumer ${consumer} has no confirmation of item ${index}`);
});

// Waits until the consumer finalized each item, and checks its task: one task of the attempt,
// on that consumer.
async function finalizesWith(world: ChaosWorld, consumer: string, indexes: number[], attempt: number): Promise<void>
{
  const run = await world.run();
  const owner = world.consumer(consumer);
  for (const index of indexes)
  {
    const eventId = await world.item(index);
    const found = await run.until(() => run.row(only(world), eventId), row => row?.finalized === true, `consumer ${consumer} finalizes item ${index}`);
    assert.deepEqual({ consumerId: found?.consumerId, recoveries: found?.recoveries, finalizations: found?.finalizations }, { consumerId: owner.consumerId, recoveries: attempt - 1, finalizations: 1 });
    assert.deepEqual(run.tasksOf(only(world), eventId).filter(task => task.consumerId === owner.consumerId).map(task => task.attempt), [attempt]);
  }
}

Then('consumer {string} finalizes items {int} and {int} with attempt {int}', async (world: ChaosWorld, consumer: string, first: number, second: number, attempt: number) =>
{
  await finalizesWith(world, consumer, [first, second], attempt);
});

Then('consumer {string} finalizes item {int} with attempt {int}', async (world: ChaosWorld, consumer: string, index: number, attempt: number) =>
{
  await finalizesWith(world, consumer, [index], attempt);
});

Then('group {string} has no dead letter, and recovered no event', async (world: ChaosWorld, name: string) =>
{
  const rows = await (await world.run()).rows(world.group(name).name);
  assert.deepEqual(rows.filter(row => row.deadLettered || row.recoveries > 0), []);
});

// The states of an item: a dead letter (confirmed or not), or finalized with an attempt, and
// with a count of tasks.
const states: Record<string, (row: QueueRow, tasks: number) => boolean> = {
  'a confirmed dead letter': row => row.deadLettered && row.confirmed,
  'an unconfirmed dead letter': row => row.deadLettered && !row.confirmed,
};

function reached(state: string, row: QueueRow | undefined, tasks: number): boolean
{
  if (!row) return false;
  const known = states[state];
  if (known) return known(row, tasks);
  const match = /^finalized with attempt (\d+)(?:, after (\d+) tasks?)?$/u.exec(state);
  assert.ok(match, `unknown state "${state}"`);
  return row.finalized && row.finalizations === 1 && row.recoveries + 1 === Number(match[1]) && (match[2] === undefined || tasks === Number(match[2]));
}

// Waits until the item reaches the state, and prints its row.
async function reaches(world: ChaosWorld, eventId: string, state: string, describe: string, group = only(world)): Promise<void>
{
  const run = await world.run();
  // After a restart of the server, the closure waits for a new registration, so the limit is
  // higher than the default.
  const found = await run.until(async () => ({ row: await run.row(group, eventId), tasks: run.tasksOf(group, eventId).length }), value => reached(state, value.row, value.tasks), `${describe} is "${state}"`, 120_000);
  report(`${describe}: ${state}`, [{ ...found.row, tasks: found.tasks }]);
}

Then('item {int} of group {string} is {string}', async (world: ChaosWorld, index: number, _name: string, state: string) =>
{
  await reaches(world, await world.item(index), state, `item ${index}`);
});

Then('the item of consumer {string} is {string}', async (world: ChaosWorld, consumer: string, state: string) =>
{
  const root = world.itemOf.get(consumer);
  assert.ok(root, `consumer ${consumer} has no item`);
  await reaches(world, (await world.run()).eventId(root), state, `the item of consumer ${consumer}`);
});

async function itemOf(world: ChaosWorld, consumer: string): Promise<string>
{
  const root = world.itemOf.get(consumer);
  assert.ok(root, `consumer ${consumer} has no item`);
  return (await world.run()).eventId(root);
}

Then('the item of consumer {string} stays confirmed with consumer {string}, and consumer {string} stays online', async (world: ChaosWorld, consumer: string, holder: string, online: string) =>
{
  const run = await world.run();
  await staysConfirmed(world, await itemOf(world, consumer), holder);
  const owner = world.consumer(online);
  assert.equal(owner.alive, true, `the process of consumer ${online} runs`);
  assert.deepEqual(await run.consumerState(only(world), owner.consumerId ?? ''), { offline: false, draining: false }, `consumer ${online} is online`);
});

Then('the item of consumer {string} stays confirmed with consumer {string}', async (world: ChaosWorld, consumer: string, holder: string) =>
{
  await staysConfirmed(world, await itemOf(world, consumer), holder);
});

Then('the ongoing list shows the item of consumer {string} with its confirmation time', async (world: ChaosWorld, consumer: string) =>
{
  const eventId = await itemOf(world, consumer);
  const owner = world.consumer(consumer);
  const ongoing = await sdk.consumerQueueReadOngoing(await world.reader(), { groupFilter: only(world) });
  const found = ongoing.find(work => work.eventId === eventId);
  report('The ongoing list', ongoing);
  assert.equal(found?.consumerId, owner.consumerId, 'the ongoing list shows the consumer of the item');
  assert.ok(found?.consumerConfirmedQueuedEvent, 'the ongoing list shows the confirmation time');
});

When('another connection unregisters consumer {string} from group {string}', async (world: ChaosWorld, consumer: string, name: string) =>
{
  const run = await world.run();
  const owner = world.consumer(consumer);
  owner.unregisteredByTest = true;
  await sdk.consumersUnregisterOtherWithRetry(await world.writer(), world.group(name).name, owner.consumerId ?? '');
  await run.until(async () => owner.sawUnregistered ?? false, Boolean, `consumer ${consumer} reports its unregistration`, 10_000);
});

When('the operator ends the connection of consumer {string} with pg_terminate_backend', async (world: ChaosWorld, consumer: string) =>
{
  await (await world.run()).kill(world.consumer(consumer), 'terminate');
});

Then('the dead-letter list of group {string} shows items {int} and {int}, with consumer {string}', async (world: ChaosWorld, name: string, first: number, second: number, consumer: string) =>
{
  const run = await world.run();
  const group = world.group(name).name;
  const eventIds = [await world.item(first), await world.item(second)];
  const reader = await world.reader();
  world.deadLetters = await run.until(() => sdk.consumerQueueReadDeadLetters(reader, { groupFilter: group }), list => eventIds.every(eventId => list.some(letter => letter.eventId === eventId)), `the dead-letter list of group ${name} shows items ${first} and ${second}`);
  report('The dead-letter list', world.deadLetters);
  const owner = world.consumer(consumer);
  assert.deepEqual(world.deadLetters.map(letter => [letter.eventId, letter.consumerId]).sort(), eventIds.map(eventId => [eventId, owner.consumerId]).sort());
});

Then('the dead-letter list shows a confirmation time for item {int}, and SQL NULL for item {int}', async (world: ChaosWorld, confirmed: number, unconfirmed: number) =>
{
  const find = async (index: number): Promise<sdk.DeadLetter | undefined> =>
  {
    const eventId = await world.item(index);
    return world.deadLetters.find(letter => letter.eventId === eventId);
  };
  assert.ok((await find(confirmed))?.consumerConfirmedQueuedEvent instanceof Date, `item ${confirmed} has a confirmation time`);
  assert.equal((await find(unconfirmed))?.consumerConfirmedQueuedEvent, null, `item ${unconfirmed} has no confirmation time`);
});

Then(/^the dead-letter statistics (?:still )?count (\d+) dead letters of the aggregate$/u, async (world: ChaosWorld, count: string) =>
{
  const statistics = await sdk.statisticsReadDeadLetters(await world.administrator());
  const found = statistics.find(row => row.aggregate === world.aggregate);
  assert.equal(found?.deadLetters, Number(count), `the statistics of aggregate ${world.aggregate}: ${JSON.stringify(found)}`);
});

When('a connection with writer_log handles each dead letter of group {string}', async (world: ChaosWorld, name: string) =>
{
  const group = world.group(name).name;
  const writer = await world.writer();
  const started = Date.now();
  for (const letter of await sdk.consumerQueueReadDeadLetters(await world.reader(), { groupFilter: group }))
  {
    await sdk.consumersHandleDeadLetterWithRetry(writer, group, letter.eventId);
    world.handleCalls += 1;
  }
  console.log(`The connection handled ${world.handleCalls} dead letters with ${world.handleCalls} calls in ${Date.now() - started} ms.`);
});

Then('the connection made {int} calls, and each dead letter has one {string}', async (world: ChaosWorld, calls: number, event: string) =>
{
  assert.equal(world.handleCalls, calls);
  const owner = await world.owner();
  const group = only(world);
  for (const letter of world.deadLetters)
  {
    const { rows } = await owner.query<{ events: number }>("SELECT\n  COUNT(*)::INTEGER AS events\nFROM\n  log AS l\nWHERE\n  l.aggregate = 'system consumer coordination'\n  AND l.root = $1\n  AND l.event = $2\n  AND l.event_body ->> 'event_id' = $3", [group, event, letter.eventId]);
    assert.equal(rows[0]?.events, 1, `dead letter ${letter.eventId} has one "${event}"`);
  }
});

Then('the dead-letter list of group {string} is empty', async (world: ChaosWorld, name: string) =>
{
  assert.deepEqual(await sdk.consumerQueueReadDeadLetters(await world.reader(), { groupFilter: world.group(name).name }), []);
});

Then('items {int} and {int} stay confirmed with consumer {string}, and no event of group {string} is released', async (world: ChaosWorld, first: number, second: number, consumer: string, name: string) =>
{
  for (const index of [first, second]) await staysConfirmed(world, await world.item(index), consumer);
  assert.equal(await (await world.run()).released(world.group(name).name), 0, `no event of group ${name} is released`);
});

Then('items {int} and {int} of group {string} are {string}, and consumer {string} started no task for them', async (world: ChaosWorld, first: number, second: number, _name: string, state: string, consumer: string) =>
{
  const run = await world.run();
  const owner = world.consumer(consumer);
  // "confirmed dead letters" is the plural of "a confirmed dead letter".
  const single = state === 'confirmed dead letters' ? 'a confirmed dead letter' : state;
  for (const index of [first, second])
  {
    const eventId = await world.item(index);
    await reaches(world, eventId, single, `item ${index}`);
    assert.deepEqual(run.tasksOf(only(world), eventId).filter(task => task.consumerId === owner.consumerId), [], `consumer ${consumer} started no task for item ${index}`);
  }
});

Given('1 consumer in each group works serially', async (world: ChaosWorld) =>
{
  const run = await world.run();
  for (const [key, group] of world.groups) world.named.set(key, await run.startConsumer(group.name, 'serial', { replace: false }));
});

Given('in each group, the consumer started the task of item {int}, and holds item {int} unconfirmed', async (world: ChaosWorld, task: number, held: number) =>
{
  for (const [key, group] of world.groups)
  {
    await startedTask(world, key, task, group.name);
    await holdsUnconfirmed(world, key, held, group.name);
  }
});

When('the server crashes and starts again, and all its connections end', async (world: ChaosWorld) =>
{
  const run = await world.run();
  // Each stand-in first answers that it expects the errors of the restart.
  for (const consumer of run.consumers) if (consumer.alive) await run.expectRestart(consumer);
  for (const consumer of run.consumers) if (consumer.alive) world.before.set(consumer, consumer.consumerId);
  run.restarted();
  await world.crash();
});

Then('each consumer process connects again as a new consumer, and no process ends', async (world: ChaosWorld) =>
{
  const run = await world.run();
  for (const [consumer, before] of world.before) await run.until(async () => consumer.consumerId, after => after !== before, `the consumer of group ${consumer.settings.group} connects again`, 120_000);
  report('The consumers after the restart', [...world.before].map(([consumer, before]) => ({ group: consumer.settings.group, before, after: consumer.consumerId, alive: consumer.alive, 'failed attempts': consumer.attemptFailures })));
  assert.deepEqual([...world.before.keys()].filter(consumer => !consumer.alive), [], 'no consumer process ends');
});

Then('in group {string}, item {int} is {string}, and item {int} is {string}', async (world: ChaosWorld, name: string, first: number, firstState: string, second: number, secondState: string) =>
{
  const group = world.group(name).name;
  await reaches(world, await world.item(first), firstState, `item ${first} of group ${name}`, group);
  await reaches(world, await world.item(second), secondState, `item ${second} of group ${name}`, group);
});
