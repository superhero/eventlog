// A stand-in producer (RFC 0057, question 8). It publishes each item of its input as an
// idempotent event, with the item key as the root. After a crash, a new producer reads the
// input again from the start, and publishes each item again: the database skips the items
// that it has, and returns the ID of the event that exists.
import pg from 'pg';
import { logInsertAndQueueDueWithRetry, logInsertAndQueueWithRetry } from '../../dist/index.js';
import type { JsonValue } from '../../dist/index.js';
import { delay, exitFailed, send } from './protocol.ts';
import type { ProducerSettings } from './protocol.ts';

const settings = JSON.parse(process.env.CHAOS_SETTINGS ?? '{}') as ProducerSettings;
const publisher = new pg.Client({ connectionString: settings.uri });
// When the test ends, the IPC channel closes, and the producer stops. When the channel closed
// before the listener was added, no event comes, so the producer checks the channel once.
process.on('disconnect', () => process.exit(exitFailed));
if (!process.connected) process.exit(exitFailed);

try
{
  await publisher.connect();
  for (const [index, item] of settings.items.entries())
  {
    const eventBody: JsonValue = { index, ...item.poison ? { poison: item.poison } : {}, ...item.gate ? { gate: true } : {} };
    const event = { aggregate: settings.aggregate, root: item.root, event: settings.event, version: '1.0', eventBody };
    const eventId = item.deadline
      ? await logInsertAndQueueDueWithRetry(publisher, { ...event, dueAt: new Date(), deadlineAt: new Date(Date.now() + 3_600_000) })
      : await logInsertAndQueueWithRetry(publisher, event);
    await send({ type: 'published', index, root: item.root, eventId });
    await delay(settings.intervalMilliseconds);
  }
  await send({ type: 'done' });
  await publisher.end();
  // The listener of "disconnect" keeps the IPC channel open, so the producer exits itself.
  process.exit(0);
}
catch (error)
{
  console.error(error);
  process.exit(exitFailed);
}
