// A stand-in consumer: a service that follows SOP 0010 with the SDK (RFC 0057, question
// 8). For each item, it confirms, records the side effect with the test, "does the task" (a
// short random wait), and finalizes. The test kills it at random times. The SDK helper
// startConsumer keeps it online: after a lost connection, it connects again as a new consumer
// in the same process (RFC 0057, option G). The test can also stop it with stop() of the
// helper, open the gate of the gated tasks, and tell it to expect a restart of the server.
import pg from 'pg';
import type { Consumer, ConsumerContext, EventNotification } from '../../dist/index.js';
import {
  completeNotification,
  consumerClientDefaults,
  ConsumerConnectionLostError,
  ConsumerStopTimeoutError,
  consumersConfirmWithRetry,
  finalizeEvent,
  startConsumer,
} from '../../dist/index.js';
import type { ConsumerSettings, TestMessage } from './protocol.ts';
import { between, delay, exitFailed, exitUnregistered, random, send } from './protocol.ts';

const settings = JSON.parse(process.env.CHAOS_SETTINGS ?? '{}') as ConsumerSettings;
const next = random(settings.seed);
// The waits before a new connection have their own generator, so they do not move the values
// of the tasks.
const jitter = random(settings.seed ^ 0x9e37_79b9);
// After "expect restart", the errors of the restart are expected until the next registration.
let restartExpected = false;

const message = (error: unknown): string => error instanceof Error ? error.stack ?? error.message : String(error);

// A lost connection is the work of the helper, and the test asks for the time limit of a stop.
// Each other error is a failure of the stand-in,
// which fails the test, except while the test expects a restart of the server.
function fail(error: unknown): void
{
  if (restartExpected)
  {
    void send({ type: 'attempt failed', message: message(error) });
    return;
  }
  if (error instanceof ConsumerConnectionLostError || error instanceof ConsumerStopTimeoutError) return;
  void send({ type: 'failed', message: message(error) }).finally(() => process.exit(exitFailed));
}

// The reader is used only when a notification leaves out the body. A pool opens no connection
// until then.
const reader = new pg.Pool({ connectionString: settings.readerUri, max: 1 });
reader.on('error', fail);
// The test is the supervisor. When it ends, the IPC channel closes, and the stand-in stops, so
// no process stays after a failed run. When the channel closed before the listener was added,
// no event comes, so the stand-in checks the channel once.
process.on('disconnect', () => process.exit(exitFailed));
if (!process.connected) process.exit(exitFailed);

// The gate of the gated tasks: one for the process, which "release" opens.
let release: () => void = () => undefined;
const gate = new Promise<void>(open => release = open);

// Waits for the gate, or rejects with the reason of the signal when the connection is lost.
function gated(signal: AbortSignal): Promise<void>
{
  return new Promise((done, stop) =>
  {
    if (signal.aborted) return stop(signal.reason);
    const abort = (): void => stop(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void gate.then(() =>
    {
      signal.removeEventListener('abort', abort);
      done();
    });
  });
}

// Sends a message only while the connection of the work is not lost, so that no side effect
// starts after a loss.
async function report(signal: AbortSignal, value: Parameters<typeof send>[0]): Promise<void>
{
  signal.throwIfAborted();
  await send(value);
}

interface Work
{
  eventId: string;
  attempt: number;
  index: number;
  poison?: 'taken' | 'task';
  gate?: true;
}

// Confirms the work. A confirmation that the database refuses with SQLSTATE 55000 (the item
// is not assigned to this consumer any more) is reported, and the work stops: no task starts
// (SOP 0010, step 9). Each other error goes to the helper.
async function confirm({ client, consumerId, signal }: ConsumerContext, group: string, work: Work): Promise<boolean>
{
  try
  {
    await consumersConfirmWithRetry(client, group, work.eventId);
  }
  catch (error)
  {
    const code = (error as { code?: unknown }).code;
    if (code !== '55000') throw error;
    await report(signal, { type: 'refused', consumerId, eventId: work.eventId, group, attempt: work.attempt, code });
    return false;
  }
  await report(signal, { type: 'confirmed', consumerId, eventId: work.eventId, group, attempt: work.attempt });
  return true;
}

// The task (the side effect) and the finalization. A gated task of attempt 1 waits for the
// gate; on a lost connection it rejects, and does not finalize.
async function task({ client, consumerId, signal }: ConsumerContext, group: string, work: Work): Promise<void>
{
  await report(signal, { type: 'task', consumerId, eventId: work.eventId, group, attempt: work.attempt, index: work.index });
  if (work.poison === 'task') process.kill(process.pid, 'SIGKILL');
  if (work.gate && work.attempt === 1) await gated(signal);
  else await delay(between(next, settings.taskMilliseconds));
  await finalizeEvent(client, { consumerGroupName: group, eventId: work.eventId, consumerId });
  await report(signal, { type: 'finalized', consumerId, eventId: work.eventId, group });
}

async function take(notification: EventNotification, context: ConsumerContext): Promise<{ work: Work; groups: string[] }>
{
  const complete = await completeNotification(context.client, reader, notification);
  const body = complete.eventBody as { index: number; poison?: 'taken' | 'task'; gate?: true };
  return { work: { eventId: complete.eventId, attempt: complete.attempt, ...body }, groups: complete.groups };
}

async function handle(notification: EventNotification, context: ConsumerContext): Promise<void>
{
  const { work, groups } = await take(notification, context);
  for (const group of groups)
  {
    await report(context.signal, { type: 'taken', consumerId: context.consumerId, eventId: work.eventId, group, attempt: work.attempt, index: work.index });
    if (work.poison === 'taken') process.kill(process.pid, 'SIGKILL');
    if (settings.hold === 'unconfirmed') return;
    if (settings.profile === 'late') await delay(between(next, settings.confirmMilliseconds));
    // Start the work only after the confirmation commits (SOP 0010, step 8).
    if (!await confirm(context, group, work)) continue;
    if (settings.hold === 'confirmed') return;
    await task(context, group, work);
  }
}

// A serial consumer takes the next item only after it finalized the last one. A consumer that
// confirms ahead puts only the tasks in that queue. A failed handler does not stop the later
// ones: the queue continues after a rejection.
let queue = Promise.resolve();
const enqueue = (run: () => Promise<void>): Promise<void> =>
{
  const queued = queue.then(run);
  queue = queued.catch(() => undefined);
  return queued;
};

async function handleAhead(notification: EventNotification, context: ConsumerContext): Promise<void>
{
  const { work, groups } = await take(notification, context);
  const tasks: Promise<void>[] = [];
  for (const group of groups)
  {
    await report(context.signal, { type: 'taken', consumerId: context.consumerId, eventId: work.eventId, group, attempt: work.attempt, index: work.index });
    if (await confirm(context, group, work)) tasks.push(enqueue(() => task(context, group, work)));
  }
  await Promise.all(tasks);
}

let started: Promise<Consumer> | undefined;

// The test stops the consumer: stop() of the helper unregisters it, waits for its handlers and
// closes the connection. Then the stand-in ends with code 0.
async function stop(): Promise<void>
{
  try
  {
    await (await started)?.stop();
    await reader.end();
    await send({ type: 'stopped' });
    process.exit(0);
  }
  catch (error)
  {
    fail(error);
  }
}

process.on('message', (value: TestMessage) =>
{
  switch (value.type)
  {
    case 'stop':
      void stop();
      return;
    // A second call of stop(): it gives a time limit to the stop that runs.
    case 'limit stop':
      void started?.then(consumer => consumer.stop({ timeoutMilliseconds: value.timeoutMilliseconds })).catch(fail);
      return;
    case 'release':
      release();
      return;
    case 'ping':
      void send({ type: 'pong', id: value.id });
      return;
    case 'expect restart':
      restartExpected = true;
      return;
    default:
      return;
  }
});

try
{
  started = startConsumer({
    // Client keepalives with the values of the server (SOP 0010, step 1).
    createClient: () =>
      new pg.Client({ ...consumerClientDefaults, connectionString: settings.uri }),
    groups: [settings.group],
    handler: (notification, context) =>
    {
      void send({ type: 'notified', consumerId: context.consumerId, eventId: notification.eventId });
      if (settings.profile === 'ahead') return handleAhead(notification, context);
      if (settings.profile !== 'serial') return handle(notification, context);
      return enqueue(() => handle(notification, context));
    },
    onError: fail,
    onOnline: ({ consumerId }) =>
    {
      restartExpected = false;
      void send({ type: 'registered', consumerId });
    },
    // Another connection unregistered this consumer (SOP 0010, step 9). The stand-in stops at
    // once, or stays and tells the test. Only the steps that unregister a consumer start one
    // that stays, so the test reports a stop as a failure.
    onUnregistered: (_notification, { consumerId }) =>
    {
      if (settings.whenUnregistered === 'stay') void send({ type: 'unregistered', consumerId });
      else process.exit(exitUnregistered);
    },
    reconnect: { random: jitter },
  });
  await started;
}
catch (error)
{
  fail(error);
}
