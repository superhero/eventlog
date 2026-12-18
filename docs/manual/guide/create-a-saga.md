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
  { aggregate: 'order', event: 'placed', schema: { type: 'object' } },
  { aggregate: 'payment', event: 'charged', schema: { type: 'object' } },
  { aggregate: 'stock', event: 'reserved', schema: { type: 'object' } },
]);
```

- **One call:** `registerContracts` registers each contract in one batch. The contracts
  commit together, or none of them commits.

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
2. It confirms the queued event. The confirmation commits alone.
3. It starts a transaction, and does the work of the step.
4. It publishes the event of the step, and finalizes the queued event.
5. It commits. Thus the event of the step and the finalization commit together, or not at
   all.

This helper does the five things for one consumer group. Put it in a file of your service,
for example `saga-step.ts`:

```ts
import pg from 'pg';
import
{
  completeNotification, connectionsIdentify, consumersConfirmWithRetry, consumersRegisterWithRetry,
  finalizeEvent, listen, UnassignedWorkError,
} from '@eventlog/sdk';
import type { CompleteNotification } from '@eventlog/sdk';

export type Step = (consumer: pg.Client, work: CompleteNotification) => Promise<void>;

export interface StepConsumer
{
  consumer: pg.Client;
  // Runs a task after the earlier tasks, so that two tasks never share a transaction.
  inQueue: (task: () => Promise<void>) => Promise<void>;
}

export async function inTransaction(consumer: pg.Client, task: () => Promise<void>): Promise<void>
{
  await consumer.query('BEGIN');
  try
  {
    await task();
    await consumer.query('COMMIT');
  }
  catch (error)
  {
    await consumer.query('ROLLBACK');
    throw error;
  }
}

export async function startStep(consumerGroupName: string, reader: pg.Pool, step: Step): Promise<StepConsumer>
{
  const consumer = new pg.Client({ connectionString: process.env.DATABASE_URL, keepAlive: true, keepAliveInitialDelayMillis: 30000 });
  await consumer.connect();
  const consumerId = await connectionsIdentify(consumer);

  // After a failure, the service stops. The container platform starts it again, as a new
  // consumer.
  const stop = (error: unknown): void =>
  {
    console.error(error);
    process.exit(1);
  };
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

  await listen(consumer, consumerId, notification =>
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
      await inTransaction(consumer, async () =>
      {
        await step(consumer, work);
        await finalizeEvent(consumer, { consumerGroupName, eventId: work.eventId, consumerId });
      });
    });
  }, stop, onUnregistered);
  await consumersRegisterWithRetry(consumer, consumerGroupName);
  return { consumer, inQueue };
}
```

Rules for the helper:

- **One connection:** the consumer is its connection. Make each call of the consumer on
  this connection.
- **Listen first:** the helper listens before it registers, because the registration can
  assign a queued event at once.
- **One task at a time:** a new notification can arrive while a step runs. The queue runs
  the notifications one after another, so that two steps never share a transaction.
- **Confirm first:** the work starts only after the confirmation commits. Before the
  confirmation, the system can give the queued event to another consumer.
- **A failure:** the transaction rolls back, and the service stops. Its connection closes,
  so the queued event becomes a dead letter (see "Dead letters").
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

await startStep('payment', pool, async (consumer, work) =>
{
  const order = work.eventBody as { amount: number };
  await paymentProvider.charge({ orderId: work.root, amount: order.amount, idempotencyKey: work.eventId });
  await logInsertAndQueueWithRetry(consumer, { aggregate: 'payment', root: work.root, event: 'charged', version: '1.0', eventBody: work.eventBody });
});
```

`paymentProvider` is the API of the payment provider of your service.

- **External calls first:** call the external service before the publication. The
  publication locks the aggregate until the commit, so a slow call after it blocks the
  other appends to `payment`.
- **Idempotency key:** give the event ID of the queued event to the external service. A
  step can run again after a dead letter. The key prevents a second charge. For a service
  that takes no key, see the guide "Prevent a second side effect".

The steps of `stock` and `shipping` use the same helper. The step of `shipping` publishes
no event. It only does its work, and the helper finalizes the queued event.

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
- **Dead letters:** the orders on which the step stopped.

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
  { aggregate: 'payment', event: 'refused', schema: { type: 'object' } },
  { aggregate: 'payment', event: 'refunded', schema: { type: 'object' } },
  { aggregate: 'stock', event: 'rejected', schema: { type: 'object' } },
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
await startStep('stock', pool, async (consumer, work) =>
{
  const order = work.eventBody as { items: { sku: string; quantity: number }[] };
  const reserved = await warehouse.reserve({ orderId: work.root, items: order.items, idempotencyKey: work.eventId });
  await logInsertAndQueueWithRetry(consumer, { aggregate: 'stock', root: work.root, event: reserved ? 'reserved' : 'rejected', version: '1.0', eventBody: work.eventBody });
});
```

`warehouse` is the API of the warehouse of your service.

### Compensate a step

The step of the consumer group `payment`, with the charge and the refund:

```ts
import type { Step } from './saga-step.js';

const chargeOrRefund: Step = async (consumer, work) =>
{
  if (work.aggregate === 'stock' && work.event === 'rejected')
  {
    await paymentProvider.refund({ orderId: work.root, idempotencyKey: work.eventId });
    await logInsertAndQueueWithRetry(consumer, { aggregate: 'payment', root: work.root, event: 'refunded', version: '1.0', eventBody: work.eventBody });
    return;
  }
  const order = work.eventBody as { amount: number };
  const charged = await paymentProvider.charge({ orderId: work.root, amount: order.amount, idempotencyKey: work.eventId });
  await logInsertAndQueueWithRetry(consumer, { aggregate: 'payment', root: work.root, event: charged ? 'charged' : 'refused', version: '1.0', eventBody: work.eventBody });
};

const payment = await startStep('payment', pool, chargeOrRefund);
```

Rules for a compensation:

- **It must not fail for a business reason.** No step undoes a compensation. If an
  external service can refuse the compensation, a person must solve the case.
- **Idempotency key:** the key of the refund is the event ID of the failure event, not of
  the first event.

### Dead letters

A dead letter is a queued event that a consumer did not finalize before its connection
closed, and that the recovery mode of the subscription does not give back to the consumer
group (see chapter 5, "Recovery modes"). Usually the consumer confirmed it. The
step publishes its event in the transaction of the finalization. Thus a dead letter has no
event of the step, and the saga stops at that step.

- **Find:** the dead-letter list returns the dead letters of the step. It needs
  `reader_consumer_queue`.
- **Read:** `eventRead` returns the event of the dead letter. It needs `reader_log`.
- **Decide:** run the step again, or publish the failure event to start the compensation.
  The external service can have done its part, so use the same idempotency key.
- **Handle:** mark the dead letter as handled in the same transaction. Any connection can
  do this. The event references the connection, so the log shows who handled it.

This code runs the step `payment` again for each dead letter. The login needs
`reader_consumer_queue`, in addition to the roles of a step service:

```ts
import { consumerQueueReadDeadLetters, consumersHandleDeadLetterWithRetry, eventRead } from '@eventlog/sdk';
import { inTransaction } from './saga-step.js';

for (const deadLetter of await consumerQueueReadDeadLetters(pool, { groupFilter: 'payment' }))
{
  const event = await eventRead(pool, deadLetter.eventId);
  if (!event) continue;
  await payment.inQueue(() => inTransaction(payment.consumer, async () =>
  {
    await chargeOrRefund(payment.consumer, { ...event, groups: ['payment'] });
    await consumersHandleDeadLetterWithRetry(payment.consumer, 'payment', deadLetter.eventId);
  }));
}
```

- **Queue:** the code runs in the queue of the step, so that it does not share a
  transaction with a notification.
- **Time:** the system finds a closed connection only in an assignment pass of the
  consumer group. A consumer group with no consumer group pace gets an assignment pass
  only after a publication, a registration, a confirmation, an unregister or an unpace in
  it. Until then, the queued event of a stopped service is not a dead letter.
