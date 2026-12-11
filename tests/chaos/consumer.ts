// A stand-in consumer: a service that follows SOP 0010 with the SDK (RFC 0057, question
// 8). For each item, it confirms, records the side effect with the test, "does the task" (a
// short random wait), and finalizes. The test kills it at random times.
import pg from 'pg';
import { completeNotification, connectionsIdentify, consumersConfirmWithRetry, consumersRegisterWithRetry, finalizeEvent, listen } from '../../dist/index.js';
import type { EventNotification } from '../../dist/index.js';
import { between, delay, exitFailed, exitLost, exitUnregistered, random, send } from './protocol.ts';
import type { ConsumerSettings } from './protocol.ts';

const settings = JSON.parse(process.env.CHAOS_SETTINGS ?? '{}') as ConsumerSettings;
const next = random(settings.seed);
let lost = false;

// A lost connection stops the consumer at once, so no side effect starts after it (RFC 0057,
// option G). Each other error is a failure of the stand-in, which fails the test.
function stop(error: unknown): void
{
  const code = (error as { code?: string } | null)?.code;
  if (lost || code === '57P01' || /Connection terminated|ECONNRESET|EPIPE|not queryable/u.test(String(error))) process.exit(exitLost);
  void send({ type: 'failed', message: error instanceof Error ? error.stack ?? error.message : String(error) }).finally(() => process.exit(exitFailed));
}

// Client keepalives with the values of the server (SOP 0010, step 1).
const consumer = new pg.Client({ connectionString: settings.uri, keepAlive: true, keepAliveInitialDelayMillis: 30_000 });
const lose = (): void =>
{
  lost = true;
  process.exit(exitLost);
};
consumer.on('error', lose);
consumer.on('end', lose);
// The reader is used only when a notification leaves out the body. A pool opens no connection
// until then.
const reader = new pg.Pool({ connectionString: settings.readerUri, max: 1 });
reader.on('error', stop);
// The test is the supervisor. When it ends, the IPC channel closes, and the stand-in stops, so
// no process stays after a failed run. When the channel closed before the listener was added,
// no event comes, so the stand-in checks the channel once.
process.on('disconnect', () => process.exit(exitFailed));
if (!process.connected) process.exit(exitFailed);

async function handle(notification: EventNotification, consumerId: string): Promise<void>
{
  const work = await completeNotification(consumer, reader, notification);
  const { index, poison } = work.eventBody as { index: number; poison?: 'taken' | 'task' };
  for (const group of work.groups)
  {
    await send({ type: 'taken', eventId: work.eventId, group, attempt: work.attempt, index });
    if (poison === 'taken') process.kill(process.pid, 'SIGKILL');
    if (settings.hold === 'unconfirmed') return;
    if (settings.profile === 'late') await delay(between(next, settings.confirmMilliseconds));
    // Start the work only after the confirmation commits (SOP 0010, step 8).
    await consumersConfirmWithRetry(consumer, group, work.eventId);
    await send({ type: 'confirmed', eventId: work.eventId, group, attempt: work.attempt });
    if (settings.hold === 'confirmed') return;
    await send({ type: 'task', eventId: work.eventId, group, attempt: work.attempt, index });
    if (poison === 'task') process.kill(process.pid, 'SIGKILL');
    await delay(between(next, settings.taskMilliseconds));
    await finalizeEvent(consumer, { consumerGroupName: group, eventId: work.eventId, consumerId });
    await send({ type: 'finalized', eventId: work.eventId, group });
  }
}

try
{
  await consumer.connect();
  const consumerId = await connectionsIdentify(consumer);
  const backendPid = (await consumer.query<{ pid: number }>('SELECT pg_catalog.pg_backend_pid() AS pid')).rows[0]?.pid ?? 0;
  await send({ type: 'identified', consumerId, backendPid });
  // A serial consumer takes the next item only after it finalized the last one.
  let queue = Promise.resolve();
  // Listen before the registration, because a registration can assign work at once.
  await listen(consumer, consumerId, notification =>
  {
    if (settings.profile !== 'serial') return handle(notification, consumerId);
    // A failed handler does not stop the later ones: the queue continues after a rejection.
    // The process stops after a failure, so this only keeps the chain correct.
    const run = queue.then(() => handle(notification, consumerId));
    queue = run.catch(() => undefined);
    return run;
  }, stop, () =>
  {
    // Another connection unregistered this consumer (SOP 0010, step 9). The stand-in stops at
    // once. No step of the test unregisters a consumer, so the test reports it as a failure.
    process.exit(exitUnregistered);
  });
  await consumersRegisterWithRetry(consumer, settings.group);
  await send({ type: 'registered' });
}
catch (error)
{
  stop(error);
}
