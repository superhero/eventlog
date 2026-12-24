// The supervisor of a chaos run (RFC 0057, question 8). It starts the stand-in processes, kills
// them, starts new consumers in their place, records each side effect, and reads the outcome
// of each event from the database at the end. A kill with SIGKILL ends the process, and a new
// process starts. A kill with pg_terminate_backend ends only the connection: the SDK helper of
// the process connects again as a new consumer (RFC 0057, option G).
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type pg from 'pg';
import { delay, exitUnregistered, random, settleMilliseconds } from './protocol.ts';
import type { ConfirmProfile, ConsumerMessage, ConsumerSettings, ProducerItem, ProducerMessage, ProducerSettings, TestMessage } from './protocol.ts';

export type Refusal = Extract<ConsumerMessage, { type: 'refused' }>;

export type RecoveryMode = 'NO_RECOVERY' | 'ACK_RECOVERY' | 'DLQ_RECOVERY';
export type KillMethod = 'SIGKILL' | 'terminate';
// How a consumer process died: killed by the test, stopped by a poison item, an unregistration,
// a failure, or stopped at the end of the run. A pg_terminate_backend does not end the process.
// A graceful stop of the test (stop() of the helper, then code 0) is not a death.
export type DeathCause = 'SIGKILL' | 'poison' | 'unregistered' | 'failed' | 'stopped' | 'graceful';
// The targeted kills: in a task of an item without a deadline, in a task of an item with a
// deadline, and before the confirmation of a consumer that confirms late.
export type Target = 'task' | 'deadline task' | 'before confirmation';

export interface Consumer
{
  child: ChildProcess;
  settings: ConsumerSettings;
  replace: boolean;
  // The consumer ID of the current connection. The IDs of the connections that the test ended
  // with pg_terminate_backend are in ChaosRun.terminated.
  consumerId?: string;
  registered: boolean;
  alive: boolean;
  killedBy?: KillMethod;
  stopped?: boolean;
  cause?: DeathCause;
  code?: number | null;
  // The events that it took and did not finalize.
  holds: Set<string>;
  exited: Promise<void>;
  // The test asked for a graceful stop, and the process reported its end.
  stopping?: boolean;
  sawStopped?: boolean;
  // The test unregistered it from another connection, and the process reported it.
  unregisteredByTest?: boolean;
  sawUnregistered?: boolean;
  // The test expects the errors of a restart of the server.
  restartExpected?: boolean;
  attemptFailures: number;
  // The event IDs that the helper gave to the handler, and the refused confirmations.
  notified: Set<string>;
  refusals: Refusal[];
  pongs: Map<number, () => void>;
}

export interface Attempt
{
  consumerId: string;
  attempt: number;
  at: number;
}

export interface QueueRow
{
  eventId: string;
  consumerId: string | null;
  confirmed: boolean;
  finalized: boolean;
  deadLettered: boolean;
  deadline: boolean;
  recoveries: number;
  finalizations: number;
}

export interface Outcome
{
  group: string;
  mode: RecoveryMode;
  limit: number;
  rows: QueueRow[];
  // The cause of each dead letter, by event ID.
  causes: Map<string, string>;
  problems: string[];
  totals: Record<string, number | string>;
}

const pair = (group: string, eventId: string): string => `${group} ${eventId}`;

export class ChaosRun
{
  readonly consumers: Consumer[] = [];
  // By group and event: each task (side effect), and each assignment that a consumer took.
  readonly tasks = new Map<string, Attempt[]>();
  readonly taken = new Map<string, Attempt[]>();
  // By group and event: each confirmation, with its consumer and attempt.
  readonly confirmations = new Map<string, Attempt[]>();
  // One map of root to event ID for each producer process, in start order.
  readonly producers: Map<string, string>[] = [];
  readonly targets = new Map<Target, { group: string; eventId: string; consumerId: string }>();
  readonly failures: string[] = [];
  // The random kills: the group of the victim, the method, and the events in flight.
  readonly kills: { group: string; method: KillMethod; holds: number }[] = [];
  // The consumer IDs of the connections that ended with work in flight, and whose process did
  // not die: by pg_terminate_backend, a restart of the server, or the time limit of a stop.
  readonly terminated: string[] = [];
  items: ProducerItem[] = [];
  private readonly plan: { target: Target; method: KillMethod }[] = [];
  private readonly timers: NodeJS.Timeout[] = [];
  // The random kills: how many the test planned, and the progress and method of each of the
  // others. The progress is the count of the group and event pairs that a consumer took: the
  // first "taken" message of each pair counts once.
  private randomPlanned = 0;
  private readonly thresholds: { at: number; method: KillMethod }[] = [];
  private readonly started = new Set<string>();
  private producer?: { child: ChildProcess; exited: Promise<void> };
  // The kills with pg_terminate_backend run one after the other on the killer connection.
  private terminating: Promise<void> = Promise.resolve();
  // Each part has its own generator, and all of them come from the seed of the scenario. Thus a
  // retry or a change of timing in one part does not move the values of the other parts. The
  // victims and the consumer seeds still go to whichever kill or consumer comes first.
  private readonly random: { thresholds: () => number; victims: () => number; methods: () => number; consumers: () => number };
  private supervising = true;
  private pings = 0;

  // The owner reads the state of the database. The killer is a second owner connection, so a
  // kill does not wait behind a read of the owner.
  constructor(public owner: pg.Client, public killer: pg.Client, readonly uris: { consumer: string; reader: string; publisher: string }, readonly seed: number)
  {
    const seeds = random(seed);
    const part = (): (() => number) => random(Math.floor(seeds() * 4_294_967_296));
    this.random = { thresholds: part(), victims: part(), methods: part(), consumers: part() };
  }

  // Starts a consumer, and returns when it is registered in its group, or when it ended first.
  // With replace, a new consumer with the same settings starts when it dies.
  startConsumer(group: string, profile: ConfirmProfile, options: { replace?: boolean; hold?: 'unconfirmed' | 'confirmed'; whenUnregistered?: 'stay' } = {}): Promise<Consumer>
  {
    const settings: ConsumerSettings = {
      uri: this.uris.consumer, readerUri: this.uris.reader, group, profile,
      seed: Math.floor(this.random.consumers() * 4_294_967_296), confirmMilliseconds: [300, 600], taskMilliseconds: [300, 600],
      ...options.hold ? { hold: options.hold } : {},
      ...options.whenUnregistered ? { whenUnregistered: options.whenUnregistered } : {},
    };
    const child = fork(new URL('./consumer.ts', import.meta.url), [], { env: { ...process.env, CHAOS_SETTINGS: JSON.stringify(settings) }, execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    let ready: (consumer: Consumer) => void = () => undefined;
    const started = new Promise<Consumer>(done => ready = done);
    const consumer: Consumer = { child, settings, replace: options.replace ?? true, registered: false, alive: true, holds: new Set(), exited: new Promise(done => child.once('exit', () => done())), attemptFailures: 0, notified: new Set(), refusals: [], pongs: new Map() };
    this.consumers.push(consumer);
    child.on('message', (message: ConsumerMessage) =>
    {
      this.receive(consumer, message);
      if (message.type === 'registered') ready(consumer);
    });
    child.once('exit', (code, signal) =>
    {
      consumer.alive = false;
      consumer.code = code;
      consumer.cause = consumer.killedBy === 'SIGKILL' ? 'SIGKILL' : consumer.stopped ? 'stopped' : consumer.stopping && code === 0 ? 'graceful' : signal === 'SIGKILL' ? 'poison' : code === exitUnregistered ? 'unregistered' : 'failed';
      if (consumer.cause === 'unregistered' || consumer.cause === 'failed') this.failures.push(`consumer ${consumer.consumerId ?? child.pid} ended with code ${code} (${consumer.cause}) and no kill`);
      for (const pong of consumer.pongs.values()) pong();
      ready(consumer);
      if (this.supervising && consumer.replace && consumer.cause !== 'graceful') void this.startConsumer(group, profile, options);
    });
    return started;
  }

  // A message with a new consumer ID comes from a new connection of the same process. The old
  // connection is closed, and its work is no longer in flight in this process.
  private connected(consumer: Consumer, consumerId: string): void
  {
    if (consumer.consumerId === consumerId) return;
    if (consumer.consumerId)
    {
      consumer.holds.clear();
      delete consumer.killedBy;
    }
    consumer.consumerId = consumerId;
  }

  private receive(consumer: Consumer, message: ConsumerMessage): void
  {
    if ('consumerId' in message) this.connected(consumer, message.consumerId);
    switch (message.type)
    {
      case 'registered':
        consumer.registered = true;
        return;
      case 'finalized':
        consumer.holds.delete(pair(message.group, message.eventId));
        return;
      case 'confirmed':
      {
        const key = pair(message.group, message.eventId);
        this.confirmations.set(key, [...this.confirmations.get(key) ?? [], { consumerId: message.consumerId, attempt: message.attempt, at: Date.now() }]);
        return;
      }
      case 'failed':
        this.failures.push(`consumer ${consumer.consumerId}: ${message.message}`);
        return;
      case 'notified':
        consumer.notified.add(message.eventId);
        return;
      // A refusal is expected only after a stop or an unregistration by the test, so the other
      // scenarios stay strict.
      case 'refused':
        consumer.refusals.push(message);
        if (!consumer.stopping && !consumer.unregisteredByTest) this.failures.push(`consumer ${message.consumerId}: the confirmation of ${message.eventId} was refused with SQLSTATE ${message.code}, with no stop or unregistration`);
        return;
      case 'stopped':
        consumer.sawStopped = true;
        if (!consumer.stopping) this.failures.push(`consumer ${consumer.consumerId}: stopped, but the test did not stop it`);
        return;
      case 'unregistered':
        consumer.sawUnregistered = true;
        if (!consumer.unregisteredByTest) this.failures.push(`consumer ${message.consumerId}: unregistered by another connection, but not by the test`);
        return;
      case 'pong':
        consumer.pongs.get(message.id)?.();
        consumer.pongs.delete(message.id);
        return;
      case 'attempt failed':
        consumer.attemptFailures += 1;
        if (!consumer.restartExpected) this.failures.push(`consumer ${consumer.consumerId}: ${message.message}`);
        return;
      case 'taken':
      case 'task':
      {
        const records = message.type === 'task' ? this.tasks : this.taken;
        const key = pair(message.group, message.eventId);
        records.set(key, [...records.get(key) ?? [], { consumerId: message.consumerId, attempt: message.attempt, at: Date.now() }]);
        consumer.holds.add(key);
        this.fire(consumer, message);
        if (message.type === 'taken' && !this.started.has(key))
        {
          this.started.add(key);
          while (this.thresholds[0] !== undefined && this.thresholds[0].at <= this.started.size)
          {
            const { method } = this.thresholds.shift() ?? { method: 'SIGKILL' };
            this.killBusy(method);
          }
        }
        return;
      }
      default:
        return;
    }
  }

  // The targeted kills fire one after the other, each on the first message that matches it. A
  // kill never targets an event that an earlier kill targeted.
  private fire(consumer: Consumer, message: Extract<ConsumerMessage, { type: 'taken' | 'task' }>): void
  {
    const step = this.plan[0];
    const item = this.items[message.index];
    if (!step || !item || item.poison || !consumer.alive || consumer.killedBy) return;
    if ([...this.targets.values()].some(target => target.eventId === message.eventId)) return;
    const matches = step.target === 'before confirmation'
      ? message.type === 'taken' && consumer.settings.profile === 'late'
      : message.type === 'task' && Boolean(item.deadline) === (step.target === 'deadline task');
    if (!matches) return;
    this.plan.shift();
    this.targets.set(step.target, { group: message.group, eventId: message.eventId, consumerId: message.consumerId });
    void this.kill(consumer, step.method);
  }

  killOnce(target: Target, method: KillMethod): void
  {
    this.plan.push({ target, method });
  }

  get pendingKills(): Target[]
  {
    return this.plan.map(step => step.target);
  }

  async kill(consumer: Consumer, method: KillMethod): Promise<void>
  {
    if (!consumer.alive || consumer.killedBy) return;
    consumer.killedBy = method;
    const consumerId = consumer.consumerId;
    if (method === 'SIGKILL' || !consumerId) consumer.child.kill('SIGKILL');
    else
    {
      this.terminated.push(consumerId);
      this.terminating = this.terminating.then(async () =>
      {
        try
        {
          // The server process of the consumer ID, from its record (connections). The process of
          // the stand-in stays, and connects again as a new consumer.
          const { rows } = await this.killer.query<{ terminated: boolean }>('SELECT\n  pg_catalog.pg_terminate_backend (a.pid) AS terminated\nFROM\n  connections AS c\n  JOIN pg_catalog.pg_stat_activity AS a ON a.pid = c.pg_backend_pid\n    AND a.backend_start = c.pg_backend_start\nWHERE\n  c.connection_id = $1', [consumerId]);
          if (rows[0]?.terminated !== true) this.failures.push(`pg_terminate_backend did not end the connection of consumer ${consumerId}`);
        }
        catch (error)
        {
          this.failures.push(`pg_terminate_backend failed: ${String(error)}`);
        }
      });
      await this.terminating;
    }
  }

  // Plans count random kills, each with a random method. Each kill fires at a random point of
  // the progress: when the consumers took 5 to 60 % of the work (the group and event pairs).
  // Thus each kill fires while work is still in flight, also on a slow machine. The progress
  // counts the first "taken" message of a pair, not its finalization: many kills make many
  // dead letters, which are never finalized, and then a kill could never fire. The victim is a
  // consumer with work in flight: one consumer can take most of the work of its group, and a
  // new producer first sends the old items again, so an idle victim would test nothing. When
  // no consumer has work, the kill waits until one has. A consumer that holds its work for the
  // test of the watcher is never a random victim.
  // It returns the plan: the progress and the method of each kill, in the order that they fire.
  killAtRandom(count: number, total: number): { at: number; method: KillMethod }[]
  {
    this.randomPlanned += count;
    for (let index = 0; index < count; index++)
    {
      const at = Math.max(1, Math.ceil((0.05 + 0.55 * this.random.thresholds()) * total));
      const method: KillMethod = this.random.methods() < 0.5 ? 'SIGKILL' : 'terminate';
      this.thresholds.push({ at, method });
    }
    this.thresholds.sort((a, b) => a.at - b.at);
    return this.thresholds.map(step => ({ ...step }));
  }

  // The victim takes a value from its generator only when there is a busy consumer, so a wait
  // for work does not move the values.
  private killBusy(method: KillMethod): void
  {
    if (!this.supervising) return;
    const busy = this.consumers.filter(consumer => consumer.alive && consumer.registered && !consumer.killedBy && !consumer.settings.hold && consumer.holds.size > 0);
    if (!busy.length)
    {
      this.timers.push(setTimeout(() => this.killBusy(method), 20));
      return;
    }
    const victim = busy[Math.floor(this.random.victims() * busy.length)];
    if (!victim) return;
    this.kills.push({ group: victim.settings.group, method, holds: victim.holds.size });
    void this.kill(victim, method);
  }

  // The planned random kills that did not fire.
  get pendingRandomKills(): number
  {
    return this.randomPlanned - this.kills.length;
  }

  // Runs one producer process. With crashAt, the test kills it when it reports that item.
  private produce(settings: ProducerSettings, crashAt?: number): Promise<'done' | 'killed'>
  {
    const published = new Map<string, string>();
    this.producers.push(published);
    const child = fork(new URL('./producer.ts', import.meta.url), [], { env: { ...process.env, CHAOS_SETTINGS: JSON.stringify(settings) }, execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const exited = new Promise<void>(done => child.once('exit', () => done()));
    this.producer = { child, exited };
    let killed = false;
    child.on('message', (message: ProducerMessage) =>
    {
      if (message.type !== 'published') return;
      published.set(message.root, message.eventId);
      if (message.index === crashAt)
      {
        killed = true;
        child.kill('SIGKILL');
      }
    });
    return new Promise(done => child.once('exit', code =>
    {
      if (!killed && code !== 0 && this.supervising) this.failures.push(`the producer ended with code ${code}`);
      done(killed ? 'killed' : 'done');
    }));
  }

  // Publishes the items. After a crash, a new producer reads the input again from the start.
  async publish(aggregate: string, items: ProducerItem[], options: { crashAt?: number; intervalMilliseconds?: number } = {}): Promise<void>
  {
    this.items = items;
    const settings: ProducerSettings = { uri: this.uris.publisher, aggregate, event: 'requested', items, intervalMilliseconds: options.intervalMilliseconds ?? 50 };
    if (await this.produce(settings, options.crashAt) === 'killed' && this.supervising) await this.produce(settings);
  }

  // Waits until each group has one row for each item, and each row is finalized or a dead
  // letter. It reads the database, and fails at once on a failure of a stand-in. The time
  // limit is lower than the step limit in vitest.config.ts, so this message shows.
  async settle(groups: string[], count: number): Promise<void>
  {
    const deadline = Date.now() + settleMilliseconds(count);
    for (;;)
    {
      const { rows } = await this.owner.query<{ group: string; total: number; done: number }>("SELECT\n  q.consumer_group_name AS group,\n  COUNT(*)::INTEGER AS total,\n  COUNT(*) FILTER (WHERE q.consumer_finalized_queued_event IS NOT NULL\n    OR q.consumer_dead_lettered_queued_event IS NOT NULL)::INTEGER AS done\nFROM\n  consumer_queues AS q\nWHERE\n  q.consumer_group_name = ANY ($1::TEXT[])\nGROUP BY\n  q.consumer_group_name", [groups]);
      if (this.failures.length) throw new Error(this.failures.join('\n'));
      if (groups.every(group => rows.some(row => row.group === group && row.total === count && row.done === count))) return;
      if (Date.now() > deadline) throw new Error(`the work did not finish: ${JSON.stringify(rows)} of ${count} items, targeted kills not fired: ${this.pendingKills.join(', ') || 'none'}, random kills not fired: ${this.pendingRandomKills}`);
      await delay(200);
    }
  }

  // Ends the run: no new consumers, no new producer, no more random kills, and each live
  // process is killed, also a consumer that is still starting. A consumer is in the list from
  // its start, so none is missed.
  async stop(): Promise<void>
  {
    this.supervising = false;
    for (const timer of this.timers) clearTimeout(timer);
    for (const consumer of this.consumers)
    {
      if (!consumer.alive) continue;
      consumer.stopped = true;
      consumer.child.kill('SIGKILL');
    }
    this.producer?.child.kill('SIGKILL');
    await Promise.all([...this.consumers.map(consumer => consumer.exited), this.producer?.exited, this.terminating]);
  }

  // The consumers that died in the run. A consumer that the end of the run stopped did not die.
  deaths(cause?: DeathCause): Consumer[]
  {
    return this.consumers.filter(consumer => consumer.cause && consumer.cause !== 'stopped' && consumer.cause !== 'graceful' && (cause ? consumer.cause === cause : true));
  }

  private sendTo(consumer: Consumer, message: TestMessage): void
  {
    assert.ok(consumer.alive, `consumer ${consumer.consumerId} is not alive`);
    consumer.child.send(message);
  }

  // A graceful stop: the stand-in calls stop() of the helper, then ends with code 0.
  stopConsumer(consumer: Consumer): void
  {
    consumer.stopping = true;
    this.sendTo(consumer, { type: 'stop' });
  }

  // Gives a time limit to the stop that runs. The helper then closes the connection with its
  // work in flight, so the connection counts as a dead consumer for the outcome.
  limitStop(consumer: Consumer, timeoutMilliseconds: number): void
  {
    assert.ok(consumer.stopping && consumer.consumerId, 'the test stopped the consumer');
    this.terminated.push(consumer.consumerId);
    this.sendTo(consumer, { type: 'limit stop', timeoutMilliseconds });
  }

  // Opens the gate of the gated tasks of the process.
  release(consumer: Consumer): void
  {
    this.sendTo(consumer, { type: 'release' });
  }

  // Resolves with true when the process answers, and with false when it ends first. The IPC
  // channel keeps the order, so each message that the process sent before the answer is
  // recorded when this resolves.
  ping(consumer: Consumer): Promise<boolean>
  {
    if (!consumer.alive) return Promise.resolve(false);
    const id = ++this.pings;
    return new Promise(done =>
    {
      consumer.pongs.set(id, () => done(consumer.alive));
      consumer.child.send({ type: 'ping', id } satisfies TestMessage);
    });
  }

  async expectRestart(consumer: Consumer): Promise<void>
  {
    consumer.restartExpected = true;
    this.sendTo(consumer, { type: 'expect restart' });
    assert.ok(await this.ping(consumer), `consumer ${consumer.consumerId} ended`);
  }

  // The consumers of a restart of the server: each connection that the restart ended counts as
  // a dead consumer for the outcome.
  restarted(): void
  {
    for (const consumer of this.consumers) if (consumer.alive && consumer.consumerId) this.terminated.push(consumer.consumerId);
  }

  // Reads until done, each 50 ms. It fails at once on a failure of a stand-in, and at the limit
  // with the last value. The limit only stops a test that hangs (SOP 0021, step 4).
  async until<T>(read: () => Promise<T>, done: (value: T) => boolean, describe: string, limit = 60_000): Promise<T>
  {
    const deadline = Date.now() + limit;
    for (;;)
    {
      const value = await read();
      if (this.failures.length) throw new Error(this.failures.join('\n'));
      if (done(value)) return value;
      if (Date.now() > deadline) throw new Error(`${describe}: not reached in ${limit} ms. Last value: ${JSON.stringify(value)}`);
      await delay(50);
    }
  }

  // The event ID of a root, from any producer of the run.
  eventId(root: string): string
  {
    for (const published of this.producers)
    {
      const found = published.get(root);
      if (found) return found;
    }
    throw new Error(`no producer published ${root}`);
  }

  async row(group: string, eventId: string): Promise<QueueRow | undefined>
  {
    return (await this.rows(group)).find(candidate => candidate.eventId === eventId);
  }

  // The state of a consumer in a group, from the consumers table.
  async consumerState(group: string, consumerId: string): Promise<{ offline: boolean; draining: boolean } | undefined>
  {
    const { rows } = await this.owner.query<{ offline: boolean; draining: boolean }>('SELECT\n  c.consumer_offline IS NOT NULL AS offline,\n  c.consumer_draining AS draining\nFROM\n  consumers AS c\nWHERE\n  c.consumer_group_name = $1\n  AND c.consumer_id = $2', [group, consumerId]);
    return rows[0];
  }

  // True while the server process of the consumer ID runs.
  async connectionOpen(consumerId: string): Promise<boolean>
  {
    const { rows } = await this.owner.query<{ open: boolean }>('SELECT\n  EXISTS (\n    SELECT\n    FROM\n      connections AS c\n      JOIN pg_catalog.pg_stat_activity AS a ON a.pid = c.pg_backend_pid\n        AND a.backend_start = c.pg_backend_start\n    WHERE\n      c.connection_id = $1) AS open', [consumerId]);
    return rows[0]?.open === true;
  }

  // The count of "event released" of a group.
  async released(group: string): Promise<number>
  {
    const { rows } = await this.owner.query<{ released: number }>("SELECT\n  COUNT(*)::INTEGER AS released\nFROM\n  log AS l\nWHERE\n  l.aggregate = 'system consumer coordination'\n  AND l.root = $1\n  AND l.event = 'event released'", [group]);
    return rows[0]?.released ?? 0;
  }

  async rows(group: string): Promise<QueueRow[]>
  {
    const { rows } = await this.owner.query<QueueRow>("SELECT\n  q.event_id::TEXT AS \"eventId\",\n  q.consumer_id::TEXT AS \"consumerId\",\n  q.consumer_confirmed_queued_event IS NOT NULL AS confirmed,\n  q.consumer_finalized_queued_event IS NOT NULL AS finalized,\n  q.consumer_dead_lettered_queued_event IS NOT NULL AS \"deadLettered\",\n  q.consumer_deadline_queued_event IS NOT NULL AS deadline,\n  q.consumer_recoveries AS recoveries,\n  (\n    SELECT\n      COUNT(*)::INTEGER\n    FROM\n      log AS l\n    WHERE\n      l.aggregate = 'system consumer coordination'\n      AND l.root = q.consumer_group_name\n      AND l.event = 'event finalized'\n      AND l.event_body ->> 'event_id' = q.event_id::TEXT) AS finalizations\nFROM\n  consumer_queues AS q\nWHERE\n  q.consumer_group_name = $1\nORDER BY\n  q.event_id", [group]);
    return rows;
  }

  tasksOf(group: string, eventId: string): Attempt[]
  {
    return this.tasks.get(pair(group, eventId)) ?? [];
  }

  confirmationsOf(group: string, eventId: string): Attempt[]
  {
    return this.confirmations.get(pair(group, eventId)) ?? [];
  }

  takenOf(group: string, eventId: string): Attempt[]
  {
    return this.taken.get(pair(group, eventId)) ?? [];
  }

  // The outcome of each event in a group, with the rules of its recovery mode (RFC 0057):
  // - each event is finalized once, or is a dead letter of a consumer that died;
  // - each dead letter has a cause that the mode allows;
  // - with NO_RECOVERY and ACK_RECOVERY, a task runs at most once, and an unconfirmed dead
  //   letter had no task;
  // - with DLQ_RECOVERY, a task runs at most once for each attempt;
  // - the last task of a finalized event has the attempt number of its last assignment;
  // - with NO_RECOVERY, no event is recovered; in each mode, no event has more recoveries than
  //   the limit of its group;
  // - with ACK_RECOVERY, confirmed work does not come back: no confirmation has an attempt
  //   lower than the last attempt of the event.
  async outcome(group: string, mode: RecoveryMode, limit: number): Promise<Outcome>
  {
    const rows = await this.rows(group);
    // The consumers that died: the last consumer of each process that died, and each connection
    // that pg_terminate_backend ended.
    const dead = new Set([...this.deaths().map(consumer => consumer.consumerId), ...this.terminated]);
    const causes = new Map<string, string>();
    const problems: string[] = [];
    for (const row of rows)
    {
      const tasks = this.tasksOf(group, row.eventId);
      const attempts = tasks.map(record => record.attempt);
      if (row.finalized === row.deadLettered) problems.push(`${row.eventId}: lost, neither finalized nor a dead letter`);
      if (row.finalized && row.finalizations !== 1) problems.push(`${row.eventId}: finalized ${row.finalizations} times`);
      if (row.finalized && Math.max(0, ...attempts) !== row.recoveries + 1) problems.push(`${row.eventId}: finalized, but its last task has attempt ${Math.max(0, ...attempts)}, not ${row.recoveries + 1}`);
      if (row.deadLettered)
      {
        const cause = deadLetterCause(row, mode, limit);
        causes.set(row.eventId, cause);
        if (cause === 'unknown') problems.push(`${row.eventId}: a dead letter with no cause that ${mode} allows: ${JSON.stringify(row)}`);
        if (!dead.has(row.consumerId ?? '')) problems.push(`${row.eventId}: a dead letter of consumer ${row.consumerId}, which did not die`);
        if (mode !== 'DLQ_RECOVERY' && !row.confirmed && tasks.length) problems.push(`${row.eventId}: an unconfirmed dead letter, but its task ran`);
      }
      if (mode !== 'DLQ_RECOVERY' && tasks.length > 1) problems.push(`${row.eventId}: the task ran ${tasks.length} times in ${mode}`);
      if (new Set(attempts).size !== attempts.length) problems.push(`${row.eventId}: a task ran twice in one attempt: ${attempts.join(', ')}`);
      if (tasks.length > row.recoveries + 1) problems.push(`${row.eventId}: ${tasks.length} tasks, but only ${row.recoveries} recoveries`);
      if (mode === 'NO_RECOVERY' && row.recoveries > 0) problems.push(`${row.eventId}: ${row.recoveries} recoveries in NO_RECOVERY`);
      if (row.recoveries > limit) problems.push(`${row.eventId}: ${row.recoveries} recoveries, more than the limit of ${limit}`);
      const returned = this.confirmationsOf(group, row.eventId).filter(record => record.attempt < row.recoveries + 1);
      if (mode === 'ACK_RECOVERY' && returned.length) problems.push(`${row.eventId}: confirmed in attempt ${returned.map(record => record.attempt).join(', ')}, but recovered to attempt ${row.recoveries + 1} in ACK_RECOVERY`);
    }
    const count = (predicate: (row: QueueRow) => boolean): number => rows.filter(predicate).length;
    const totals: Record<string, number | string> = {
      group, mode, limit, events: rows.length,
      finalized: count(row => row.finalized),
      'dead letters': count(row => row.deadLettered),
      'dead-letter causes': [...new Set(causes.values())].sort().map(cause => `${cause}: ${[...causes.values()].filter(value => value === cause).length}`).join('; ') || 'none',
      'events recovered': count(row => row.recoveries > 0),
      recoveries: rows.reduce((sum, row) => sum + row.recoveries, 0),
      tasks: rows.reduce((sum, row) => sum + this.tasksOf(group, row.eventId).length, 0),
      'events with a task twice or more': count(row => this.tasksOf(group, row.eventId).length > 1),
    };
    return { group, mode, limit, rows, causes, problems, totals };
  }
}

// The cause of a dead letter, from its row and the recovery mode of its group.
export function deadLetterCause(row: QueueRow, mode: RecoveryMode, limit: number): string
{
  const confirmed = row.confirmed ? 'confirmed' : 'unconfirmed';
  if (mode === 'NO_RECOVERY') return `NO_RECOVERY, ${confirmed}`;
  if (mode === 'ACK_RECOVERY' && row.confirmed) return 'ACK_RECOVERY, confirmed';
  if (mode === 'DLQ_RECOVERY' && row.confirmed && row.deadline) return 'DLQ_RECOVERY, deadline';
  if (row.recoveries >= limit) return `recovery limit, ${confirmed}`;
  return 'unknown';
}
