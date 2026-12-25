# Write events

This chapter tells you how a producer registers a contract, and how it appends or
publishes events.

A producer is a client that writes events to the log. It does not know which consumers get
its events. A consumer is a client that gets and processes published events (see chapter
5, "Consume events").

## Entry points

A client writes only through the append entry points. Each append entry point is a
procedure that a client calls with `CALL`. This chapter has two append entry points:

- **`log_insert_with_retry`:** appends an event. An append stores the event in the log.
- **`log_insert_and_queue_with_retry`:** publishes an event. An event publication appends
  the event, and makes a queued event for each consumer group that subscribes to it.
  - A consumer group is a named set of consumers.
  - A queued event is one event for one consumer group.

"Append and publish" tells more about these two entry points. "Event batches" adds a
batch form of each of them. Chapter 6, "Scheduled events", adds a third append entry
point, and its batch form. It publishes an event that the consumers get only after a set
time.

The permission roles of a producer:

- **`publisher_log`:** for a producer that publishes.
- **`writer_log`:** for a producer that appends.
- **Both permission roles:** for a producer that publishes and also appends. With only
  `publisher_log`, a producer can append only to a system aggregate.

Each append entry point follows these rules:

- **Transaction:** the entry point appends in the transaction of the caller. The log
  stores the event when the caller commits.
- **Parameters:** the aggregate, the root, the event, the version and the body come first,
  in this order.
  - The aggregate, the event and the version must be those of a registered contract.
  - The root is the ID of the entity, as text. It must not be empty.
  - The body is a `JSONB` value. `JSONB` is the binary JSON type of PostgreSQL.
- **Result:** the last parameter returns the event ID, so the caller gives `NULL` for it.

`log_insert_with_retry` also appends the system events that a client can append. A system
event is an event of a system aggregate. Each chapter names its system events.

- **Version:** the version of each system event is `1.0`.
- **Root:** the root of a system event follows a rule. Each chapter gives the rule for its
  system events.
  - For a contract event, the system sets the root.
  - For each other system event, the append rejects a wrong root.
- **Rejected system events:** some system events come only from the system or from their
  own entry point. `log_insert_with_retry` rejects them.
- **Rejected aggregates:** `log_insert_with_retry` accepts only four system aggregates:
  `system contract`, `system connection`, `system consumer coordination` and
  `system derived behavior`. It rejects each other aggregate whose first word is `system`.
  The system keeps these names for its own use. The fifth system aggregate,
  `system login`, has its own entry point, `login_profiles_save_with_retry`.

## Register a contract

A `contract registered` event of the aggregate `system contract` registers a contract. A
`contract removed` event removes it. A client appends these two events with
`log_insert_with_retry`.

- **Roles:** `writer_log`, `publisher_log` and `deriver_log`.
- **Root:** the system sets the root to `<aggregate>.<event>.<version>`, so the caller
  gives `NULL`.
- **System aggregates:** a contract event for a contract of a system aggregate is
  rejected. The system contracts come only from the setup.

### The registration

The body of a `contract registered` event has these values:

- **`aggregate`:** the aggregate of the contract.
- **`event`:** the event of the contract.
- **`schema`:** the schema that each event of the contract must match.
- **`format`:** `json-schema` or `avro`. The default is `json-schema`.
- **`change`:** `major` or `minor`. The first version needs no `change`. Each later
  version must give it.
- **`idempotent`:** `true` or `false`. The default is `false`. A later version without
  `idempotent` inherits the flag of the latest version. See "Idempotent contracts".

This call registers a contract for the event `placed` of the aggregate `order`:

```sql
CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0',
  '{"aggregate": "order", "event": "placed", "schema": {"type": "object"}}'::JSONB,
  NULL);
```

The `1.0` in the call is the version of the system event. It is not the version of the new
contract.

### The version

The system allocates the version of the contract, and writes it into the stored event.

- The first version is `1.0`.
- A major change gets the next unused major version, for example `2.0`.
- A minor change gets the next unused minor version of the highest registered major
  version.
  - If each version is removed, the system uses the highest major version that it
    allocated.
- A body that gives a version is rejected.
- A removed version is never allocated again.

A registration must run in a `READ COMMITTED` transaction. `READ COMMITTED` is the default
isolation level of PostgreSQL. In another isolation level, the registration fails,
because the system must allocate the version from the latest state of the log.

To read the allocated version, read the registration event (see chapter 4, "Read from
projections"). Its body has the `version`. The read needs `reader_log`.

### Idempotent contracts

A root can have the event of an idempotent contract only one time, in all versions of the
contract. An append of the event to a root that has it already stores and publishes
nothing. The call gives the ID of the event that is there, with no error.

- The default is `false`.
- All versions of a contract have the same flag.
- A later version without `idempotent` inherits the flag of the latest version.
- A later version with a different flag is rejected.
- An append of an idempotent event must run in a `READ COMMITTED` transaction.

### The schema

- **JSON Schema:** the schema uses draft 2020-12 of JSON Schema.
- **Avro:** the body of each event uses the JSON encoding of Avro.
  - A value of a union is tagged with the name of its type, for example
    `{"string": "x"}`. `null` is not tagged.
  - A `bytes` or `fixed` value is a string of code points 0 to 255.

### The names

The system normalizes the names in the body of each contract event. It trims them,
collapses the spaces and makes them lowercase.

An append does not normalize names. Thus each event must use the normalized names.
Otherwise no contract matches, and the append fails.

Each contract has a validator, which is a function with a name of its own. The name has
the version, the event and the aggregate of the contract. It keeps only the letters and
the digits of the two names. It has at most 63 characters.

Two contracts that get the same validator name cannot exist together. The second
registration fails. This occurs in two conditions:

- The names differ only in spaces, `_` and `-`. An example is `order line` and
  `order-line` with the same event and version.
- The validator names differ only after 63 characters.

### The removal

The body of a `contract removed` event gives the aggregate, the event and the version of
the contract.

- The removal fails if an event or a publication schedule uses the contract
  (see chapter 6, "Scheduled events").
- The removal of a contract that does not exist fails.

## Append and publish

> [!WARNING]
> No consumer group gets an event that `log_insert_with_retry` appends, also not later. To
> give an event to the consumers, publish it.

- **`log_insert_with_retry`:** appends an event.
  - Roles: `writer_log`, `publisher_log` and `deriver_log`.
  - Only a caller with `writer_log` can append to an aggregate that is not a system
    aggregate.
  - ```sql
    CALL log_insert_with_retry('order', '123', 'placed', '1.0', '{}'::JSONB, NULL);
    ```

> [!WARNING]
> If no consumer group subscribes to the event at the event publication, the system stores
> only the event. A subscription that is registered later does not get it.

- **`log_insert_and_queue_with_retry`:** publishes an event. Each consumer group that
  subscribes to the event gets it as a queued event.
  - Role: `publisher_log`.
  - It rejects a system aggregate.
  - ```sql
    CALL log_insert_and_queue_with_retry('order', '123', 'placed', '1.0', '{}'::JSONB,
      NULL);
    ```

Chapter 5, "Consume events", tells how the consumer groups subscribe to events and get
them.

## Event batches

An event batch is a set of events of one aggregate, event and version, for many roots,
that a producer writes in one call. Each event of the batch has its own root and body.

- **`log_insert_batch_with_retry`:** appends an event batch. It is the batch form of
  `log_insert_with_retry`.
  - Roles: `writer_log`, `publisher_log` and `deriver_log`, as for `log_insert_with_retry`.
  - It accepts the system events that `log_insert_with_retry` accepts, with the same
    rules.
  - ```sql
    CALL log_insert_batch_with_retry('order', ARRAY['123', '124'], 'placed', '1.0',
      ARRAY['{"total": 10}', '{"total": 20}']::JSONB[], NULL);
    ```
- **`log_insert_and_queue_batch_with_retry`:** publishes an event batch. It is the batch
  form of `log_insert_and_queue_with_retry`. Each event of the batch is one event
  publication.
  - Role: `publisher_log`.
  - It rejects a system aggregate.
  - ```sql
    CALL log_insert_and_queue_batch_with_retry('order', ARRAY['123', '124'], 'placed',
      '1.0', ARRAY['{"total": 10}', '{"total": 20}']::JSONB[], NULL);
    ```

Rules for an event batch:

- **One event:** a batch has one aggregate, one event and one version. A batch of
  different events would lock more aggregates and consumer groups until the commit, so the
  system does not support it.
- **Parameters:** the aggregate, the roots, the event, the version and the bodies, in this
  order.
  - The roots are a `TEXT[]` array, and the bodies are a `JSONB[]` array.
  - The two arrays must have the same length. The root at a position goes with the body
    at the same position.
- **Result:** the last parameter returns the event IDs as an array, in the order of the
  bodies. The caller gives `NULL` for it.
- **Order:** the event IDs have the order of the bodies.
- **Limit:** a batch has at most 1000 events by default. The build setting
  `limits.batch_items` gives the limit (see chapter 2, "Setup"). A larger batch fails. The
  limit keeps the time that the aggregate is locked short.
- **Each event:** each event of the batch follows the rules of a single append or event
  publication. The contract, the body limit and the event order apply to each event.
- **Failure:** if one event fails, the whole batch fails. The error is the error of that
  event. It does not give the position of the event in the batch.
- **Retries:** the retries of "Failures and retries" apply to the whole batch.

## Event order

- An append locks its aggregate before it makes the event ID. The lock stays until the
  transaction ends.
- Thus, in one aggregate, each event of a later commit has a higher event ID than each
  event of an earlier commit.
  - The event ID holds the time of the server clock. If the server clock goes back, this
    order can break.
- In one transaction, the event IDs have the order of the appends.
- Two transactions that append to the same aggregate wait for each other. Keep a
  transaction that appends short.
- Between different aggregates, the order of the event IDs is not the order of the
  commits.

Two system aggregates have a different order:

- **`system consumer coordination`:** an append locks each consumer group that the event
  names, not the aggregate. The events have the order of the commits in each consumer
  group.
  - An event publication appends an `event queued` event of this aggregate. Thus two
    event publications for the same consumer group wait for each other.
  - An event of a publication schedule names no consumer group. Its append locks the
    publication schedule (see chapter 6, "Scheduled events").
- **`system connection`:** an append takes no lock. The order of the event IDs is not the
  order of the commits.

## Body limit

The largest body that a client can append is 1 MiB (1048576 bytes) by default. The system
measures the body in its `JSONB` form, before compression. The limit bounds the cost of the
validation and of the storage.

- A body over the limit fails. The message gives the size and the limit.
- For large content, store the content elsewhere and put a reference in the event.
- Structure events and the events that the system appends have no limit. Thus a low limit
  cannot block the event that raises it.

The build setting `limits.event_body_bytes` gives the limit of a new event database (see chapter
2, "Setup"). To change the limit after the setup, replace the function `event_body_limit` with a
`routine replaced` structure event.

> [!WARNING]
> Do not set a limit above 4 MiB (4194304 bytes). The validation of a text of 8 MiB stopped the
> server process. Then PostgreSQL ends all connections and restarts the server processes.

- A limit of `NULL` rejects each body that the limit applies to. Thus a wrong replacement
  does not turn the limit off.
- A new limit does not check the stored events again.

## Failures and retries

Each append entry point makes a new attempt only after one of these two errors:

- **`deadlock_detected`:** a deadlock. Two transactions wait for a lock of each other, and
  PostgreSQL stops one of them.
- **`lock_not_available`:** a lock timeout. A wait for a lock was longer than the
  `lock_timeout` setting.
  - The system does not set `lock_timeout`. With the PostgreSQL default, a wait for a lock
    has no timeout.

Rules for the attempts:

- The entry point makes up to three attempts by default, with a short pause between them. The
  build settings `writes.retry_attempts` and `writes.retry_pause_ms` give the attempts and the
  pause (see chapter 2, "Setup").
- An attempt that fails rolls back only its own changes. The earlier writes of the
  transaction stay.
- If the last attempt fails, the error goes to the caller.
- Each other entry point whose name ends in `_with_retry` follows the same rules.

Each other failure goes to the caller at once, with its original error code and message.
For example:

- **A serialization failure:** two transactions made changes that cannot both commit.
  Retry the write in a new transaction.
- **An event that does not match its contract:** the message is
  `invalid contract <aggregate>/<event>/<version>`, then a list of the errors by kind.
- **An event with no contract:** the message is
  `no contract for <aggregate>/<event>/<version>`.

An error that goes to the caller aborts the transaction of the caller. The earlier writes
of the transaction roll back.

The database stores no record of a failed write. The server log records the failed write
(see chapter 1, "Prerequisites"). Log the error in the application too.

## Connections

Each event holds the connection ID of the database connection that appended it. The
client cannot select the connection of an event.

The first append from a connection also records the connection, with a
`connection registered` event. The event ID of this event is the connection ID. A consumer
uses the connection ID as its consumer ID (see chapter 5, "Consume events").

- A `connection registered` event holds no connection ID.
- A rollback of the transaction that recorded the connection also removes the
  `connection registered` event. `connections_current` then returns `NULL` again, and the
  next append records the connection with a new connection ID.

Two entry points give the connection ID:

- **`connections_identify`:** records the connection of the caller, if it is not recorded,
  and returns the connection ID and the notification channel. A second call returns the same
  values. Only a consumer uses the channel (see chapter 5, "Consume events").
  - Roles: `writer_log` and `publisher_log`.
  - Kind: a procedure. Its two parameters return the connection ID and the channel, so the
    caller gives `NULL` for them.
  - ```sql
    CALL connections_identify(NULL, NULL);
    ```
- **`connections_current`:** returns the connection ID of the caller, or `NULL` when the
  connection is not recorded.
  - Roles: `writer_log`, `publisher_log`, `reader_log` and `reader_consumer_queue`.
  - Kind: a function.
  - ```sql
    SELECT connections_current();
    ```

## System events

This chapter has three system events:

- `contract registered` and `contract removed`, of the aggregate `system contract`: a
  client appends them with `log_insert_with_retry`.
- `connection registered`, of the aggregate `system connection`: the system appends it at
  the first append from a connection, or at the first call of `connections_identify`.
  `log_insert_with_retry` rejects it.
  - Root: the event ID of the event, which is the connection ID.

## Check the writes

To check the writes, connect to the event database with a client login that has the
permission role `writer_log`. The aggregate `order` must have no contract for the event
`placed` yet. The check appends events, and the log keeps them. Run the three statements
on the same connection:

- ```sql
  CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0',
    '{"aggregate": "order", "event": "placed", "schema": {"type": "object"}}'::JSONB,
    NULL);
  ```
  - The result is one row, with one event ID.
- ```sql
  CALL log_insert_with_retry('order', '123', 'placed', '1.0', '{}'::JSONB, NULL);
  ```
  - The result is one row, with one event ID.
- `SELECT connections_current();`
  - The result is a connection ID, not `NULL`.
