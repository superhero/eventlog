# SOP 0010: Writing a consumer

Serves: ADR C04, E02, E03, E04

## Intent

A consumer receives the events published to its group as they commit, and must handle
every payload form it can be sent.

## Steps

1. **Open one connection** for the consumer, and use it for every call: listen, register,
   confirm, finalize and unregister. The consumer ID is the ID of this connection (ADR B05).
   Do not use a pooler that shares connections between clients. Keep the connection open:
   the consumer is online only while it is open (RFC 0024). After it closes, the next
   assignment in the group records it as closed (RFC 0026). The connection watcher, a system
   job, runs that assignment within one interval of its job, also in a group with no new
   events (RFC 0057).

   Turn on client keepalives, so the client finds a lost server and connects again as a new
   consumer. Use values that match the server's (RFC 0028):
   - libpq: `keepalives=1 keepalives_idle=30 keepalives_interval=10 keepalives_count=3 tcp_user_timeout=60000`;
   - node-postgres: `keepAlive: true, keepAliveInitialDelayMillis: 30000`.

   node-postgres cannot set the interval or the count of the probes, so Node.js finds a
   silent loss on an idle connection after about 40 s. In TypeScript, `startConsumer` of the
   SDK does steps 1 to 4, and connects again as a new consumer after a loss
   (`src/sdk/README.md`, "Connect again after a loss").

   The memory of the server process of a consumer increases by about 280 bytes for each event,
   until the connection closes (RFC 0072). If the consumer gets many events for days, replace its
   connection at an interval: unregister, end the work, close, and start again at step 1. The
   option `renewAfterEvents` of `startConsumer` does this. Use at most 125,000 events.

   The server ends the process of a client that stops to answer after about 60 s. The
   database sets this default. To change it for a network, use
   `ALTER ROLE <login> SET tcp_keepalives_idle = <seconds>`, and the same for
   `tcp_keepalives_interval`, `tcp_keepalives_count` and `tcp_user_timeout`.
2. **Record the connection** and keep the ID and the channel that it returns. The ID is the
   consumer ID. A second call returns the same values:

   ```sql
   CALL connections_identify (NULL, NULL);
   ```

3. **Listen** on the channel of step 2 before you register, because registration can assign
   work at once. Quote the channel, because the token has the character `-`:

   ```sql
   LISTEN "consumer_1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";
   ```

   The token is random, and it is a secret: each login that knows the channel can listen on it
   and read the work (ADR E03). Do not write the channel to a log or an event. A new
   connection has a new channel.

4. **Register** the connection in its group with `writer_log` or
   `publisher_log`, with the register entry point:

   ```sql
   CALL consumers_register_with_retry('billing', NULL);
   ```

   A failure raises an error (SOP 0009). Group names are normalized. The consumer is online from
   the time of the event with the returned `event_id`, and gets the group's oldest waiting
   event. A new connection is a new consumer. After a restart, the old consumer stays registered until
   it is unregistered. The append entry point rejects `consumer registered`.

   The group gets the events of its subscriptions. A subscription has an `lquery` pattern
   for the aggregate, the event and the version (ADR E01, ADR A11, ADR D05). In
   a pattern, a dot separates the words of a name, and spaces become dots:

   ```sql
   CALL log_insert_with_retry('system consumer coordination', 'billing',
     'consumer group subscription registered', '1.0',
     '{"consumer_group_name": "billing", "aggregate": "order", "event": "created|updated", "version": "1.0"}'::JSONB, NULL);
   ```

   | Pattern            | Matches                                                                 |
   | ------------------ | ----------------------------------------------------------------------- |
   | `*`                | Each name                                                               |
   | `order.*`          | `order` and each name below it                                          |
   | `order.*{1}`       | One word after `order`                                                  |
   | `created\|updated` | `created` or `updated`                                                  |
   | `!internal`        | Each one-word name except `internal`                                    |
   | `2.*` (version)    | Each 2.x version. Use it only if your consumer reads each minor version |

   A subscription also has a recovery mode and a recovery limit (RFC 0057). They tell what
   happens to the unfinished work of a consumer whose connection closes. Add them to the body
   as `"recovery_mode"` and `"recovery_limit"`, or leave them out for the defaults:

   | `recovery_mode`          | Unconfirmed work  | Confirmed, not finalized work                    |
   | ------------------------ | ----------------- | ------------------------------------------------ |
   | `NO_RECOVERY`            | Dead letter       | Dead letter                                      |
   | `ACK_RECOVERY` (default) | Back to the group | Dead letter                                      |
   | `DLQ_RECOVERY`           | Back to the group | Back to the group (with a deadline: dead letter) |

   `recovery_limit` is 1 to 1000, default 3. The build settings `recovery.default_mode` and
   `recovery.default_limit` can change the defaults (RFC 0058). The limit is the number of
   times that work goes back to the group. After the last time, the next closure makes it a
   dead letter. Use `DLQ_RECOVERY` only if your consumer can find out whether a side effect
   started (step 8).
   When several subscriptions of a group select one event, the lowest mode and the lowest
   limit apply. To change them, remove the subscription and register it again. Between the
   removal and the new registration, a closure applies the defaults. When the patterns can
   differ, register the new subscription before you remove the old one: until the removal,
   the lowest mode and limit of the two apply. With the same patterns, do the change when no
   connection of the group closes. With `DLQ_RECOVERY`, confirmed work that has a deadline
   becomes a dead letter at the closure, also before the deadline. It never goes back to the
   group. Its side effect can have started. If work that went back is not assigned before its
   deadline, it expires as work that never started.

5. **Handle each notification.** The payload is a JSON array in one of four forms
   (defined in `tests/event-publishing.feature`). The eighth element lists this consumer's
   groups for the event, or is `null` when they do not fit. The ninth element is the attempt
   number:

   | When                                                  | Payload                                                                           |
   | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
   | Under 8000 bytes                                      | `[event_id, aggregate, root, event, version, event_body, false, groups, attempt]` |
   | 8000 bytes or more                                    | `[event_id, aggregate, root, event, version, null, true, groups, attempt]`        |
   | Still too large without the body                      | `[event_id, null, null, null, version, null, true, groups, attempt]`              |
   | Too large without the body, and the groups do not fit | `[event_id, null, null, null, version, null, true, null, attempt]`                |

   The groups are `null` when the list of this consumer does not fit in the third form. The
   first seven elements do not depend on that list, so `null` groups can also come with the
   names and the body.

   The attempt number is 1 for the first assignment of the event in the group. Above 1, a
   consumer whose connection closed had the event before, and the group got it back (step 8,
   RFC 0057). That consumer can have started the work. With more than one group in the
   notification, it is the highest attempt number of the groups.

   An assignment in more than one group in the same transaction gives one notification
   that lists the groups. Assignments at different times give one notification each. All
   recipients of an event in one transaction get the same first seven elements. When the
   seventh element is `true`, fetch the omitted values with
   `SELECT * FROM event_read ('<event_id>');`. This needs `reader_log`. Read on a
   connection that sees the committed state of the primary. When the
   eighth element is `null`, fetch your groups for the event with
   `SELECT consumer_queue_read_groups ('<event_id>');` on the consumer's connection. It
   returns the groups of that notification. A consumer always has a group, so `null` only
   means that the list did not fit. An event
   whose body is JSON `null` arrives in the first form with `false`.

   Notifications can arrive while you handle an earlier one, so handlers can run at the same
   time on the one consumer connection. Send the statements of a connection one after the
   other. The SDK `listen` calls the handlers at the same time, and the SDK serializes its
   own statements on a client. It does not serialize the statements that your code sends on
   the client directly.
   - Do not send your own statements on the consumer client while any SDK call runs on it.
     This includes the registration and `onUnregistered`. Send them on another connection.
   - Do not open a transaction on the consumer connection. The SDK statements of other calls
     can run in it, and a confirmation in it does not commit until your COMMIT (step 8). The
     retry procedures do not commit: they run in the transaction of the caller. Without an
     open transaction, each call commits when it ends.
   - To keep your own handler code in order, you can run the handlers one at a time. The
     serial profile of the chaos consumer (`tests/chaos/consumer.ts`) is an example. This
     does not make direct statements on the consumer client safe.
6. **Know the time rules of your group** (ADR E04). The pacer, a system job, applies them
   about each 100 ms, with a pause of about 5 s once a minute, when the job restarts. After
   a cluster start, such as a restart or a failover, the first run waits for the next minute
   boundary, so paced and due work waits up to about 1 minute. Due work whose deadline falls
   in that wait is expired by the first run, not assigned. Live work is not affected
   (RFC 0035, RFC 0036 OL6).
   - **A pace.** A paced group gets at most `events` assignments in any `seconds`, for
     example 5 each second. Work above the pace waits, and `consumer_queue_read_unassigned`
     lists it. A released assignment still counts. Pacing needs `pacer_consumer_group`, with
     `writer_log` or `publisher_log`. `events` is 1 to 1000 and `seconds` 1
     to 86400, both whole numbers (`sql/9-init.sql`). "consumer group unpaced" removes the
     pace:

     ```sql
     CALL log_insert_with_retry('system consumer coordination', 'billing', 'consumer group paced', '1.0',
       '{"consumer_group_name": "billing", "events": 5, "seconds": 1}'::JSONB, NULL);
     ```

   - **Backpressure limits.** A limited group holds at most a set number of unconfirmed, ongoing
     and unfinished events, for each consumer and for the group, each from 1 to 1000 (RFC 0069).
     They apply together with the pace. Limits need `limiter_consumer_group`, with `writer_log` or
     `publisher_log`. An event replaces all limits of the group, and "consumer group unlimited"
     removes them:

     ```sql
     CALL log_insert_with_retry('system consumer coordination', 'billing', 'consumer group limited', '1.0',
       '{"consumer_group_name": "billing", "consumer_ongoing": 4}'::JSONB, NULL);
     ```

     This is the recommended configuration for a consumer that processes 4 events at the same
     time: `consumer_ongoing` at the number of events that it can process, and no other value. The
     consumer then has at most one more event ready. In the benchmark of RFC 0069, that event gave
     6 % more use of the consumer with short work, and more ready events gave no gain. The limit
     costs 4 % to 36 % more database CPU for each event. A consumer that surely keeps to its own
     number does not need it.

     When a limit of the ongoing work is full, a confirmation raises SQLSTATE 53400 and stores
     nothing. The event stays with the consumer. Do not start its work. Confirm it again after
     your own finalization, or after a pause. The SDK function `confirmWhenAdmitted` does this.
     Do not hold a transaction or a handler that must finalize while you wait.
   - **Due work.** A publisher can give a due time, the earliest time of the assignment, and
     an optional deadline, the latest. Due work is never assigned before its time. After it,
     the pacer, or a transition that frees a consumer, assigns it with the group's other work,
     earliest first, within the pace:

     ```sql
     CALL log_insert_and_queue_due_with_retry('order', '123', 'reminded', '1.0', '{}'::JSONB,
       '2026-12-01 09:00+00', '2026-12-01 10:00+00', NULL);
     ```

     The deadline must be after the due time. The lists show `consumer_due_queued_event` and
     `consumer_deadline_queued_event`.
   - **Expired work.** Work that is not assigned by its deadline expires: it is never
     assigned, and leaves the unassigned list. `consumer_queue_read_expired` (role
     `reader_consumer_queue`) lists it, filtered by aggregate and group. A deadline does not
     limit work that was assigned before it. What to do with expired work depends on your
     domain.
   - **Schedules.** A run of a schedule arrives as a normal event of its aggregate. Handle it
     as any other. Registering or removing a schedule needs `scheduler_log` and
     `publisher_log`. Each run's deadline is its due time plus `deadline_seconds`:

     ```sql
     CALL log_insert_with_retry('system consumer coordination', 'daily report', 'schedule registered', '1.0',
       '{"schedule_name": "daily report", "aggregate": "report", "root": "daily", "event": "requested", "version": "1.0",
         "body": {}, "due_at": "2026-12-01T06:00:00Z", "interval_seconds": 86400, "deadline_seconds": 3600}'::JSONB, NULL);
     ```

     Missed runs all run, one after another, in order. "schedule removed" stops the runs,
     and the published runs stay queued.
7. **Expect only committed events.** Notifications arrive after the publishing transaction
   commits and never for a rolled-back one.
8. **Confirm** each event when you take it, then **finalize** it when the work is done.
   Do both for each group in the notification, on the consumer's connection:

   ```sql
   CALL consumers_confirm_with_retry('billing', '<event_id>', NULL);
   CALL consumers_finalize_with_retry('billing', '<event_id>', NULL);
   ```

   Each call raises an error if the event is not assigned to this consumer in that group,
   if another connection calls it, if the event is already confirmed or finalized, or if you
   finalize before you confirm. A consumer gets its next event in a group only after it
   confirms the current one (RFC 0023), if its group has no backpressure limits (step 6).
   Confirm early, because the confirmation sends the next event. The append entry point rejects
   `event confirmed` and `event finalized`.

   Start the work only after the confirmation commits. If the connection closes first, the
   event goes back to the group (with `NO_RECOVERY`, it becomes a dead letter), so the work
   must not have started. A confirmed event stays with this consumer. If the connection
   closes before the event is finalized, the event becomes a dead letter: it is not assigned
   again, and `consumer_queue_read_dead_letters` lists it. With `DLQ_RECOVERY`, it goes back
   to the group instead, until the recovery limit, if it has no deadline (step 4). Then another
   consumer gets it with a higher attempt number, and the work can run two times. Before you
   start the work of an attempt above 1, find out if an earlier attempt started it, for example
   with a record of each attempt and its result, as application events. The guide
   [Prevent a second side effect](../../manual/guide/prevent-a-second-side-effect.md) shows
   such a record. What to do with a dead letter depends on your domain (RFC 0029). When your
   service has dealt with it, mark it as handled:

   ```sql
   CALL consumers_handle_dead_letter_with_retry('billing', '<event_id>', NULL);
   ```

   It leaves the list. `handled_filter => TRUE` lists the handled ones. A second handling,
   or work that is not a dead letter in that group, raises SQLSTATE 55000. Any connection
   can handle a dead letter, for example the admin portal. The event references the
   connection, so the log shows who handled it (RFC 0051).
9. **Unregister** when stopping, with the unregister entry point:

   ```sql
   CALL consumers_unregister_with_retry('billing', NULL);
   ```

   Unregister on the consumer's connection. `stop()` of the SDK helper unregisters each
   group, waits for the handlers, then closes the connection. With
   `stop({ timeoutMilliseconds })`, it waits at most that time. Then it aborts the stop signal
   and closes the connection, so the recovery mode applies to the confirmed work (step 4). Set
   the limit below the time that your platform gives a process to stop, and exit after the
   stop.

   The consumer row stays, with its offline time. Work that the consumer did not confirm waits
   again, in its place in the publication order, and goes to the next free consumer of the
   group. Confirmed work stays
   with the consumer. The append entry point rejects `consumer unregistered`.

   Another connection can unregister the consumer, for example an administrator with
   `consumers_unregister_other_with_retry` (RFC 0051), in a READ COMMITTED transaction
   (else SQLSTATE 25000). The consumer then gets a notification
   on its channel when that call commits. Its payload is a JSON object, not an array:

   ```json
   {"event": "consumer unregistered", "event_id": "…", "consumer_group_name": "billing", "consumer_id": "4711", "connection_id": "…"}
   ```

   `connection_id` is the connection that unregistered the consumer. The group is `null` when
   its name does not fit in 8000 bytes. An object payload on your channel means that another
   connection unregistered your consumer from the group in the payload. The consumer then
   gets no work in the group. The unregistration gave its unconfirmed work back to the
   group. A notification of that work finds no group with `consumer_queue_read_groups`
   (step 5), and a confirmation of it fails with SQLSTATE 55000. Skip that work. Register
   again, or stop. A consumer that unregisters itself gets no such notification.
10. **After a restart**, the consumer is a new connection, so it is a new consumer, and it
   gets no old work of its old consumer ID. The next assignment in a group of the old
   consumer finds its closed connection (RFC 0026, RFC 0027). The connection watcher runs
   such an assignment within one interval of its job, and the registration of the restarted consumer
   is one too (RFC 0057). Then the old work goes as the recovery mode says (step 4):

- Unconfirmed work goes back to the group, and a free consumer gets it. With
     `NO_RECOVERY`, or after the limit, it is a dead letter.
- Confirmed work that is not finalized is a dead letter. It is not in the ongoing list.
     Read it with `consumer_queue_read_dead_letters` (role `reader_consumer_queue`), filtered
     by the group and the old consumer ID, and handle it (step 8). With `DLQ_RECOVERY`, it
     goes back to the group until the limit, and a free consumer gets it with a higher
     attempt number. Work with a deadline stays a dead letter.

   Confirm an event only when you take it. An early confirmation of a long side effect puts
   all the work in flight in the confirmed state. Then, with `NO_RECOVERY` or `ACK_RECOVERY`, a
   closure makes all of it dead letters.
   With `DLQ_RECOVERY`, the closure gives the work without a deadline back to the group,
   until the recovery limit (RFC 0057).

   `make chaos` kills real consumer processes, and shows these outcomes for each mode
   (RFC 0057, "The chaos test"). `tests/chaos/consumer.ts` is a small consumer that follows
   this SOP with the SDK helper `startConsumer`: it confirms, records the attempt before the
   side effect starts, and stops the side effect when its connection is lost. Then it connects
   again as a new consumer. It stops when another connection unregisters it. The test can also
   stop it with `stop()` of the helper, and crash the server (RFC 0057, "Graceful stop, hung
   consumer, long side effect and restart").
