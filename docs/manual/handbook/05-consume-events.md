# Consume events

This chapter tells you how a consumer group subscribes to events, and how its consumers
get, confirm and finalize the queued events.

The system pushes each queued event to a consumer with a notification. A consumer does not
ask the system for queued events.

A consumer does three things with a queued event:

- **Get:** the consumer gets a notification with the event.
- **Confirm:** the consumer tells the system that it takes the queued event.
- **Finalize:** the consumer tells the system that the processing is done.

The permission roles of this chapter:

- **`writer_log`, `publisher_log` or `deriver_log`:** for a client that registers and
  removes subscriptions.
- **`writer_log` or `publisher_log`:** for a consumer.
- **`reader_log`:** for a consumer that reads an event whose notification has no body
  (see "Notifications").
- **`pacer_consumer_group`, together with `writer_log`, `publisher_log` or
  `deriver_log`:** for a client that sets or removes a consumer group pace.
- **`limiter_consumer_group`, together with `writer_log`, `publisher_log` or
  `deriver_log`:** for a client that sets or removes backpressure limits.
- **`reader_consumer_queue`:** for a client that reads the lists of the consumer group
  queues (see chapter 4, "Read from projections").

## Consumer groups

A consumer group is a named set of consumers that share the queued events of the same
subscriptions.

- **Queued events:** each event publication that the subscriptions select makes one queued
  event for the consumer group.
- **Event assignment:** an event assignment gives one queued event to one consumer of the
  consumer group.
- **Several consumer groups:** each consumer group that subscribes to a published event
  gets a queued event of its own.
- **Consumer group queue:** each consumer group has its own consumer group queue, which
  holds its queued events. An event assignment in one consumer group does not depend on
  another consumer group.
- **Existence:** no event creates a consumer group. A consumer group exists through its
  subscriptions and its consumers.
- **Name:** the system normalizes the name of a consumer group. It trims the name,
  collapses the spaces and makes it lowercase.
- **Root:** a client appends some system events for a consumer group. The root of each of
  them is the normalized name of the consumer group.

The system has one consumer group of its own, `index builder`. The index builder is its
consumer, and gets the index build requests through it (see chapter 2, "Setup").

## Subscriptions

A subscription is a selection of the published events that a consumer group gets, by
aggregate, event and version.

> [!WARNING]
> A subscription gets only the events that are published after its registration commits.
> An event that was published before has no queued event for the consumer group, also not
> later. Register the subscriptions before the producers publish.

A client registers and removes a subscription with a system event of the aggregate
`system consumer coordination`. The client appends the system event with
`log_insert_with_retry` (see chapter 3, "Write events").

- **Roles:** `writer_log`, `publisher_log` and `deriver_log`.
- **Root:** the normalized name of the consumer group.

No read entry point returns the subscriptions.

### The registration

A `consumer group subscription registered` event registers a subscription. Its body has
these values:

- **`consumer_group_name`:** the name of the consumer group.
- **`aggregate`:** a pattern for the aggregate.
- **`event`:** a pattern for the event.
- **`version`:** a pattern for the version of the contract.
- **`recovery_mode`:** optional. What happens to the unfinished queued events of a consumer
  whose connection closes: `NO_RECOVERY`, `ACK_RECOVERY` or `DLQ_RECOVERY`. The default is
  `ACK_RECOVERY` (see "Recovery modes"). The build setting `recovery.default_mode` can change
  the default (see chapter 2, "Setup").
- **`recovery_limit`:** optional. How many times a queued event goes back to the consumer
  group, from 1 to 1000. The default is 3. The build setting `recovery.default_limit` can change
  it.

This call subscribes the consumer group `billing` to each event of the aggregate `order`
that has a 1.x version:

```sql
CALL log_insert_with_retry('system consumer coordination', 'billing',
  'consumer group subscription registered', '1.0',
  '{"consumer_group_name": "billing", "aggregate": "order", "event": "*",
    "version": "1.*"}'::JSONB,
  NULL);
```

Rules for the registration:

- **Contracts:** a subscription selects the events of each contract that its patterns
  match. This includes a matching contract that is registered later.
- **System aggregates:** a subscription never matches a system aggregate.
- **Same subscription:** the registration of a subscription that exists fails.
- **Changes:** a subscription cannot change. Remove it and register it again.

### The patterns

Each of the three patterns is an `lquery`. An `lquery` is a pattern of the `ltree`
extension for names of words with dots between them.

- **Words:** in a pattern, a dot separates the words of a name. A space in a name is a dot
  in the pattern.
- **Normalization:** the system normalizes each pattern. It makes the pattern lowercase,
  and a space between two words becomes a dot.
  - Thus each spelling of one pattern is one subscription.
  - The system removes a space next to an operator, such as `*` or `|`. Thus `order *`
    becomes `order*`, which matches each name whose first word starts with `order`. To
    match the names after the word `order`, write `order.*`.
- **Version:** a version pattern is `*` or has a dot. A pattern of one part, such as `2`,
  matches no version, so it is rejected.
- **Minor versions:** a consumer of version 2.0 can subscribe to `2.*`. Each 2.x event is
  also valid in 2.0 (see chapter 2, "Setup").

Examples of patterns:

- **`*`:** each name.
- **`order.*`:** `order`, and each name that starts with the word `order`.
- **`order.*{1}`:** each name of two words that starts with the word `order`.
- **`created|updated`:** `created` or `updated`.
- **`!internal`:** each name of one word, except `internal`.
- **`2.*`, as the version:** each 2.x version.

### The removal

A `consumer group subscription removed` event removes a subscription. Its body has the
same four values as the registration.

- The removal compares the patterns after normalization.
- The removal of a subscription that does not exist changes nothing.
- A change of the subscriptions does not change the queued events that are already in a
  consumer group queue.

## Consumers

A consumer is a client that gets and processes the queued events of a consumer group, on
one database connection.

- **Consumer ID:** the consumer is the connection. Its consumer ID is the connection ID
  (see chapter 3, "Write events").
- **Calls:** make each call of a consumer on its connection. The calls are listen,
  register, confirm, finalize and unregister.
- **Several consumer groups:** one connection can be a consumer in several consumer
  groups.
- **Online:** a consumer is online from its registration until it unregisters or its
  connection closes. Only an online consumer gets queued events.
- **Restart:** a restarted client has a new connection, so it is a new consumer.
- **Connection poolers:** a connection pooler is a service between the clients and the
  server that shares connections.
  - The system does not support a connection pooler that shares one server connection
    between clients, because the connection is the consumer.

No read entry point returns the consumers.

### Keepalives of the client

Enable the TCP keepalives of the client, with the values that the setup sets on the server
(see chapter 2, "Setup"). Thus the client finds a lost server.

- **libpq, the C client library of PostgreSQL:** `keepalives`, `keepalives_idle`,
  `keepalives_interval`, `keepalives_count` and `tcp_user_timeout`.
- **node-postgres, a client library for Node.js:** `keepAlive` and
  `keepAliveInitialDelayMillis`.

### Start a consumer

Do these steps on the connection of the consumer:

1. Call `connections_identify` and keep the connection ID and the channel (see chapter 3,
   "Write events"). The connection ID is the consumer ID.
2. Listen on the channel of the consumer (see "Notifications").
3. Call `consumers_register_with_retry`.

Listen before you register, because the registration can assign a queued event at once.

- **`consumers_register_with_retry`:** registers the connection of the caller as a
  consumer of a consumer group.
  - Roles: `writer_log` and `publisher_log`.
  - Parameter: the name of the consumer group.
  - Result: the last parameter returns the event ID of the `consumer registered` event, so
    the caller gives `NULL` for it.
  - ```sql
    CALL consumers_register_with_retry('billing', NULL);
    ```

### Stop a consumer

- **`consumers_unregister_with_retry`:** removes the connection of the caller from the
  consumers of a consumer group.
  - Roles: `writer_log` and `publisher_log`.
  - Parameter: the name of the consumer group.
  - Result: the last parameter returns the event ID of the `consumer unregistered` event,
    so the caller gives `NULL` for it.
  - ```sql
    CALL consumers_unregister_with_retry('billing', NULL);
    ```

Rules for a consumer that unregisters:

- The system releases the unconfirmed queued events of the consumer (see "Releases").
- The ongoing queued events stay with the consumer. The consumer can still finalize them
  on its connection.
- The consumer can register again on the same connection.

- **`consumers_unregister_other_with_retry`:** removes another consumer from a consumer
  group, for example from the admin portal.
  - Roles: `writer_log` and `publisher_log`.
  - Parameters: the name of the consumer group, then the consumer ID.
  - Result: the last parameter returns the event ID of the `consumer unregistered` event,
    so the caller gives `NULL` for it.
  - ```sql
    CALL consumers_unregister_other_with_retry('billing', '<consumer_id>', NULL);
    ```

Rules for this call:

- The consumer must be online in the consumer group. Otherwise the call fails with SQLSTATE
  55000. The check comes again under the lock of the consumer group, so a consumer that
  unregisters itself at the same time is not unregistered twice.
- Call it in a READ COMMITTED transaction, the default. In a REPEATABLE READ or
  SERIALIZABLE transaction, the call fails at once with SQLSTATE 25000, before the other
  checks, because the check under the lock must read the latest state.
- The events reference the connection of the caller, so the log shows who unregistered the
  consumer.
- The system releases the unconfirmed queued events of the consumer, as for
  `consumers_unregister_with_retry`.
- When the call commits, the consumer gets a notification on its channel. The payload is a
  JSON object, not an array:

  ```json
  {"event": "consumer unregistered", "event_id": …, "consumer_group_name": …, "consumer_id": …, "connection_id": …}
  ```

  `connection_id` is the connection of the caller. The group is `null` when its name does
  not fit in a notification.
- An object payload on the channel of the consumer means that another connection
  unregistered the consumer from the consumer group in the payload.
- After the notification, the consumer gets no more events in the consumer group, and it
  cannot confirm its released queued events. A confirmation of them fails with SQLSTATE
  55000. The consumer must register again, or stop.
- A consumer that unregisters itself gets no such notification.

A consumer that closes its connection without this call has a closed connection (see
"Closed connections").

## Queued event states

A queued event is in one of seven states in its consumer group:

- **Unassigned:** the queued event waits for a consumer.
- **Unconfirmed:** a consumer got the queued event, but did not confirm it.
- **Ongoing:** the consumer confirmed the queued event, but did not finalize it.
- **Finalized:** the consumer finalized the queued event.
- **Dead letter:** the connection of the consumer closed before the finalization, and the
  recovery mode does not give the queued event back to the consumer group.
- **Handled dead letter:** a consumer marked the dead letter as handled.
- **Expired:** no consumer got the queued event before its assignment deadline. The
  assignment deadline is the time at which an unassigned queued event expires
  (see chapter 6, "Scheduled events").

The lists of the consumer group queues return the queued events of each state, except the
finalized queued events (see chapter 4, "Read from projections").

The usual sequence of the states is unassigned, unconfirmed, ongoing and finalized. The
sections below tell how a queued event moves between the states.

## Event assignment

When at least one consumer group subscribes to a published event, the event publication
appends one `event queued` event. This system event names each consumer group that
subscribes to the published event. Each of these consumer groups gets one queued event.

An assignment pass assigns the unassigned queued events of one consumer group to its free
consumers.

- **Free consumer:** a free consumer is online and has no unconfirmed queued event in the
  consumer group.
- **Selection of the consumer:** of the free consumers, the one with the oldest last
  confirmation gets the queued event. A consumer with no confirmation comes first.
- **Selection of the queued event:** the assignment pass assigns the unassigned queued
  events in the order of their event IDs, lowest first.
  - The event ID of a queued event is the event ID of the published event.
  - Chapter 6 gives the order for a queued event with an assignment due time.
- **One unconfirmed queued event:** a consumer has at most one unconfirmed queued event in
  a consumer group.

The system makes an assignment pass in a consumer group after each of these:

- An event publication with `log_insert_and_queue_with_retry` that the consumer group
  subscribes to.
- A registration of a consumer in the consumer group.
- A confirmation in the consumer group.
- A call of `consumers_unregister_with_retry` for the consumer group.
- A `consumer group unpaced` event for the consumer group.

Thus a new queued event goes to a free consumer at once, or it stays unassigned until a
later assignment pass.

Two system events record the event assignments:

- **`event queued`:** it also records the event assignments that the event publication
  makes at once.
- **`event assigned`:** it records the later event assignments of one event that one
  assignment pass makes.

Chapter 6, "Scheduled events", adds the assignment passes that depend on time. It also
adds the assignment due time, which is the earliest time that the system can assign a
queued event.

### The order of the event assignments

An assignment pass uses the order of the event IDs only for the queued events that are
unassigned at that time. Thus the event assignments of a consumer group do not always have
the order of the event IDs:

- **Different aggregates:** between different aggregates, the order of the event IDs is
  not the order of the commits (see chapter 3, "Write events").
  - Thus a queued event can enter a consumer group queue after a queued event with a
    higher event ID.
  - The queued event with the higher event ID can then get a consumer first.
- **Releases:** a released queued event keeps its event ID. A later assignment pass can
  assign it after queued events with a higher event ID.

The order applies only to the event assignments. With more than one consumer in a consumer
group, the consumers process their queued events at the same time.

### Releases

A release makes an unconfirmed queued event unassigned again. An `event released` event
records each release. The system releases a queued event when its consumer unregisters
before the confirmation.

An event recovery makes an unfinished queued event of a closed connection unassigned again.
An `event recovered` event records each event recovery (see "Recovery modes").

A later assignment pass can assign a released or recovered queued event to another
consumer.

## Notifications

The system notifies a consumer with the `NOTIFY` command of PostgreSQL. `NOTIFY` sends a
text, the payload, to each connection that listens on a named channel. The consumer gets
the notifications after a `LISTEN` command on its channel.

- **Channel:** the name of the channel is `consumer_<token>`. The token is a random UUID.
  `connections_identify` returns the name. Quote the name, because the token has the
  character `-`.
  - ```sql
    LISTEN "consumer_<token>";
    ```
- **Secret:** `LISTEN` needs no role, and a payload can have the body of an event. Thus a
  client that knows the channel can read the work of the consumer. Do not write the channel to
  a log or an event.
  - No read entry point returns the token. `event_read` and `aggregate_read_events` give a
    `connection registered` event without its `channel_token`.
  - A session with the same login, or with `pg_read_all_stats`, can see the `LISTEN` statement
    in `pg_stat_activity`. Give each application its own login.
- **New connection:** a new connection has a new channel.
- **Commit:** a notification arrives only after the transaction that assigns the queued
  event commits. A transaction that rolls back gives no notification.
- **Number:** a consumer gets one notification for each `event queued` or
  `event assigned` event that assigns an event to it (see "Event assignment").
- **Several consumer groups:** one system event can assign the event to the same consumer
  in several consumer groups. The one notification then names each of these consumer
  groups.

### The payload

The payload of a notification is a JSON array of nine values, in this order:

1. The event ID.
2. The aggregate.
3. The root.
4. The event.
5. The version.
6. The body.
7. A flag. It is `true` when the payload does not include the body.
8. The consumer groups in which the consumer got the event, as an array of names.
9. The attempt number. It is 1 for the first event assignment in the consumer group. Each
   recovery adds 1 (see "Recovery modes"). With more than one consumer group, it is the
   highest attempt number of the consumer groups.

A body that is JSON `null` arrives as `null`, with the flag `false`. The payload then
includes the body.

### Large payloads

A payload must be smaller than 8000 bytes, which is a limit of `NOTIFY`. The system makes
a larger payload smaller. It first changes the values that all consumers of the event get:

1. The body becomes `null`, and the flag becomes `true`.
2. If the payload is still too large, the aggregate, the root and the event become `null`.

Thus all consumers that one `event queued` or `event assigned` event notifies get the same
first seven values.

Then, if the payload of one consumer is too large with its consumer groups, the consumer
groups of that payload become `null`.

When the flag is `true`, read the event with `event_read` (see chapter 4, "Read from
projections"). The read needs `reader_log`. Read on a connection that sees the committed
state of the primary.

When the consumer groups are `null`, read them with this read entry point:

- **`consumer_queue_read_groups`:** returns the consumer groups of the latest event
  assignment of an event to the caller.
  - Roles: `writer_log` and `publisher_log`.
  - Parameter: the event ID.
  - Result: a JSON array of the names of the consumer groups.
  - It does not return a consumer group in which the caller confirmed the queued event.
    Thus call it before the confirmation, on the connection of the consumer.
  - ```sql
    SELECT consumer_queue_read_groups('<event_id>');
    ```

## Confirm and finalize

> [!WARNING]
> Two consumers can get the same queued event. An unconfirmed queued event of a consumer
> that unregisters, or whose connection closes, goes to another consumer. Start the
> processing only after the confirmation commits.

A consumer confirms and finalizes a queued event in each consumer group of the
notification, on the connection of the consumer.

- **`consumers_confirm_with_retry`:** confirms a queued event of the caller.
  - Roles: `writer_log` and `publisher_log`.
  - Parameters: the name of the consumer group, then the event ID of the queued event.
  - Result: the last parameter returns the event ID of the `event confirmed` event, so the
    caller gives `NULL` for it.
  - ```sql
    CALL consumers_confirm_with_retry('billing', '<event_id>', NULL);
    ```
- **`consumers_finalize_with_retry`:** finalizes a queued event of the caller. In a consumer
  group with backpressure limits and waiting queued events, it also starts an assignment pass.
  - Roles: `writer_log` and `publisher_log`.
  - Parameters: the name of the consumer group, then the event ID of the queued event.
  - Result: the last parameter returns the event ID of the `event finalized` event, so the
    caller gives `NULL` for it.
  - ```sql
    CALL consumers_finalize_with_retry('billing', '<event_id>', NULL);
    ```

Rules for the confirmation:

- **Time:** confirm when you take the queued event. The confirmation frees the consumer
  for its next queued event in the consumer group.
- **Ownership:** a confirmed queued event stays with its consumer. No other consumer gets
  it.
- **Several ongoing queued events:** a consumer can get its next queued event before it
  finalizes the confirmed one. Thus it can have several ongoing queued events.

A confirmation or a finalization fails in each of these conditions:

- The queued event is not assigned to this consumer in the consumer group.
- The call comes from a connection that is not the consumer.
- For a confirmation: a limit of the ongoing queued events is full (see "Backpressure
  limits"). The SQLSTATE is `53400`.

A confirmation also fails if the queued event is already confirmed. A finalization also
fails if the queued event is not confirmed, or is already finalized.

The system has no time limit for a confirmation or for a finalization. While the
connection of the consumer is open, the queued event stays with the consumer (see "A hung
consumer").

- The unconfirmed list returns the latency of each unconfirmed queued event
  (see chapter 4, "Read from projections").
- The ongoing list returns the time of the event assignment and the time of the
  confirmation.

## Closed connections

The system finds a closed connection of a consumer only in an assignment pass.

> [!WARNING]
> A restart of a client closes its connections. A restart of the server, or a failover to
> a standby server, closes each connection. With the default recovery mode, the ongoing
> queued events of the old consumers then become dead letters. The system does not assign
> a dead letter again.

The next assignment pass in a consumer group of that consumer finds the closed connection.
The assignment pass then does three steps, in this order:

1. It appends a `connection closed` event. This system event sets the consumer offline in
   each of its consumer groups.
2. It recovers the ongoing queued events of the closed connection, or makes them dead
   letters, as the recovery mode says (see "Recovery modes").
3. It recovers the unconfirmed queued events of the closed connection, or makes them dead
   letters, as the recovery mode says.

Rules for the consumer groups:

- The assignment pass does steps 2 and 3 for its own consumer group.
- It also does them for each other consumer group of the closed connection that no other
  transaction locks at that time (see chapter 3, "Write events").
- For each remaining consumer group, the next assignment pass in that consumer group does
  them.

Until an assignment pass recovers them, the queued events of the closed connection do not
go to another consumer.

- A consumer group gets an assignment pass after an event publication, a registration, a
  confirmation, an unregister or an unpace in it, from the pacer, or from the connection
  watcher.
- The pacer is a pg_cron job of the system (see chapter 6, "Scheduled events"). It makes
  assignment passes only in a consumer group with a consumer group pace or with queued
  events that have an assignment due time.
- The connection watcher is a pg_cron job of the system (RFC 0057). The job starts a run
  each minute, and the run does one round each short interval, until second 59 of the
  minute. The build setting `connection_watcher.end_second` can change this second.
- In each round, the connection watcher finds the consumers that are online or draining,
  and whose connection is closed. It also finds the consumer groups that hold unconfirmed
  queued events of a closed connection. Then it makes one assignment pass in each of their
  consumer groups, in name order, each in its own transaction.
- Thus in a quiet consumer group, the queued events of a closed connection go back to the
  consumer group, or become dead letters, within about one interval of the connection
  watcher. At the end of a minute, the next run starts after about one second more.
- When the connection watcher finds no closed connection, it writes nothing to the log.

### Recovery modes

Each subscription has a recovery mode and a recovery limit (see "The registration"). They
tell the assignment pass what to do with the unfinished queued events of a closed
connection:

| Recovery mode            | Unconfirmed queued event | Ongoing queued event                          |
| ------------------------ | ------------------------ | --------------------------------------------- |
| `NO_RECOVERY`            | Dead letter              | Dead letter                                   |
| `ACK_RECOVERY` (default) | Event recovery           | Dead letter                                   |
| `DLQ_RECOVERY`           | Event recovery           | Event recovery (with a deadline: dead letter) |

Rules for the event recovery:

- **Place:** a recovered queued event keeps its event ID, so it keeps its place in the
  event order. It has no consumer and no confirmation.
- **Limit:** each recovery adds 1 to the recovery count of the queued event in its
  consumer group. When the count is at the recovery limit, the next closure makes the
  queued event a dead letter, also in `ACK_RECOVERY` and `DLQ_RECOVERY`.
- **Attempt number:** the next notification of the queued event gives the recovery count
  plus 1 (see "The payload").
- **Second side effect:** with `DLQ_RECOVERY`, the old consumer can have started the
  processing. Before a consumer starts an attempt above 1, it must find out if an earlier
  attempt started it.
- **Several subscriptions:** when several subscriptions of a consumer group select the
  event, the lowest mode applies, in the order `NO_RECOVERY`, `ACK_RECOVERY`,
  `DLQ_RECOVERY`, and the lowest limit.
- **No subscription:** when no subscription selects the event any more, for example after
  a removal, the defaults apply.
- **Deadline:** with `DLQ_RECOVERY`, an ongoing queued event that has an assignment
  deadline becomes a dead letter, not a recovery, also before the deadline. The consumer
  can have started the processing. A recovered queued event whose deadline passes expires
  as work that did not start (see chapter 6, "Expired queued events").
  An unconfirmed queued event did not start, so it is recovered, and can expire later.
- **Index builder:** the system consumer group `index builder` has no subscription. Its
  unconfirmed queued events go back to the group at each closure, with no limit. The name
  is reserved: a client cannot register a subscription or a consumer of this group
  (SQLSTATE 42501). The index builder takes only its own queued events. It makes any
  other queued event of the group a dead letter, and does not process it.
- **Mode change:** a change of the mode or the limit is a removal and a new registration.
  Between the two, a closure applies the defaults. Thus register the new subscription
  first, then remove the old one, when the two are different subscriptions. Then the
  lowest mode and limit of the two apply until the removal. When the patterns stay the
  same, the registration of the same subscription fails. Then change the mode when no
  connection of the consumer group closes, or accept the defaults for that time.
- **Unregister:** an unregister releases queued events (see "Releases"). A release is not a
  recovery, so it does not count.

### A hung consumer

A hung consumer keeps its connection open, but its processing does not end. The system does
not find it: a long processing looks the same to the system. Thus the ongoing queued event
stays with the consumer until its connection closes. Set a time limit for the processing in
the consumer.

An operator needs these roles:

- **`reader_consumer_queue`:** to read the ongoing list.
- **`reader_log`:** to read the `connection registered` event of the consumer.
- **`pg_read_all_stats` and `pg_signal_backend`:** to find and end the connection. They are
  roles of PostgreSQL. Only a superuser can end the connection of a superuser.

> [!WARNING]
> The end of a connection does not stop the process of the consumer. Its side effect can
> continue. With `DLQ_RECOVERY`, a second side effect can then start at the same time. Stop the
> process of the consumer, if you can.

Do these steps:

1. Find the queued event in the ongoing list, and keep its `consumer_id`:

   ```sql
   SELECT event_id, consumer_id, consumer_confirmed_queued_event
   FROM consumer_queue_read_ongoing(group_filter => 'billing');
   ```

2. Compare the confirmation time with the longest time that the processing can take. If the
   processing can still be correct, wait.
3. Stop the process of the consumer. Its connection then closes.
4. If you cannot stop the process, end its connection. The consumer ID is the event ID of the
   `connection registered` event, which holds the process ID and the start time of the
   connection:

   ```sql
   SELECT pg_catalog.pg_terminate_backend(a.pid)
   FROM event_read('<consumer_id>') AS e
   JOIN pg_catalog.pg_stat_activity AS a
     ON a.pid = (e.event_body ->> 'pg_backend_pid')::INTEGER
     AND a.backend_start = (e.event_body ->> 'pg_backend_start')::TIMESTAMPTZ;
   ```

   The result is one row with true. If there is no row, the connection is already closed.
5. Read the ongoing list again. The queued event is not there with the same `consumer_id`.

The recovery mode then applies to all unfinished queued events of the consumer, in each of its
consumer groups (see "Recovery modes"). The connection watcher starts this within about one of
its intervals.

An unregister does not help, because the ongoing queued events stay with the consumer.

## Dead letters

A dead letter is a queued event that a consumer did not finalize before the connection of
the consumer closed, and that the recovery mode does not give back to the consumer group
(see "Recovery modes"). Usually the consumer confirmed it. With `NO_RECOVERY`, or after the
recovery limit, an unconfirmed queued event also becomes a dead letter. It then has no
confirmation time.

- **Record:** an assignment pass records each dead letter with an `event dead-lettered`
  event (see "Closed connections"). Until then, the ongoing list returns a confirmed
  queued event, and the unconfirmed list returns an unconfirmed one.
- **No new event assignment:** a dead letter keeps its consumer. The system does not
  assign it again.
- **Processing:** the consumer can have done a part of the processing. Thus what to do
  with a dead letter depends on the domain.
- **Unregistered consumers:** the ongoing queued events of a consumer that unregistered
  stay with it. When its connection closes, the recovery mode decides for them, as for an
  online consumer. With `DLQ_RECOVERY`, they go back to the consumer group until the
  recovery limit, if they have no deadline.

The dead-letter list returns the dead letters that are not handled (see chapter 4, "Read
from projections").

- **`consumers_handle_dead_letter_with_retry`:** marks a dead letter as handled.
  - Roles: `writer_log` and `publisher_log`.
  - Parameters: the name of the consumer group, then the event ID of the dead letter.
  - Result: the last parameter returns the event ID of the `dead letter handled` event, so
    the caller gives `NULL` for it.
  - ```sql
    CALL consumers_handle_dead_letter_with_retry('billing', '<event_id>', NULL);
    ```

Rules for the call:

- Any connection can make the call, for example the admin portal. The event references the
  connection of the caller, so the log shows who handled the dead letter.
- The call fails if the queued event is not a dead letter in the consumer group.
- The call fails if the dead letter is already handled.

The dead-letter list returns a handled dead letter only with `handled_filter => TRUE`.

## Consumer group pace

A consumer group pace is a limit on a consumer group: at most a set number of event
assignments in each time range of a set length.

A client sets and removes a consumer group pace with a system event of the aggregate
`system consumer coordination`. The client appends the system event with
`log_insert_with_retry` (see chapter 3, "Write events").

- **Roles:** `pacer_consumer_group`, together with `writer_log`, `publisher_log` or
  `deriver_log`.
- **Root:** the normalized name of the consumer group.

No read entry point returns the consumer group paces.

### Set a consumer group pace

A `consumer group paced` event sets the consumer group pace. Its body has these values:

- **`consumer_group_name`:** the name of the consumer group.
- **`events`:** the number of event assignments. It is a whole number from 1 to 1000.
- **`seconds`:** the length of the time range, in seconds. It is a whole number from 1 to
  86400.

This call limits the consumer group `billing` to 10 event assignments in each time range
of 60 seconds:

```sql
CALL log_insert_with_retry('system consumer coordination', 'billing',
  'consumer group paced', '1.0',
  '{"consumer_group_name": "billing", "events": 10, "seconds": 60}'::JSONB, NULL);
```

### The limit

Each assignment pass stays within the consumer group pace:

- **Time range:** the time range ends at the current time. Thus it moves with the time.
- **Count:** the assignment pass counts the event assignments of the consumer group in the
  time range. At `events` event assignments, it assigns no more queued events.
- **Queued events above the limit:** a queued event above the consumer group pace stays
  unassigned. The unassigned list returns it (see chapter 4, "Read from projections").
- **Releases:** a released event assignment still counts. Thus a queued event that is
  released and assigned again counts two times.
- **Start:** a consumer group that had no consumer group pace starts with a count of zero.
- **Replacement:** a new consumer group pace replaces the old one. The count keeps the
  latest event assignments, so the replacement does not start the count at zero.

Set a consumer group pace for each consumer group that uses a service with a rate limit:

- **Late queued events:** the consumer group pace also applies to them. After downtime, they do not
  arrive faster than the consumer group pace.
- **No consumer group pace:** the system does not limit the rate. Late queued events arrive as fast
  as the consumers confirm them.
- **Bursts:** all event assignments of a time range can come at its start. With 60 events in 60
  seconds, 60 events can come in the first second. One event each second does not permit this.

The pacer makes the event assignments that wait for a consumer group pace (see chapter 6,
"Scheduled events").

### Remove a consumer group pace

A `consumer group unpaced` event removes the consumer group pace. Its body has one value,
`consumer_group_name`.

```sql
CALL log_insert_with_retry('system consumer coordination', 'billing',
  'consumer group unpaced', '1.0', '{"consumer_group_name": "billing"}'::JSONB, NULL);
```

- The free consumers get the unassigned queued events at once, in the same call. The
  `consumer group unpaced` event starts an assignment pass.
- The removal of a consumer group pace that does not exist changes nothing.

## Backpressure limits

A backpressure limit is a limit on a consumer group: at most a set number of queued events
that its consumers hold at the same time. A queued event is in one of these states while a
consumer holds it:

- **Unconfirmed:** the queued event is assigned, and not confirmed.
- **Ongoing:** the queued event is confirmed, and not finalized.
- **Unfinished:** each of the two states.

Without a backpressure limit, a consumer has at most one unconfirmed queued event in the
consumer group, and no limit of the ongoing queued events.

A client sets and removes the backpressure limits with a system event of the aggregate
`system consumer coordination`. The client appends the system event with
`log_insert_with_retry` (see chapter 3, "Write events").

- **Roles:** `limiter_consumer_group`, together with `writer_log`, `publisher_log` or
  `deriver_log`.
- **Root:** the normalized name of the consumer group.

The read entry point `structure_read_limits` returns the backpressure limits (see chapter 4,
"Read from projections").

### Set the backpressure limits

A `consumer group limited` event sets all backpressure limits of a consumer group. Its body has
`consumer_group_name` and at least one of these values. Each is a whole number from 1 to 1000:

- **`consumer_unconfirmed`:** the unconfirmed queued events of each consumer. Without it, the
  limit is 1.
- **`consumer_ongoing`:** the ongoing queued events of each consumer.
- **`consumer_unfinished`:** the unfinished queued events of each consumer.
- **`group_unconfirmed`:** the unconfirmed queued events of all consumers of the consumer group.
- **`group_ongoing`:** the ongoing queued events of all consumers.
- **`group_unfinished`:** the unfinished queued events of all consumers.

A new event replaces all backpressure limits of the consumer group. Thus a value that the body
does not have is no limit, except `consumer_unconfirmed`.

This call lets each consumer of `billing` process four queued events at the same time, and
have one more ready:

```sql
CALL log_insert_with_retry('system consumer coordination', 'billing',
  'consumer group limited', '1.0',
  '{"consumer_group_name": "billing", "consumer_ongoing": 4}'::JSONB, NULL);
```

This is the recommended configuration: set `consumer_ongoing` to the number of queued events that
one consumer can process at the same time, and set no other value. The one that is ready is the
unconfirmed queued event, whose limit is 1 without a value.

### The effect

- **Assignment:** an assignment pass stays within the limits of the unconfirmed and the
  unfinished queued events, and within the consumer group pace. A free slot does not permit
  more event assignments than the consumer group pace.
- **Confirmation:** a confirmation fails with the SQLSTATE `53400` when a limit of the ongoing
  queued events is full. It appends no event, and the queued event stays with the consumer.
  Do not start the processing. Confirm again after a finalization of this consumer. If the
  limit is `group_ongoing`, also try again after a pause, because another consumer can
  finalize.
- **Free slot:** a finalization, a release, an event recovery and a dead letter each free one
  slot. The next queued event is assigned in the same call.
- **Consumer that unregisters:** its ongoing queued events still count for the consumer group
  until it finalizes them.
- **Lower limit:** a new, lower limit takes no queued event back. The consumer group gets no
  queued event until it is below the limit.
- **Consumer that does not finalize:** its ongoing queued event keeps its slot while its
  connection is open. With `group_unfinished` or `group_ongoing`, such a consumer can stop
  the consumer group.
- **`REPEATABLE READ` and `SERIALIZABLE`:** a transaction whose snapshot is older than the first
  `consumer group limited` event of the consumer group does not see the limits.

### Remove the backpressure limits

A `consumer group unlimited` event removes all backpressure limits. Its body has one value,
`consumer_group_name`.

```sql
CALL log_insert_with_retry('system consumer coordination', 'billing',
  'consumer group unlimited', '1.0', '{"consumer_group_name": "billing"}'::JSONB, NULL);
```

- Each `consumer group limited` event and each `consumer group unlimited` event starts an
  assignment pass. Thus a free slot gets a queued event in the same call.
- The removal of backpressure limits that do not exist changes nothing.

## System events

This chapter has seventeen system events. Each of them has the aggregate
`system consumer coordination`, except `connection closed`.

A client appends six of them with `log_insert_with_retry`. The root of each is the
normalized name of the consumer group:

- `consumer group subscription registered` and `consumer group subscription removed`.
  - Roles: `writer_log`, `publisher_log` and `deriver_log`.
- `consumer group paced` and `consumer group unpaced`.
  - Roles: `pacer_consumer_group`, together with `writer_log`, `publisher_log` or
    `deriver_log`.
- `consumer group limited` and `consumer group unlimited`.
  - Roles: `limiter_consumer_group`, together with `writer_log`, `publisher_log` or
    `deriver_log`.

The entry points append six of them. `log_insert_with_retry` rejects them:

- `consumer registered`: `consumers_register_with_retry` appends it.
  - Roles: `writer_log` and `publisher_log`.
- `consumer unregistered`: `consumers_unregister_with_retry` appends it.
  - Roles: `writer_log` and `publisher_log`.
- `event confirmed`: `consumers_confirm_with_retry` appends it.
  - Roles: `writer_log` and `publisher_log`.
- `event finalized`: `consumers_finalize_with_retry` appends it.
  - Roles: `writer_log` and `publisher_log`.
- `dead letter handled`: `consumers_handle_dead_letter_with_retry` appends it.
  - Roles: `writer_log` and `publisher_log`.
- `event queued`: each event publication appends it.
  - Role: `publisher_log`.

The system appends five of them. `log_insert_with_retry` rejects them:

- `event assigned`: an assignment pass gave an unassigned queued event to a consumer.
- `event released`: an unconfirmed queued event is unassigned again.
- `event recovered`: an unfinished queued event of a closed connection is unassigned again.
- `event dead-lettered`: an unfinished queued event of a closed connection became a dead
  letter.
- `connection closed`, of the aggregate `system connection`: a connection of a consumer
  closed.

## Check the consumers

This check proves that a consumer gets, confirms and finalizes a queued event. Connect to
the event database with a client login that has the permission roles `publisher_log` and
`reader_consumer_queue`. The check needs two conditions:

- The check of chapter 3, "Write events", is done. Thus the event `placed` of the
  aggregate `order` has the contract `1.0`.
- The consumer group `shipping` has no subscription and no consumer.

The check appends events, and the log keeps them. Run the statements on the same
connection, in this order. Use the channel, the consumer ID and the event ID of the published
event where a statement has a placeholder:

- ```sql
  CALL connections_identify(NULL, NULL);
  ```
  - The result is one row, with the connection ID and the channel. The connection ID is the
    consumer ID.
- ```sql
  LISTEN "<channel>";
  ```
  - The statement gives no rows.
- ```sql
  CALL log_insert_with_retry('system consumer coordination', 'shipping',
    'consumer group subscription registered', '1.0',
    '{"consumer_group_name": "shipping", "aggregate": "order", "event": "placed",
      "version": "1.0"}'::JSONB,
    NULL);
  ```
  - The result is one row, with one event ID.
- ```sql
  CALL consumers_register_with_retry('shipping', NULL);
  ```
  - The result is one row, with one event ID.
- ```sql
  CALL log_insert_and_queue_with_retry('order', '123', 'placed', '1.0', '{}'::JSONB,
    NULL);
  ```
  - The result is one row, with the event ID of the published event.
  - The connection also gets one notification. Its payload starts with the same event ID.
- ```sql
  SELECT event_id, consumer_id
  FROM consumer_queue_read_unconfirmed(group_filter => 'shipping');
  ```
  - The result is one row, with the event ID of the published event and the consumer ID.
- ```sql
  CALL consumers_confirm_with_retry('shipping', '<event_id>', NULL);
  ```
  - The result is one row, with one event ID.
- ```sql
  CALL consumers_finalize_with_retry('shipping', '<event_id>', NULL);
  ```
  - The result is one row, with one event ID.
- ```sql
  SELECT event_id FROM consumer_queue_read_ongoing(group_filter => 'shipping');
  ```
  - The result has no rows, because the queued event is finalized.

The subscription of the consumer group `shipping` stays. To remove it, append a
`consumer group subscription removed` event with the same body.
