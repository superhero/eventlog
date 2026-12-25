# Prevent a second side effect

This guide tells you how to make sure that a side effect does not occur two times when a
consumer stops. It uses the TypeScript SDK.

- **Side effect:** a change outside the log, for example a charge at a payment provider.
- **Attempt record:** an event that the consumer stores before it starts the side effect.
- **Result record:** an event that the consumer publishes after the side effect.
- **Unknown outcome:** an attempt record with no result record. The side effect can have
  occurred, or not.

The example in this guide is the consumer group `payment`. It charges the order of each `placed`
event of `order`, as in the guide "Create a saga". Its payment provider takes no idempotency key.

## When you need the records

A queued event can go to a second consumer when the connection of the first consumer closes
(see chapter 5, "Recovery modes"). Then the side effect can run two times.

- **Not necessary:** when the side effect is safe to do again. For example, an external
  service that takes the event ID as an idempotency key (see the guide "Create a saga").
- **Necessary:** when a second side effect is not safe, and the external service takes no
  key.
- **Cost:** two more events and one read for each queued event.

## Before you start

- **SDK:** the package `@eventlog/sdk`, with node-postgres (`pg`) 8.23.1 or a later 8.x
  version.
- **Login of the consumer:** a login with these permission roles:
  - `publisher_log`: to register, to consume, and to publish the result records.
  - `writer_log`: to append the attempt records.
  - `reader_log`: to read an event (`eventRead`).
  - `reader_aggregate`: to read the records of a root (`aggregateReadEvents`).
- **Login of the dead-letter handler:** the same roles, and `reader_consumer_queue` to read
  the dead letters.

## Select the recovery mode

| The side effect                                                   | Recovery mode            | Records |
| ----------------------------------------------------------------- | ------------------------ | ------- |
| Is safe to do again                                               | `DLQ_RECOVERY`           | No      |
| Is not safe, and the next consumer reconciles at once             | `DLQ_RECOVERY`           | Yes     |
| Is not safe, and a handler or a person reconciles                 | `ACK_RECOVERY` (default) | Yes     |
| Needs a person to examine each queued event of a stopped consumer | `NO_RECOVERY`            | Yes     |

- **`ACK_RECOVERY`:** an ongoing queued event becomes a dead letter. An unconfirmed queued
  event goes back to the consumer group, because its side effect did not start.
- **Dead letters:** each mode can make dead letters, for example after the recovery limit, or
  with `DLQ_RECOVERY` for an ongoing queued event that has an assignment deadline. Thus
  always run the dead-letter handler.
- **More:** see chapter 5, "Recovery modes", for the limit, several subscriptions and a change
  of the mode.

## Record the attempt and the result

### Register the contracts

Register the contracts and the subscription one time, for example when you deploy the
service.

```ts
import pg from 'pg';
import { registerContracts, registerSubscription } from '@eventlog/sdk';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

await registerContracts(pool, [
  { aggregate: 'charge', event: 'attempted', schema: { type: 'object' }, idempotent: true },
  { aggregate: 'charge', event: 'done', schema: { type: 'object' }, idempotent: true },
  { aggregate: 'charge', event: 'refused', schema: { type: 'object' }, idempotent: true },
  { aggregate: 'charge', event: 'unknown', schema: { type: 'object' }, idempotent: true },
]);

await registerSubscription(pool, {
  consumerGroupName: 'payment', aggregate: 'order', event: 'placed', version: '1.*',
  recoveryMode: 'DLQ_RECOVERY', recoveryLimit: 3,
});
```

- **Idempotent contracts:** a root stores each event of an idempotent contract one time. A
  second append is skipped, is not published, and returns the ID of the event that exists.
- **Isolation:** an append of an idempotent event needs READ COMMITTED, the default.

### The order of the steps

1. Confirm the queued event.
2. Append the attempt record.
3. Do the side effect.
4. Publish the result record.
5. Finalize the queued event.

The function `charge` does steps 2 to 4. The consumer and the dead-letter handler use it.

```ts
import { randomUUID } from 'node:crypto';
import { aggregateReadEvents, eventRead, logInsertAndQueueWithRetry, logInsertWithRetry } from '@eventlog/sdk';
import type { JsonValue, Queryable } from '@eventlog/sdk';

export interface Work
{
  eventId: string;
  root: string;
  eventBody: JsonValue;
}

export async function charge(db: Queryable, work: Work): Promise<void>
{
  // The root is the event ID, so each attempt of one queued event has the same root.
  const record = { aggregate: 'charge', root: work.eventId, version: '1.0' };
  const publish = (event: string): Promise<string> =>
    logInsertAndQueueWithRetry(db, { ...record, event, eventBody: { order_id: work.root } });

  // The attempt record. The contract is idempotent, so only the first attempt stores it.
  const claim = randomUUID();
  const attemptId = await logInsertWithRetry(db, { ...record, event: 'attempted', eventBody: { order_id: work.root, claim } });
  const attempt = await eventRead(db, attemptId);
  if (!attempt) throw new Error(`attempt record ${attemptId} does not exist`);

  if ((attempt.eventBody as { claim: string }).claim === claim)
  {
    // This attempt stored the record, so no other attempt started the side effect.
    const order = work.eventBody as { amount: number };
    const charged = await paymentProvider.charge({ orderId: work.root, amount: order.amount });
    await publish(charged ? 'done' : 'refused');
    return;
  }
  // An earlier attempt stored the record. With a result record, the side effect is done.
  const records = await aggregateReadEvents(db, { aggregate: 'charge', root: work.eventId });
  if (records.some(event => event.event !== 'attempted')) return;
  // Unknown outcome. The side effect does not start again.
  const exists = await paymentProvider.find({ orderId: work.root });
  await publish(exists ? 'done' : 'unknown');
}
```

`paymentProvider` is the API of the payment provider of your service.

- **Key:** the root of the records is the event ID of the queued event. It is the same for
  each attempt. The aggregate `charge` belongs to one consumer group.
- **Second publication:** a second `placed` event of the same order has a different event ID,
  so it gets its own charge. To prevent it, make the contract of `placed` idempotent (see
  chapter 3, "Idempotent contracts").
- **Next step:** a consumer group that continues the process subscribes to `done` of `charge`,
  and reads the order ID from `order_id`.
- **Claim:** each attempt appends the attempt record, and compares the random `claim` with the
  stored one. The check of an idempotent append holds the lock of the aggregate, so only one
  attempt stores the record. A read and then an append would leave a gap: two attempts can
  both find no record.
- **Attempt number:** the function does not read it. A process whose connection closed can
  still run for a short time, so an attempt 1 can also find a record.
- **Errors:** a failed call of the payment provider is not a result. Let the error stop the
  service. The records make each stop safe.

> [!WARNING]
> A consumer whose connection closed must stop its side effects. A different consumer can get
> its queued events.

```ts
import pg from 'pg';
import { completeNotification, connectionsIdentify, consumersConfirmWithRetry, consumersRegisterWithRetry, finalizeEvent, listen } from '@eventlog/sdk';
import { charge } from './charge.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const consumer = new pg.Client({ connectionString: process.env.DATABASE_URL, keepAlive: true, keepAliveInitialDelayMillis: 30000 });

// After a failure or a lost connection, the service stops, so that no side effect continues.
// The container platform starts it again, as a new consumer.
const stop = (error?: unknown): void =>
{
  if (error) console.error(error);
  process.exit(1);
};
consumer.on('error', stop);
consumer.on('end', () => stop());

await consumer.connect();
const { connectionId: consumerId, channel } = await connectionsIdentify(consumer);

await listen(consumer, channel, async notification =>
{
  const work = await completeNotification(consumer, pool, notification);
  // The side effect starts only after the confirmation commits.
  await consumersConfirmWithRetry(consumer, 'payment', work.eventId);
  await charge(pool, work);
  await finalizeEvent(consumer, { consumerGroupName: 'payment', eventId: work.eventId, consumerId });
}, stop);
await consumersRegisterWithRetry(consumer, 'payment');
```

- **Pool:** the records go on the pool, so each record commits alone. Do not open a
  transaction on the consumer's connection.
- **Stay online:** with `startConsumer` of the SDK, the service does not stop after a lost
  connection. It connects again as a new consumer, and the handler gets a stop signal for the
  side effect (see the SDK README, "Connect again after a loss"). The records stay necessary,
  because a process whose connection closed can still run for a short time.

## Reconcile an unknown outcome

> [!WARNING]
> An attempt record with no result record does not prove that the side effect occurred. It
> also does not prove that the side effect did not occur. Do not start the side effect again.

| The consumer stops                          | Records of the root                            | The next attempt, or the dead-letter handler                  |
| ------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------- |
| Before step 2                               | None                                           | Stores the attempt record, and starts the side effect.        |
| After step 2, before step 4                 | `attempted`                                    | Asks the payment provider, and publishes `done` or `unknown`. |
| After step 4, before step 5                 | `attempted` and a result                       | Only finalizes the queued event, or handles the dead letter.  |
| Its connection closed, but the process runs | `attempted` of the attempt that appended first | Only the attempt that stored the record does the side effect. |

### An attempt above 1

With `DLQ_RECOVERY`, the next consumer gets the queued event again. It runs the same `charge`,
so it needs no more code.

### A dead letter

The dead-letter handler runs `charge` for each dead letter of the group, then marks it as
handled.

```ts
import pg from 'pg';
import { consumerQueueReadDeadLetters, consumersHandleDeadLetterWithRetry, eventRead } from '@eventlog/sdk';
import { charge } from './charge.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

for (const deadLetter of await consumerQueueReadDeadLetters(pool, { groupFilter: 'payment' }))
{
  const work = await eventRead(pool, deadLetter.eventId);
  if (!work) continue;
  await charge(pool, work);
  await consumersHandleDeadLetterWithRetry(pool, 'payment', deadLetter.eventId);
}
```

- **Limit:** one call reads at most 100 dead letters. Run the handler again until it finds
  none.
- **Stop:** a stop between `charge` and the handling is safe. The next run finds the result
  record.
- **Deadline:** before a late side effect, examine `consumerDeadlineQueuedEvent` of the dead
  letter.

### After an unknown outcome

A consumer group can subscribe to `unknown` of `charge`. A person finds the outcome with the
payment provider, and publishes `done` or `refused` for the same root. An old process that
still runs can also publish a result after `unknown`, so read all the records of the root.
