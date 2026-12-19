// A stand-in consumer: a service that follows SOP 0010 with the SDK (RFC 0057, question
// 8). For each item, it confirms, records the side effect with the test, "does the task" (a
// short random wait), and finalizes. The test kills it at random times. The SDK helper
// startConsumer keeps it online: after a lost connection, it connects again as a new consumer
// in the same process (RFC 0057, option G).
import pg from 'pg';
import type { ConsumerContext, EventNotification } from '../../dist/index.js';
import {
  completeNotification,
  consumerClientDefaults,
  ConsumerConnectionLostError,
  consumersConfirmWithRetry,
  finalizeEvent,
  startConsumer,
} from '../../dist/index.js';
import type { ConsumerSettings } from './protocol.ts';
import { between, delay, exitFailed, exitUnregistered, random, send } from './protocol.ts';

const settings = JSON.parse(process.env.CHAOS_SETTINGS ?? '{}') as ConsumerSettings;
const next = random(settings.seed);
// The waits before a new connection have their own generator, so they do not move the values
// of the tasks.
const jitter = random(settings.seed ^ 0x9e37_79b9);

// A lost connection is the work of the helper. Each other error is a failure of the stand-in,
// which fails the test.
function fail(error: unknown): void
{
  if (error instanceof ConsumerConnectionLostError) return;
  void send({
    type: 'failed',
    message: error instanceof Error ? error.stack ?? error.message : String(error),
  }).finally(() => process.exit(exitFailed));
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

// Sends a message only while the connection of the work is not lost, so that no side effect
// starts after a loss.
async function report(signal: AbortSignal, message: Parameters<typeof send>[0]): Promise<void>
{
  signal.throwIfAborted();
  await send(message);
}

async function handle(
  notification: EventNotification,
  { client, consumerId, signal }: ConsumerContext,
): Promise<void>
{
  const work = await completeNotification(client, reader, notification);
  const { index, poison } = work.eventBody as { index: number; poison?: 'taken' | 'task' };
  for (const group of work.groups)
  {
    await report(signal, {
      type: 'taken',
      consumerId,
      eventId: work.eventId,
      group,
      attempt: work.attempt,
      index,
    });
    if (poison === 'taken') process.kill(process.pid, 'SIGKILL');
    if (settings.hold === 'unconfirmed') return;
    if (settings.profile === 'late') await delay(between(next, settings.confirmMilliseconds));
    // Start the work only after the confirmation commits (SOP 0010, step 8).
    await consumersConfirmWithRetry(client, group, work.eventId);
    await report(signal, {
      type: 'confirmed',
      consumerId,
      eventId: work.eventId,
      group,
      attempt: work.attempt,
    });
    if (settings.hold === 'confirmed') return;
    await report(signal, {
      type: 'task',
      consumerId,
      eventId: work.eventId,
      group,
      attempt: work.attempt,
      index,
    });
    if (poison === 'task') process.kill(process.pid, 'SIGKILL');
    await delay(between(next, settings.taskMilliseconds));
    await finalizeEvent(client, { consumerGroupName: group, eventId: work.eventId, consumerId });
    await report(signal, { type: 'finalized', consumerId, eventId: work.eventId, group });
  }
}

// A serial consumer takes the next item only after it finalized the last one. A failed handler
// does not stop the later ones: the queue continues after a rejection.
let queue = Promise.resolve();

try
{
  await startConsumer({
    // Client keepalives with the values of the server (SOP 0010, step 1).
    createClient: () =>
      new pg.Client({ ...consumerClientDefaults, connectionString: settings.uri }),
    groups: [settings.group],
    handler: (notification, context) =>
    {
      if (settings.profile !== 'serial') return handle(notification, context);
      const run = queue.then(() => handle(notification, context));
      queue = run.catch(() => undefined);
      return run;
    },
    onError: fail,
    onOnline: ({ consumerId }) => void send({ type: 'registered', consumerId }),
    // Another connection unregistered this consumer (SOP 0010, step 9). The stand-in stops at
    // once. No step of the test unregisters a consumer, so the test reports it as a failure.
    onUnregistered: () => process.exit(exitUnregistered),
    reconnect: { random: jitter },
  });
}
catch (error)
{
  fail(error);
}
