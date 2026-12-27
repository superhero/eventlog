# Read from projections

This chapter tells you what the projections are, and how a client reads one event, the
consumer group queues, and the reads for administration.

A client reads only through the read entry points. Each read entry point is a function
that a client calls with `SELECT`. This chapter has these read entry points:

- **`event_read`:** returns one event of the log.
- **The five lists of the consumer group queues:** each list returns the queued events
  that are in one state.
- **The reads for administration:** they return the structure, the online consumers, the
  roots and the events of one root, and the statistics. The admin portal uses them
  (RFC 0051).

The system has three other read entry points:

- **`connections_current`:** returns the connection ID of the caller (see chapter 3,
  "Write events").
- **`consumer_queue_read_groups`:** returns the consumer groups of a notification to a
  consumer (see chapter 5, "Consume events").
- **`login_profiles_read`:** returns the profile of the caller: the name, the title and the
  email of its login, for the admin portal (RFC 0051). It needs `writer_profile`.

The permission roles of a reader:

- **`reader_log`:** for `event_read`.
- **`reader_consumer_queue`:** for the five lists and the online consumers.
- **`reader_structure`:** for the contracts, the subscriptions and the paces.
- **`reader_aggregate`:** for the roots of an aggregate and the events of one root.
- **`reader_statistics`:** for the statistics.

The system has no other read and no search:

- No permission role gives access to a table. Thus a client cannot query the log or a
  projection directly.
- No read entry point returns the publication schedules.

## Projections

A projection is the state of a table that defined triggers on the log derive from the
events, in the transaction of each append. The same events in the same order always give
the same projection.

The system keeps these projections:

- The contracts, with their validators.
- The structure of the database.
- The connections, with the closed connections of the consumers.
- The subscriptions.
- The consumers.
- The consumer group queues.
- The consumer group paces.
- The publication schedules.
- The profiles of the logins.
- The aggregates: one row for each event, with its aggregate and its root. Each aggregate
  has its own partition, which the registration of its first contract creates (RFC 0055).

A consumer group queue holds the queued events of one consumer group. It has one row for
each queued event. The row holds the state of the queued event.

The system updates the projections when an event is appended:

- **Update:** triggers on the log update the projections in the transaction of the
  append. Thus an event and its change of the projections become visible at the same
  commit.
- **Rejection:** if a projection rejects an event, the append fails. The log does not
  store the event.

A projection reads only the events. It does not read the clock or the live state of the
server:

- **Time of a state:** the time of each state of a queued event comes from an event. It is
  the recorded time of the system event that recorded the state.
- **Assignment due time:** the earliest time that the system can assign the queued event
  to a consumer. It comes from the body of the `event queued` event.
- **Assignment deadline:** the time at which an unassigned queued event expires. It
  also comes from the body of the `event queued` event.
- **Decisions:** the system stores each decision that depends on the clock or on live
  state as an event. Examples are an event assignment, a closed connection and an expired
  queued event.
  - An event assignment is the decision that gives one queued event to one consumer.

Thus the same events in the same order always give the same projections. The system
makes no decision again.

## Read an event

- **`event_read`:** returns the event with the given event ID.
  - Role: `reader_log`.
  - Parameter: the event ID.
  - Result: one row. An event ID that the log does not have gives no row.
  - ```sql
    SELECT * FROM event_read('<event_id>');
    ```

`event_read` reads each event of the log, also a system event.

The row has these columns:

- **`event_id`:** the event ID.
- **`aggregate`:** the aggregate of the event.
- **`root`:** the root of the event.
- **`event`:** the event, for example `placed`.
- **`version`:** the version of the contract of the event.
- **`event_body`:** the body, as a `JSONB` value. The body of a `connection registered` event
  comes without its `channel_token`, which is private (see chapter 5, "Consume events").
- **`pg_session_user`:** the session user, which is the role of the session that appended
  the event.
- **`connection_id`:** the connection ID of the connection that appended the event. It is
  `NULL` for the first events of the setup and for `connection registered` events.
- **`recorded_at`:** the recorded time of the event: the time of the append, after the lock
  of the append.

A client gets an event ID from one of these sources:

- **An append:** each append entry point returns the event ID (see chapter 3, "Write
  events").
- **A notification:** the system sends the event ID to the consumer that gets the queued
  event (see chapter 5, "Consume events").
- **A list:** each list of the consumer group queues has the event ID.

## Lists of the consumer group queues

Five read entry points return the queued events of the consumer group queues. Each of
them is a list.

- **Role:** `reader_consumer_queue`.
- **Content:** each list returns the queued events that are in one state, from each
  consumer group.
- **States:** this chapter gives each state in a few words. Chapter 5, "Consume events",
  defines the states and tells how a queued event moves between them.
- **Finalized queued events:** no list returns them. A consumer finalizes a queued event
  when its processing is done.

### The shared columns

Each list has these five columns:

- **`event_id`:** the event ID of the published event.
- **`aggregate`:** the aggregate of the published event.
- **`consumer_group_name`:** the consumer group of the queued event.
- **`consumer_due_queued_event`:** the assignment due time of the queued event, or `NULL`
  when it has none.
- **`consumer_deadline_queued_event`:** the assignment deadline of the queued event, or
  `NULL` when it has none.

Chapter 6, "Scheduled events", tells how a queued event gets an assignment due time and
an assignment deadline.

### The five lists

- **`consumer_queue_read_unassigned`:** returns the unassigned queued events. An
  unassigned queued event waits for a consumer.
  - Order: the lowest event ID comes first.
  - Columns: the shared columns and `latency`.
  - `latency`: the time since the event publication. It also counts the time before the
    assignment due time, and the time before a release.
  - The list also returns the queued events whose assignment due time has not passed.
- **`consumer_queue_read_unconfirmed`:** returns the unconfirmed queued events. A consumer
  got an unconfirmed queued event, but did not confirm it.
  - Order: the oldest event assignment comes first.
  - Columns: the shared columns, `consumer_id`, `consumer_assigned_queued_event` and
    `latency`.
  - `latency`: the time since the event assignment. A long latency shows a consumer that
    does not confirm its queued events.
- **`consumer_queue_read_ongoing`:** returns the ongoing queued events. A consumer
  confirmed an ongoing queued event, but did not finalize it.
  - Order: the oldest event assignment comes first.
  - Columns: the shared columns, `consumer_id`, `consumer_assigned_queued_event` and
    `consumer_confirmed_queued_event`.
- **`consumer_queue_read_dead_letters`:** returns the dead letters that are not handled.
  A dead letter is a queued event that a consumer did not finalize before the connection
  of the consumer closed, and that the recovery mode does not give back to the consumer
  group (see chapter 5, "Recovery modes"). An unconfirmed dead letter has a NULL
  `consumer_confirmed_queued_event`.
  - Order: the oldest dead letter comes first.
  - Columns: the shared columns, `root`, `event`, `recorded` (the time of the event),
    `consumer_id`, `consumer_assigned_queued_event`, `consumer_confirmed_queued_event`,
    `consumer_dead_lettered_queued_event` and `consumer_handled_queued_event`.
  - `handled_filter => TRUE`: the list returns only the handled dead letters. A handled
    dead letter is a dead letter that a consumer marked as handled.
  - The default of `handled_filter` is `FALSE`. A `handled_filter` of `NULL` fails.
  - `sort_column`: the column of the order, one of `dead lettered` (the default),
    `aggregate`, `root`, `event` and `consumer group`. The event ID and
    the consumer group are the last keys.
  - `descending => TRUE`: the order is reversed. The default is `FALSE`.
  - An index gives the default order. The other columns sort the rows in memory
    (RFC 0053).
- **`consumer_queue_read_expired`:** returns the expired queued events. An expired queued
  event got no consumer before its assignment deadline.
  - Order: the queued event that expired first comes first.
  - Columns: the shared columns and `consumer_expired_queued_event`.

The other columns:

- **`consumer_id`:** the consumer ID of the consumer that got the queued event.
- **`consumer_assigned_queued_event`:** the time of the event assignment.
- **`consumer_confirmed_queued_event`:** the time of the confirmation.
- **`consumer_dead_lettered_queued_event`:** the time at which the queued event became a
  dead letter.
- **`consumer_handled_queued_event`:** the time at which a consumer marked the dead letter
  as handled. It is `NULL` for a dead letter that is not handled.
- **`consumer_expired_queued_event`:** the time at which the queued event expired.

### The filters

Each list has optional filters. Give each filter by its name:

- **`aggregate_filter`:** the list returns only the queued events of one aggregate.
- **`group_filter`:** the list returns only the queued events of one consumer group.
- **`consumer_filter`:** the list returns only the queued events of one consumer ID.
  - The unassigned list and the expired list do not have this filter, because their
    queued events have no consumer.

Rules for the filters:

- A list with no filter returns the queued events of each consumer group.
- A list with more than one filter returns only the queued events that match each
  filter.
- The lists normalize the names in `aggregate_filter` and `group_filter`. They trim each
  name, collapse its spaces and make it lowercase.

### The row limit

Each list has the optional parameter `row_limit`. A list returns at most this number of
rows, from the start of its order.

- **Range:** a whole number from 1 to 10000. The build setting `limits.read_rows` gives the
  highest value (see chapter 2, "Setup").
- **Default:** 100.
- **Other values:** a `row_limit` outside the range, or of `NULL`, fails.

This call returns at most 100 unconfirmed queued events of the consumer group `billing`:

```sql
SELECT * FROM consumer_queue_read_unconfirmed(group_filter => 'billing');
```

## Reads for administration

These reads show the state of the system to an administrator, for example in the admin
portal (RFC 0051). Each read has its own permission role (ADR C04).

| Read                                                                 | Role                    | Result                                                                 |
| -------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| `structure_read_contracts()`                                         | `reader_structure`      | The contracts, with their format and schema. The system contracts too. |
| `structure_read_subscriptions()`                                     | `reader_structure`      | The subscriptions: the consumer group and its patterns.                |
| `structure_read_paces()`                                             | `reader_structure`      | The paces: the consumer group, its events and its seconds.             |
| `structure_read_limits()`                                            | `reader_structure`      | The backpressure limits of each consumer group that has them.          |
| `consumer_queue_read_consumers(group_filter, row_limit)`             | `reader_consumer_queue` | The online consumers, with the login of their connection.              |
| `aggregate_read_roots(aggregate, after_root, descending, row_limit)` | `reader_aggregate`      | One page of the roots of an aggregate, in root order.                  |
| `aggregate_read_events(aggregate, root, row_limit)`                  | `reader_aggregate`      | The events of one root, oldest first.                                  |
| `statistics_read_events(days)`                                       | `reader_statistics`     | The events of each day and aggregate.                                  |
| `statistics_read_dead_letters(days)`                                 | `reader_statistics`     | The dead letters of each aggregate, in two periods.                    |
| `statistics_read_assignment(days)`                                   | `reader_statistics`     | The time to assignment, as percentiles.                                |
| `statistics_read_paces(days)`                                        | `reader_statistics`     | The peak use of each pace.                                             |
| `statistics_read_log_growth(weeks)`                                  | `reader_statistics`     | The events and bytes of the log in each week.                          |

Rules for these reads:

- **Names.** The reads normalize the aggregate and the group, as the lists do. A root is
  the exact instance ID.
- **Roots.** The roots are in root order. Each row has the root, its last event, and its
  created and updated time. The default page has 25 rows.
  - To get the next page, give the last root of a page as `after_root`.
  - With `descending => TRUE`, the roots are in the reverse order, and the page starts
    before `after_root`.
  - The read does not count the roots, and it does not sort them by time.
- **Timeline.** Each event has its body, its recorded time and `dead_lettered`. An event is
  dead lettered when it is a dead letter in at least one consumer group.
- **Private profiles.** The roots and the timeline refuse the aggregate `system login`
  (SQLSTATE 42501), because it holds the profiles of the logins. Each login reads only its
  own profile, with `login_profiles_read`.
- **Statistics.** The days and the weeks are in UTC. The last day or week is the current
  one. A day without data has no row. The statistics count only the domain aggregates,
  except the log growth, which counts each event.
  - `days` is a whole number from 1 to 90, and `weeks` from 1 to 52.
  - The time to assignment runs from the event, or from its assignment due time when that
    is later, to the event assignment.
  - The peak use of a pace is the largest number of event assignments in any window of the pace
    seconds, as the pace counts them. An event that is released or recovered and assigned again
    counts each time.
- **Cost.** The roots and the timeline read the projection of the aggregates, so a page of
  roots and a timeline stay fast in a large log. The statistics scan the queues and the
  recent events. Call the reads for an administrator, not for each request of an
  application.

## Check the reads

To check the reads, connect to the event database with a client login that has the
permission roles `reader_log` and `reader_consumer_queue`. The check needs two conditions:

- The check of chapter 3, "Write events", is done. Its second statement returned the
  event ID of a `placed` event.
- No client registered a consumer yet (see chapter 5, "Consume events").

Run each statement. In the first statement, use the event ID of the `placed` event:

- ```sql
  SELECT aggregate, root, event FROM event_read('<event_id>');
  ```
  - The result is one row, with `order`, `123` and `placed`.
- `SELECT * FROM consumer_queue_read_unconfirmed(row_limit => 10);`
  - The result has no rows, because no consumer got a queued event.
