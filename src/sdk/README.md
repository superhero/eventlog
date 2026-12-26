# @eventlog/sdk

Typed functions for the routines that the eventlog database grants to its client
roles (RFC 0046). The application gives a node-postgres client or pool.

## Build

Run `make sdk`. The output is in `dist/`.

## Produce

```ts
import pg from 'pg';
import { registerContract, logInsertAndQueueWithRetry } from '@eventlog/sdk';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
await registerContract(pool, { aggregate: 'order', event: 'placed', schema: { type: 'object' } });
const eventId = await logInsertAndQueueWithRetry(pool, { aggregate: 'order', root: '123', event: 'placed', version: '1.0', eventBody: {} });
```

`registerContract` takes the optional `idempotent` (RFC 0057). Each root then has at most one
event of that aggregate and event name, in any version. All versions of an event have the same
value: without it, a new version takes the value of the registered versions, or `false` when
none is registered. A different value is rejected (SQLSTATE 22023). A repeated append or
publication to a root that has the event is skipped: it stores nothing, publishes nothing,
and returns the ID of the event that exists, with no error. A batch returns one ID for each
item, so two equal items give the same ID. Such an append needs READ COMMITTED (SQLSTATE
25000). A producer that reads its input again can then send each item again safely:

```ts
await registerContract(pool, { aggregate: 'task', event: 'requested', schema: { type: 'object' }, idempotent: true });
const first = await logInsertAndQueueWithRetry(pool, { aggregate: 'task', root: 'item-7', event: 'requested', version: '1.0', eventBody: {} });
const again = await logInsertAndQueueWithRetry(pool, { aggregate: 'task', root: 'item-7', event: 'requested', version: '1.0', eventBody: {} });
// again === first
```

## Consume

Use one client for each consumer, because the connection ID is the consumer ID (SOP 0010).

```ts
import pg from 'pg';
import { listen, connectionsIdentify, completeNotification, consumersConfirmWithRetry, consumersFinalizeWithRetry, consumersRegisterWithRetry } from '@eventlog/sdk';

// The reader must see the committed state of the primary.
const readerPool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const consumer = new pg.Client({ connectionString: process.env.DATABASE_URL, keepAlive: true, keepAliveInitialDelayMillis: 30000 });
await consumer.connect();
const { channel } = await connectionsIdentify(consumer);
await listen(consumer, channel, async notification =>
{
  const work = await completeNotification(consumer, readerPool, notification);
  for (const group of work.groups)
  {
    await consumersConfirmWithRetry(consumer, group, work.eventId);
    // Do the work.
    await consumersFinalizeWithRetry(consumer, group, work.eventId);
  }
}, error =>
{
  // A failed handler. Log it, and stop on the errors that your service cannot continue after.
  console.error(error);
}, async notification =>
{
  // Another connection unregistered this consumer from the group. Its confirmed work stays
  // with it. Register again, or stop.
  await consumersRegisterWithRetry(consumer, notification.consumerGroupName ?? 'billing');
});
await consumersRegisterWithRetry(consumer, 'billing');
```

The reader of `completeNotification` must see the committed state of the primary. Otherwise
it does not find new events.

`listen` calls the handler for each notification at once, so the handlers run at the same
time. The SDK sends its own statements on a client one after the other, in a chain for each
client, so the calls of two handlers do not overlap on the connection. A pool needs no chain.
The chain does not include the statements that your code sends on the client itself, with
`client.query`. Otherwise node-postgres queues them, and pg 9 removes that queue.

- Do not send your own statements on the consumer client while any SDK call runs on it. This
  includes the registration and `onUnregistered`. Send them on another connection.
- Do not open a transaction on the consumer connection. The SDK statements of other calls can
  run in it, and a confirmation in it does not commit until your COMMIT (SOP 0010, step 8).
  The retry procedures do not commit: they run in the transaction of the caller. Without an
  open transaction, each call commits when it ends.
- To keep your own handler code in order, you can run the handlers one at a time. The serial
  profile of the chaos consumer (`tests/chaos/consumer.ts`) is an example. This does not make
  direct statements on the consumer client safe.

A client `query_timeout` starts only when the statement leaves the chain: to limit a statement,
use `statement_timeout`.

Always give `onError` (the fourth argument). Without it, `listen` emits each error as
`'error'` on the client, and Node.js stops the process when the client has no `'error'`
listener.

Another connection can unregister the consumer, for example an administrator with
`consumersUnregisterOtherWithRetry`. Call it in a READ COMMITTED transaction, the default:
in another isolation level it fails with SQLSTATE 25000. The consumer then gets a JSON object
on its channel, not an array, and gets no more work in the group. Give `listen` an
`onUnregistered` handler as the fifth argument, and register again or stop there. Without it,
`listen` reports a `ConsumerUnregisteredError` to `onError`, or emits it as `'error'` when
there is no `onError` (SOP 0010, step 9). The group name is null when it does not fit in a
notification.

The unregistration gives the unconfirmed work of the consumer back to the group. A
notification of that work then fails in `completeNotification` with an
`UnassignedWorkError`, or in the confirmation with SQLSTATE 55000. Nothing changes, so skip
it.

Each notification has an `attempt` number (RFC 0057). It is 1 for the first assignment in
the group. Above 1, the connection of an earlier consumer closed, and the group got the work
back. With `DLQ_RECOVERY`, that consumer can have started the work. Check your record of the
attempts before you start it again (SOP 0010, step 8). `registerSubscription` takes the
optional `recoveryMode` (`'NO_RECOVERY'`, `'ACK_RECOVERY'` or `'DLQ_RECOVERY'`, default
`'ACK_RECOVERY'`) and `recoveryLimit` (1 to 1000, default 3):

```ts
await registerSubscription(writer, { consumerGroupName: 'tasks', aggregate: 'task', event: 'requested', version: '1.0', recoveryMode: 'DLQ_RECOVERY', recoveryLimit: 2 });
```

When the connection of a consumer closes, a system job, the connection watcher, finds it
within a few seconds. Then its work goes back to the group, or becomes a dead letter, as the
recovery mode says, also when no new event comes. Nothing in the SDK starts it.

### Limit the work in progress

`limitConsumerGroup` sets the limits of the work that a consumer group holds (RFC 0069). They apply
together, and together with a pace. A limit that is left out is no limit, except
`consumerUnconfirmed`, which is then 1.

```ts
// Each consumer runs at most 4 tasks, and can have one more assigned event ready.
await limitConsumerGroup(limiter, { consumerGroupName: 'billing', consumerOngoing: 4 });
```

When a limit of the ongoing work is full, `consumersConfirmWithRetry` fails with SQLSTATE 53400
(`isOngoingLimitError`). The event stays assigned to the consumer. `confirmWhenAdmitted` waits for a
slot: it tries again after a pause (100 ms by default), and no statement runs during the pause.
Thus another handler of the same consumer can finalize and free the slot. Give it the signal of the
helper, so that a lost connection ends the wait:

```ts
await confirmWhenAdmitted(client, 'billing', work.eventId, { signal });
```

If your code runs the handlers one at a time, call it only from the handler that runs. The earlier
handler has then finalized its event.

### Connect again after a loss

`startConsumer` keeps a consumer online (RFC 0057, option G). It connects, identifies the
connection, listens, and registers it in its groups, in that order. After a lost connection,
it waits, then connects again as a new consumer, with a new consumer ID (ADR B05). The helper
does not complete, confirm or finalize: the handler does.

```ts
import pg from 'pg';
import { completeNotification, consumerClientDefaults, consumersConfirmWithRetry, consumersFinalizeWithRetry, startConsumer } from '@eventlog/sdk';

const readerPool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const consumer = await startConsumer({
  createClient: () => new pg.Client({ ...consumerClientDefaults, connectionString: process.env.DATABASE_URL }),
  groups: ['billing'],
  handler: async (notification, { client, signal }) =>
  {
    const work = await completeNotification(client, readerPool, notification);
    await consumersConfirmWithRetry(client, 'billing', work.eventId);
    // Give the signal to the side effect: it aborts when this connection is lost.
    await chargeOrder(work, signal);
    await consumersFinalizeWithRetry(client, 'billing', work.eventId);
  },
  onError: error => console.error(error),
});
// Set the limit below the time that the platform gives a process to stop.
process.once('SIGTERM', () => void consumer.stop({ timeoutMilliseconds: 20_000 }).then(() => process.exit()));
```

- **Client:** `createClient` makes a new client for each connection, because a node-postgres
  client connects one time only. Spread `consumerClientDefaults` into its options: the
  keepalives of SOP 0010, step 1, and a connection time limit of 10 s.
- **Signal:** each call of the handler gets the client, the consumer ID and the stop signal
  of its own connection. The signal aborts when that connection is lost, with a
  `ConsumerConnectionLostError`. The group can then give the work to another consumer, so stop
  the side effect, and do not finalize. A stop does not abort the signal, but the time limit of
  a stop does, with a `ConsumerStopTimeoutError`.
- **Wait:** after a loss, the wait is from half the ceiling to the ceiling. The ceiling is
  `reconnect.baseMilliseconds` (default 200) after the first failure, doubled after each next
  failure, at most `reconnect.capMilliseconds` (default 10000). `reconnectDelay` calculates
  it.
- **Errors:** `onError` gets each lost connection, each failed connection attempt, each error
  of a handler and each error of a callback, such as `onOnline`. The helper does not report the
  error of a handler whose signal aborted. A fatal error of a handler (severity FATAL or PANIC,
  or SQLSTATE class 57P) is a lost connection only when `SELECT 1` on the consumer client also
  fails. Otherwise it came from another connection, for example a pool, and goes to `onError`.
  A loss during `stop()` aborts the signal, and `onError` gets it one time.
  A failure of the first connection rejects `startConsumer`, because it is a configuration
  error.
- **Stop:** `stop()` unregisters the consumer from its groups, waits for the handlers of its
  connection, and closes the connection. During a wait, it stops the wait. After the
  unregistration, a handler of released work fails with `UnassignedWorkError` or SQLSTATE
  55000. Skip it. Without a time limit, a handler that does not end blocks the stop.
- **Renewal:** set `renewAfterEvents` for a consumer that stays online for days. The memory of its
  server process increases by about 280 bytes for each event, until the connection closes (RFC
  0072). After that number of events, the helper stops the consumer as `stop()` does, and connects
  at once as a new consumer with a new consumer ID. 125,000 events keep the growth below 64 MiB.
  Without the option, the helper does not renew.
  - During the renewal, this consumer gets no work. With an idle handler, that was 135 ms (median)
    in RFC 0072. A renewal waits for the handlers, so a handler that does not end keeps the
    consumer offline. Give each handler a time limit.
  - `onError` gets no error for a renewal, and `onOnline` gets the new context.
- **Time limit of the stop:** `stop({ timeoutMilliseconds })` waits at most that time, from the
  call. After the limit:
  - The helper aborts the signal and closes the connection, also during a statement. `onError`
    gets the `ConsumerStopTimeoutError`, and the promise resolves.
  - The recovery mode applies to the confirmed work. With `DLQ_RECOVERY`, another consumer can
    start the side effect again.
  - A handler that ignores its signal still runs. Thus exit the process after the stop.
  - The server finds the closed connection only after its current statement ends. Until then,
    the confirmed work stays with the consumer. To limit that time, use `statement_timeout`.

  A second call can give a time limit to a stop that has none. A limit that is not above 0 ms, or
  is above 2147483647 ms, rejects with a `RangeError`, and the consumer does not stop.
- **Unregistered:** when another connection unregisters the consumer, `onUnregistered` gets
  the notification and the context. Without it, `onError` gets a
  `ConsumerUnregisteredError`. The helper does not register again.
- **Limits:**
  - Node.js finds a silent loss on an idle connection after about 40 s. node-postgres cannot
    set the interval or the count of the probes, and has no `tcp_user_timeout`. A statement
    that waits for a silent server waits for the limit of the operating system.
  - The helper does not wait for the handlers of a lost connection before it connects again.

`tests/chaos/consumer.ts` is a small consumer with `startConsumer` (above). After a lost
connection, it stops the side effect and connects again as a new consumer. It stops when
another connection unregisters it, or stays when the test asks for it. The test can also stop
it with `stop()`, with or without a time limit. `make chaos` kills such consumers, stops them,
and crashes the server, and shows which work each recovery mode finalizes, makes a dead letter,
or runs two times (RFC 0057).

## Functions

| Function                                                                                                                                                                                           | Routine                                                     | Roles                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| `logInsertWithRetry`                                                                                                                                                                               | `log_insert_with_retry`                                     | writer, publisher, deriver                                   |
| `logInsertAndQueueWithRetry`                                                                                                                                                                       | `log_insert_and_queue_with_retry`                           | publisher                                                    |
| `logInsertAndQueueDueWithRetry`                                                                                                                                                                    | `log_insert_and_queue_due_with_retry`                       | publisher                                                    |
| `logInsertBatchWithRetry`                                                                                                                                                                          | `log_insert_batch_with_retry`                               | writer, publisher, deriver                                   |
| `logInsertAndQueueBatchWithRetry`                                                                                                                                                                  | `log_insert_and_queue_batch_with_retry`                     | publisher                                                    |
| `logInsertAndQueueDueBatchWithRetry`                                                                                                                                                               | `log_insert_and_queue_due_batch_with_retry`                 | publisher                                                    |
| `eventRead`                                                                                                                                                                                        | `event_read`                                                | reader                                                       |
| `connectionsIdentify`, `connectionsCurrent`                                                                                                                                                        | `connections_identify`, `connections_current`               | writer, publisher (and the readers for `connectionsCurrent`) |
| `consumersRegisterWithRetry`, `consumersUnregisterWithRetry`, `consumersUnregisterOtherWithRetry`, `consumersConfirmWithRetry`, `consumersFinalizeWithRetry`, `consumersHandleDeadLetterWithRetry` | `consumers_*_with_retry`                                    | writer, publisher                                            |
| `consumerQueueReadGroups`                                                                                                                                                                          | `consumer_queue_read_groups`                                | writer, publisher                                            |
| `consumerQueueReadOngoing`, `…Unconfirmed`, `…Unassigned`, `…DeadLetters`, `…Expired`, `…Consumers`                                                                                                | `consumer_queue_read_*`                                     | `reader_consumer_queue`                                      |
| `structureReadContracts`, `…Subscriptions`, `…Paces`, `…Limits`                                                                                                                                    | `structure_read_*`                                          | `reader_structure`                                           |
| `aggregateReadRoots`, `aggregateReadEvents`                                                                                                                                                        | `aggregate_read_*`                                          | `reader_aggregate`                                           |
| `statisticsReadEvents`, `…DeadLetters`, `…Assignment`, `…Paces`, `…LogGrowth`                                                                                                                      | `statistics_read_*`                                         | `reader_statistics`                                          |
| `loginProfilesSaveWithRetry`, `loginProfilesRead`                                                                                                                                                  | `login_profiles_save_with_retry`, `login_profiles_read`     | `writer_profile`, for the own login                          |
| `systemSettingsChangeWithRetry`, `systemSettingsRead`                                                                                                                                              | `system_settings_change_with_retry`, `system_settings_read` | `writer_setting` (RFC 0058)                                  |
| `concurrentIndexesScheduleWithRetry`                                                                                                                                                               | `concurrent_indexes_schedule_with_retry`                    | indexer                                                      |

`aggregateReadRoots` returns the roots of an aggregate in root order, a page at a time. To
get the next page, give the last root of a page as `afterRoot`. With `descending`, the order
is the reverse (RFC 0055).

The helpers append system events with `logInsertWithRetry`: `registerContract`,
`removeContract`, `registerSubscription`, `removeSubscription`, `paceConsumerGroup`,
`unpaceConsumerGroup`, `limitConsumerGroup`, `unlimitConsumerGroup`, `registerSchedule`,
`removeSchedule` and `appendStructureEvent`.

Each helper has a bulk form that takes a list and appends one batch with
`logInsertBatchWithRetry` (RFC 0052): `registerContracts`, `removeContracts`,
`registerSubscriptions`, `removeSubscriptions`, `paceConsumerGroups`,
`unpaceConsumerGroups`, `limitConsumerGroups`, `unlimitConsumerGroups`, `registerSchedules`,
`removeSchedules` and `appendStructureEvents`.

## Catalog and logins

These functions read the system catalog or change logins, for the admin portal (RFC 0051).

| Function                                                                                                      | Reads or does                                                                             | Rights                                           |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `catalogReadProjections`, `catalogReadProjection`, `catalogReadLogSize`                                       | The projection tables, their columns, keys, indexes and triggers, and the size of the log | Any login of the event database                  |
| `listLogins`, `createLogin`, `setLoginPassword`, `grantPermissionRole`, `revokePermissionRole`, `removeLogin` | The logins and their permission roles                                                     | `CREATEROLE`, with ADMIN on each permission role |
| `changeOwnPassword`, `currentPermissionRoles`                                                                 | The own password and the own permission roles                                             | Each login                                       |

A login with `CREATEROLE` must never connect to the event database, because a structure event
can run code with the rights of the connected role (RFC 0049). Thus call the login functions on
a connection to another database of the cluster. Only `changeOwnPassword` and
`currentPermissionRoles` run on the event database. The password functions send only a
SCRAM-SHA-256 verifier, and they accept only printable ASCII passwords of 32 characters or more.
