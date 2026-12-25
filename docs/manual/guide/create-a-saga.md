# Create a saga

This guide tells you how to build a saga with the TypeScript SDK.

A saga is a business process that crosses services. Each service does one step. The event
of one step starts the next step.

- **No state:** no step keeps a state of the saga. Each step gets all the values that it
  needs in its event.
- **A fixed path:** the subscriptions set the full path before the first event. A step
  does not select the next step.
- **Process manager:** a process that keeps a state, and changes its path while it runs,
  is a process manager. This guide does not cover it.

The example in this guide is an order:

1. The order service publishes the event `placed` of the aggregate `order`.
2. The consumer group `payment` charges the order, and publishes `charged` of `payment`.
3. The consumer group `stock` reserves the items, and publishes `reserved` of `stock`.
4. The consumer group `shipping` ships the order. It is the last step, so it publishes no
   event.

## Before you start

- **SDK:** the package `@eventlog/sdk`, with node-postgres (`pg`) 8.23.1 or a later
  8.x version. The application gives the SDK a client or a pool of node-postgres.
- **Login of a step service:** a login with these permission roles:
  - `publisher_log`: to register contracts and subscriptions, to consume, and to publish.
  - `reader_log`: to read an event whose notification has no body (see chapter 5,
    "Consume events").
- **Login of an operator:** `reader_consumer_queue`, to read the lists of the consumer
  group queues (see "Watch the saga").

## A saga in one direction

### Register the contracts

Each event of the saga needs a contract (see chapter 3, "Write events"). Register the
contracts one time, for example when you deploy the service.

```ts
import pg from 'pg';
import { registerContracts } from '@eventlog/sdk';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

await registerContracts(pool, [
  { aggregate: 'order', event: 'placed', schema: { type: 'object' }, idempotent: true },
  { aggregate: 'payment', event: 'charged', schema: { type: 'object' }, idempotent: true },
  { aggregate: 'stock', event: 'reserved', schema: { type: 'object' }, idempotent: true },
]);
```

- **One call:** `registerContracts` registers each contract in one batch. The contracts
  commit together, or none of them commits.
- **Idempotent contracts:** an order can have each event of the saga only one time (see
  chapter 3, "Idempotent contracts"). A second publication stores and publishes nothing, and
  returns the ID of the event that exists. Thus a step that runs again does not start the next
  step again.
- **First registration:** set `idempotent` in the first registration of a contract. A later
  version cannot change it.
- **One saga for each order:** a second saga for the same order needs a different root.
- **Version:** the system gives the first version of each contract, `1.0`.
- **Second registration:** a second registration of the same contract registers a new
  version. Then it must give `change: 'minor'` or `change: 'major'`. Without a `change`,
  it fails.
- **Schema:** the example accepts each object. Give each contract a schema that describes
  its body.

### Register the subscriptions

> [!WARNING]
> A subscription gets only the events that are published after its registration commits.
> Register the subscriptions before the order service publishes.

The subscriptions set the path of the saga. Each step subscribes to the event of the step
before it.

```ts
import { registerSubscriptions } from '@eventlog/sdk';

await registerSubscriptions(pool, [
  { consumerGroupName: 'payment', aggregate: 'order', event: 'placed', version: '1.*' },
  { consumerGroupName: 'stock', aggregate: 'payment', event: 'charged', version: '1.*' },
  { consumerGroupName: 'shipping', aggregate: 'stock', event: 'reserved', version: '1.*' },
]);
```

- **Version pattern:** `1.*` selects each 1.x version. Each 1.x event is also valid in
  1.0.
- **Registered subscription:** the registration of a subscription that exists fails.

### Start the saga

The order service publishes the first event. The body holds each value that a later step
needs: the amount for the payment, the items for the stock and the address for the
shipping.

```ts
import { logInsertAndQueueWithRetry } from '@eventlog/sdk';

await logInsertAndQueueWithRetry(pool, {
  aggregate: 'order', root: '123', event: 'placed', version: '1.0',
  eventBody: { amount: 4200, items: [{ sku: 'A-1', quantity: 2 }], address: 'Main Street 1' },
});
```

- **Root:** each event of the saga has the order ID as its root, because each payment and
  each reservation belongs to one order.
- **Body:** each step gives the body to its event, so the next step has the same values.

### Write a step

Each step does the same five things for each queued event:

1. It gets the notification, and reads the values that the notification left out.
2. It confirms the queued event.
3. It does the work of the step.
4. It publishes the event of the step.
5. It finalizes the queued event.

Each of the steps 2, 4 and 5 commits alone. The service can stop between two of them (see
"When a step stops").

This helper does the five things for one consumer group. The function `step` does 3 and 4.
Put the helper in a file of your service, for example `saga-step.ts`:

```ts
import pg from 'pg';
import
{
  completeNotification, connectionsIdentify, consumersConfirmWithRetry, consumersRegisterWithRetry,
  finalizeEvent, listen, UnassignedWorkError,
} from '@eventlog/sdk';
import type { CompleteNotification, LogEvent } from '@eventlog/sdk';

// The queued event of a step.
export type Work = LogEvent & { eventId: string };

export type Step = (work: Work) => Promise<void>;

export async function startStep(consumerGroupName: string, reader: pg.Pool, step: Step): Promise<void>
{
  const consumer = new pg.Client({ connectionString: process.env.DATABASE_URL, keepAlive: true, keepAliveInitialDelayMillis: 30000 });

  // After a failure or a lost connection, the service stops, so that no step continues. The
  // container platform starts it again, as a new consumer.
  const stop = (error: unknown): void =>
  {
    console.error(error);
    process.exit(1);
  };
  consumer.on('error', stop);
  consumer.on('end', () => stop(new Error('the connection of the consumer ended')));

  await consumer.connect();
  const { connectionId: consumerId, channel } = await connectionsIdentify(consumer);

  // Runs a task after the earlier tasks.
  let queue = Promise.resolve();
  const inQueue = (task: () => Promise<void>): Promise<void> =>
  {
    const run = queue.then(task);
    queue = run.catch(stop);
    return run;
  };
  // Another connection unregistered the consumer. The service waits until the tasks in the
  // queue end, so that the confirmed work finishes. Then it stops, and starts again as a new
  // consumer.
  const onUnregistered = async (): Promise<void> =>
  {
    await inQueue(async () => undefined);
    process.exit(0);
  };

  await listen(consumer, channel, notification =>
  {
    void inQueue(async () =>
    {
      let work: CompleteNotification;
      try
      {
        work = await completeNotification(consumer, reader, notification);
        await consumersConfirmWithRetry(consumer, consumerGroupName, work.eventId);
      }
      catch (error)
      {
        // The system gave the work back to the group, for example after an administrator
        // unregistered the consumer. Nothing changed, so the helper skips it.
        if (error instanceof UnassignedWorkError || (error as { code?: string }).code === '55000')
        {
          console.warn(`skipped event ${notification.eventId}: ${(error as Error).message}`);
          return;
        }
        throw error;
      }
      await step(work);
      await finalizeEvent(consumer, { consumerGroupName, eventId: work.eventId, consumerId });
    });
  }, stop, onUnregistered);
  await consumersRegisterWithRetry(consumer, consumerGroupName);
}
```

Rules for the helper:

- **One connection:** the consumer is its connection. Register, confirm and finalize on this
  connection.
- **No transaction:** do not open a transaction on the connection of the consumer. A step
  publishes on the pool, so the publication commits alone.
- **Listen first:** the helper listens before it registers, because the registration can
  assign a queued event at once.
- **One task at a time:** a new notification can arrive while a step runs. The queue runs
  the notifications one after another. Thus the consumer has at most one ongoing queued event
  when the service stops.
- **Confirm first:** the work starts only after the confirmation commits. Before the
  confirmation, the system can give the queued event to another consumer.
- **Publish, then finalize:** in the opposite order, a stop between the two loses the event of
  the step. No list then shows the order, because its queued event is finalized.
- **A failure:** the service stops, and its connection closes. "When a step stops" tells what
  happens to the queued event.
- **Unregistered by another connection:** an administrator can unregister the consumer.
  The consumer then gets an unregistration notification, and `listen` calls
  `onUnregistered`. The helper waits until the tasks in the queue end, so the confirmed
  work finishes and does not become a dead letter. Then the service stops, and starts again
  as a new consumer. A task that is not confirmed yet fails in `completeNotification` with an
  `UnassignedWorkError`, or in its confirmation with SQLSTATE 55000. The helper skips it.
  The system already gave that queued event back to the group.
- **The reader:** the reader must see the committed state of the primary.

The step of the consumer group `payment`:

```ts
import pg from 'pg';
import { logInsertAndQueueWithRetry } from '@eventlog/sdk';
import { startStep } from './saga-step.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

await startStep('payment', pool, async work =>
{
  const order = work.eventBody as { amount: number };
  await paymentProvider.charge({ orderId: work.root, amount: order.amount, idempotencyKey: `shop-production:${work.eventId}` });
  await logInsertAndQueueWithRetry(pool, { aggregate: 'payment', root: work.root, event: 'charged', version: '1.0', eventBody: work.eventBody });
});
```

`paymentProvider` is the API of the payment provider of your service.

- **External calls first:** call the external service before the publication. The
  publication commits at once, and starts the next step.
- **Idempotency key:** give the event ID of the queued event to the external service. A
  step can run again for the same queued event. The key prevents a second charge. For a
  service that takes no key, see the guide "Prevent a second side effect".
- **Name of the log in the key:** an event ID is a number that is unique in one log only.
  Put a name of the log before it, here `shop-production`. Without the name, an event of
  another database, or of a new database, can have the same key, and the external service then
  skips its side effect. Use a new name when you build the database again.
- **Same answer:** for the same key, the external service must give the answer of the first
  call again. Otherwise a second run can publish a second, different outcome of the step.

The steps of `stock` and `shipping` use the same helper. The step of `shipping` publishes
no event. It only does its work, and the helper finalizes the queued event.

### When a step stops

A service can stop at each point of a step, for example when its process ends. The
subscriptions of this guide have the default recovery mode, `ACK_RECOVERY`. The system finds
the closed connection within a few seconds (see chapter 5, "Closed connections").

| The service stops                              | What is done                        | The queued event                                 | The saga                        | A second run of the step                                                          |
| ---------------------------------------------- | ----------------------------------- | ------------------------------------------------ | ------------------------------- | --------------------------------------------------------------------------------- |
| Before the confirmation                        | Nothing                             | Goes back to the consumer group, up to the limit | Continues with another consumer | Is the first run of the work.                                                     |
| After the confirmation, before the work        | Nothing                             | Becomes a dead letter                            | Waits at this step              | Does the work, and publishes the event.                                           |
| After the work, before the publication         | The work                            | Becomes a dead letter                            | Waits at this step              | Gets the first answer again with the same key, and publishes the event.           |
| After the publication, before the finalization | The work, and the event of the step | Becomes a dead letter                            | Continues with the next step    | Gets the first answer again. The publication is skipped, so no step starts again. |
| After the finalization                         | All                                 | Is finalized                                     | Continues with the next step    | Does not occur.                                                                   |

- **A dead letter does not show if the event of the step exists.** The step can have
  published it before the service stopped. A second run is correct in both conditions.
- **An unknown result:** a connection can close during a call. Then the service does not know
  if the call committed. The row before or the row after the call applies.
- **`DLQ_RECOVERY`:** with this recovery mode, the consumer group gets the confirmed queued
  event again, up to the recovery limit. The second run then needs no person. Each step of
  this guide is safe to run again, so you can select this mode (see the guide "Prevent a
  second side effect", "Select the recovery mode").

### Run more instances of a step

Start more instances of a step service to share its work. Each instance is a consumer in
the consumer group.

- The system gives each queued event to one consumer of the consumer group.
- A consumer gets its next queued event only after it confirms the current one.
- The consumers process their queued events at the same time. Thus two orders can finish a
  step in a different order than they started it.

### Watch the saga

An operator reads the state of each step with the lists of the consumer group queues. The
lists need `reader_consumer_queue`.

```ts
import { consumerQueueReadDeadLetters, consumerQueueReadOngoing, consumerQueueReadUnassigned } from '@eventlog/sdk';

const waiting = await consumerQueueReadUnassigned(pool, { groupFilter: 'stock' });
const inProcess = await consumerQueueReadOngoing(pool, { groupFilter: 'stock' });
const stopped = await consumerQueueReadDeadLetters(pool, { groupFilter: 'stock' });
```

- **Unassigned:** the orders that wait for the step.
- **Ongoing:** the orders that the step processes now.
- **Dead letters:** the orders on which the step stopped before the finalization. The next step
  can have the order already.

## Add compensation

A compensation is a step that undoes the effect of an earlier step. It is a new event, not
a rollback. The log keeps the event of the step and the event of the compensation.

- **A failure is an outcome:** a step that cannot do its work publishes a failure event in
  place of its usual event. It finalizes the queued event, and does not raise an error.
- **The path stays fixed:** each earlier step that changed something subscribes to the
  failure event. The subscriptions set the path of the compensation too.
- **Order:** the compensations run in the opposite order of the steps.

The example gets three failure paths:

- The step `payment` cannot charge the order. It publishes `refused` of `payment`.
- The step `stock` cannot reserve the items. It publishes `rejected` of `stock`. The step
  `payment` then refunds the charge, and publishes `refunded` of `payment`.
- The consumer group `order` of the order service gets `refused` and `refunded`, and
  cancels the order.

### Register the new contracts and subscriptions

```ts
await registerContracts(pool, [
  { aggregate: 'payment', event: 'refused', schema: { type: 'object' }, idempotent: true },
  { aggregate: 'payment', event: 'refunded', schema: { type: 'object' }, idempotent: true },
  { aggregate: 'stock', event: 'rejected', schema: { type: 'object' }, idempotent: true },
]);

await registerSubscriptions(pool, [
  { consumerGroupName: 'payment', aggregate: 'stock', event: 'rejected', version: '1.*' },
  { consumerGroupName: 'order', aggregate: 'payment', event: 'refused|refunded', version: '1.*' },
]);
```

- **Two subscriptions:** the consumer group `payment` now gets `placed` of `order` and
  `rejected` of `stock`. The step reads the aggregate and the event of the queued event to
  select its work.
- **Pattern:** `refused|refunded` selects the two events.

### Publish a failure event

The step of the consumer group `stock`:

```ts
await startStep('stock', pool, async work =>
{
  const order = work.eventBody as { items: { sku: string; quantity: number }[] };
  const reserved = await warehouse.reserve({ orderId: work.root, items: order.items, idempotencyKey: `shop-production:${work.eventId}` });
  await logInsertAndQueueWithRetry(pool, { aggregate: 'stock', root: work.root, event: reserved ? 'reserved' : 'rejected', version: '1.0', eventBody: work.eventBody });
});
```

`warehouse` is the API of the warehouse of your service.

### Compensate a step

The step of the consumer group `payment`, with the charge and the refund. Put it in a file of
its own, for example `charge-or-refund.ts`, because the dead letters use it too:

```ts
import pg from 'pg';
import { logInsertAndQueueWithRetry } from '@eventlog/sdk';
import type { Step } from './saga-step.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export const chargeOrRefund: Step = async work =>
{
  if (work.aggregate === 'stock' && work.event === 'rejected')
  {
    await paymentProvider.refund({ orderId: work.root, idempotencyKey: `shop-production:${work.eventId}` });
    await logInsertAndQueueWithRetry(pool, { aggregate: 'payment', root: work.root, event: 'refunded', version: '1.0', eventBody: work.eventBody });
    return;
  }
  const order = work.eventBody as { amount: number };
  const charged = await paymentProvider.charge({ orderId: work.root, amount: order.amount, idempotencyKey: `shop-production:${work.eventId}` });
  await logInsertAndQueueWithRetry(pool, { aggregate: 'payment', root: work.root, event: charged ? 'charged' : 'refused', version: '1.0', eventBody: work.eventBody });
};
```

The service of the consumer group `payment` starts it:

```ts
import { chargeOrRefund } from './charge-or-refund.js';

await startStep('payment', pool, chargeOrRefund);
```

Rules for a compensation:

- **It must not fail for a business reason.** No step undoes a compensation. If an
  external service can refuse the compensation, a person must solve the case.
- **Idempotency key:** the key of the refund is the event ID of the failure event, not of
  the first event.

### Dead letters

A dead letter is a queued event that a consumer did not finalize before its connection
closed, and that the recovery mode of the subscription does not give back to the consumer
group (see chapter 5, "Recovery modes"). Usually the consumer confirmed it. The step can have
published its event or not (see "When a step stops").

- **Find:** the dead-letter list returns the dead letters of the step. It needs
  `reader_consumer_queue`.
- **Read:** `eventRead` returns the event of the dead letter. It needs `reader_log`.
- **Run the step again:** use the same step, so that it uses the same idempotency key and
  publishes the same event. If the event of the step exists, the publication is skipped.
- **Handle:** mark the dead letter as handled after the step ends. Any connection can do
  this. The event references the connection, so the log shows who handled it.

> [!WARNING]
> Do not publish a failure event by hand in place of a second run. The external service can
> have done its part, and the event of the step can exist. The order then gets two different
> outcomes.

This code runs the step `payment` again for each dead letter. The login needs
`reader_consumer_queue`, in addition to the roles of a step service:

```ts
import pg from 'pg';
import { consumerQueueReadDeadLetters, consumersHandleDeadLetterWithRetry, eventRead } from '@eventlog/sdk';
import { chargeOrRefund } from './charge-or-refund.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

for (const deadLetter of await consumerQueueReadDeadLetters(pool, { groupFilter: 'payment' }))
{
  const work = await eventRead(pool, deadLetter.eventId);
  if (!work) continue;
  await chargeOrRefund(work);
  await consumersHandleDeadLetterWithRetry(pool, 'payment', deadLetter.eventId);
}
```

- **Stop:** a stop between the step and the handling is safe. The dead letter stays in the
  list, and the next run of this code does the step again.
- **Limit:** one call reads at most 100 dead letters. Run the code again until it finds none.
- **Old keys:** some external services keep an idempotency key only for a limited time. Run
  the step again within that time. After it, find out first what the external service did.
- **Time:** the connection watcher, a system job, finds a closed connection within a few
  seconds. Until then, the ongoing list shows the confirmed queued event of a stopped service.
