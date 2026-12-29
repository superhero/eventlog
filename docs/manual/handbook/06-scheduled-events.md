# Scheduled events

This chapter tells you how to publish an event that the consumers get only after a set
time. It also tells you how to publish an event again at fixed times. The pacer does these
tasks.

The chapter uses three times:

- **Assignment due time:** the earliest time that the system can assign the queued event
  to a consumer.
- **Assignment deadline:** the time at which the queued event expires, if it is unassigned
  then.
- **Schedule run interval:** the time between two event publications of a publication
  schedule.

Chapter 5, "Consume events", explains the consumer groups, the states of a queued event,
the event assignments, the assignment passes and the consumer group pace.

The permission roles of this chapter:

- **`publisher_log`:** for a producer that publishes an event with an assignment due
  time.
- **`scheduler_log`, together with `publisher_log`:** for a client that registers and
  removes publication schedules.
- **`reader_consumer_queue`:** for a client that reads the expired queued events.

## The pacer

The pacer is a pg_cron job of the system. It does four tasks:

- **Schedule runs:** it makes the schedule runs. A schedule run is one event publication
  that a publication schedule makes.
- **Expired queued events:** it expires the unassigned queued events whose assignment
  deadline has passed.
- **Assignment due times:** it makes the event assignments that wait for an assignment
  due time.
- **Consumer group paces:** it makes the event assignments that wait for a consumer group
  pace (see chapter 5, "Consume events").

A queued event with no assignment due time, in a consumer group with no consumer group
pace, does not wait for the pacer.

### The job runs

- **Start:** pg_cron keeps one job run of the pacer active.
- **Pacer rounds:** the pacer then works in short pacer rounds. A pacer round is one pass
  of the pacer through its tasks.
- **End:** the job run has no end. If it fails or its session ends, the next one starts after about
  one second or less. An upgrade that replaces the pacer also starts a new job run.
- **Stop for maintenance:** as the setup administrator, set the pg_cron job `pacer` to not active,
  then end its session with `pg_terminate_backend`. To start the pacer again, set the job to active.
- **Start of the server:** after a start of the server, the pacer starts when pg_cron starts,
  after some seconds. An event assignment that depends on time waits until then.

### The pacer round

A pacer round has two parts, in this order:

1. The pacer makes the schedule runs whose run due time has passed, earliest run due time
   first. The run due time is the earliest time of a schedule run.
   - Each publication schedule gets at most one schedule run in a pacer round.
   - A pacer round makes at most 100 schedule runs. The build setting `pacer.round_schedules`
     can change this number.
2. The pacer does one pacer step for each consumer group that has a task for it, in the
   order of the names of the consumer groups. A pacer step is the work of the pacer for
   one consumer group.

After a pacer round that did something, the next one follows immediately. Else the pacer sleeps
until the next due time, deadline or free slot, for 100 ms at most. The build setting
`pacer.sleep_max_ms` can change this limit.

The schedule runs come first. Thus the pacer steps of the same pacer round can assign the
events that the schedule runs publish.

A consumer group has a task for the pacer in each of these three conditions:

- It has an unassigned queued event whose assignment due time has passed.
- It has an unassigned queued event whose assignment deadline has passed.
- It has an unassigned queued event with no assignment due time, and its consumer group
  pace permits an event assignment.

### The pacer step

A pacer step has two parts, in this order:

1. The pacer expires the unassigned queued events whose assignment deadline has passed
   (see "Expired queued events").
2. The pacer makes an assignment pass in the consumer group. The assignment pass stays
   within the consumer group pace.

### Transactions and failures

- **Transactions:** the pacer does each schedule run and each pacer step in a transaction
  of its own.
- **Failures:** a failure of one publication schedule or of one consumer group does not
  stop the others.
- **New attempts:** the pacer tries a failed publication schedule or consumer group again
  after a pause. The pause becomes two times as long after each failure: 0.2 s, 0.4 s and so on, up
  to 10 s. The build settings `pacer.failure_pause_ms` and `pacer.failure_pause_max_ms` can
  change it.
- **Server log:** the server log records the failure as a warning. While the failure continues, the
  warning comes again after 60 seconds. The build setting `pacer.failure_log_seconds` can change
  this time.

## Assignment due time

This chapter adds one append entry point, and its batch form. They follow the rules of the
append entry points and of the event batches (see chapter 3, "Write events").

- **`log_insert_and_queue_due_with_retry`:** publishes an event with an assignment due
  time and an optional assignment deadline.
  - Role: `publisher_log`.
  - Parameters: the aggregate, the root, the event, the version and the body come first.
    Then come the assignment due time and the assignment deadline. Each of the two is a
    `TIMESTAMPTZ` value, the time type of PostgreSQL with a time zone.
  - Result: the last parameter returns the event ID, so the caller gives `NULL` for it.
  - It rejects a system aggregate.
  - The body limit and the retries apply (see chapter 3, "Write events").
  - ```sql
    CALL log_insert_and_queue_due_with_retry('order', '123', 'reminded', '1.0',
      '{}'::JSONB, '2026-12-01 09:00+00', '2026-12-01 10:00+00', NULL);
    ```
- **`log_insert_and_queue_due_batch_with_retry`:** publishes an event batch with an
  assignment due time and an optional assignment deadline for each event.
  - Role: `publisher_log`.
  - Parameters: the aggregate, the roots, the event, the version and the bodies come
    first. Then come the assignment due times and the assignment deadlines, each as a
    `TIMESTAMPTZ[]` array. Each array has one value for each body.
  - Give `NULL` for the array of the assignment deadlines when no event has one.
  - ```sql
    CALL log_insert_and_queue_due_batch_with_retry('order', ARRAY['123', '124'],
      'reminded', '1.0', ARRAY['{}', '{}']::JSONB[],
      ARRAY['2026-12-01 09:00+00', '2026-12-01 10:00+00']::TIMESTAMPTZ[], NULL, NULL);
    ```

> [!WARNING]
> If no consumer group subscribes to the event at the event publication, the system stores
> only the event. A subscription that is registered later does not get it. This also
> applies to a schedule run.

Rules for the two times:

- **Assignment due time:** it must be a finite time. A value of `NULL` or an infinite
  time fails.
  - An assignment due time in the past is permitted.
- **Assignment deadline:** it must be a finite time after the assignment due time. Give
  `NULL` for no assignment deadline.
  - Only a queued event with an assignment due time can have an assignment deadline.
  - Only this entry point and a publication schedule give an assignment deadline.

Only the pacer assigns a queued event that has an assignment due time:

- The event publication never assigns the queued event to a consumer at once. This is
  also true when its assignment due time has passed.
- Until the event assignment, the queued event is unassigned. The unassigned list returns
  it (see chapter 4, "Read from projections").
- After the assignment due time, the pacer assigns the queued event together with the
  other unassigned queued events of the consumer group.
  - These event assignments have the order of the assignment due times, earliest first.
    Two queued events with the same assignment due time have the order of their event IDs.
  - A queued event with no assignment due time counts with the time of its event
    publication.
- The pacer stays within the consumer group pace.
- If the queued event becomes unassigned again, only the pacer assigns it again.

## Expired queued events

An unassigned queued event whose assignment deadline has passed expires. The pacer records
this with an `event expired` event.

- **Order:** in each pacer step, the pacer expires the queued events before it makes
  event assignments.
- **No consumer:** an expired queued event never goes to a consumer. No assignment pass
  assigns an unassigned queued event whose assignment deadline has passed.
- **Assigned queued events:** an assignment deadline does not limit a queued event that a
  consumer got before it. The consumer can confirm and finalize the queued event later.
- **Released queued events:** a queued event that becomes unassigned again after its
  assignment deadline also expires.
- **Recovered queued events:** the closure of a connection can give an unconfirmed queued
  event back to the consumer group, with an `event recovered` event. It is unassigned
  again, so it expires when its assignment deadline has passed. It did not start.
- **Confirmed queued events:** with `DLQ_RECOVERY`, the closure of a connection makes a
  confirmed queued event that has an assignment deadline a dead letter, also before the
  deadline. The consumer can have started the processing, so the queued event must not
  expire as work that did not start. Chapter 5, "Recovery modes", gives the rules.

The expired list returns the expired queued events. The unassigned list does not return
them. Chapter 4, "Read from projections", gives the columns and the filters of the expired
list. The read needs `reader_consumer_queue`.

```sql
SELECT * FROM consumer_queue_read_expired(group_filter => 'billing');
```

What to do with an expired queued event depends on the domain. No entry point marks an
expired queued event as handled. Thus each expired queued event stays in the expired list.

## Publication schedules

A publication schedule is a named instruction that publishes one stored event. It
publishes the event at a first run due time, and again after each schedule run interval.

A client registers and removes a publication schedule with a system event of the
aggregate `system consumer coordination`. The client appends the system event with
`log_insert_with_retry` (see chapter 3, "Write events").

- **Roles:** `scheduler_log`, together with `publisher_log`.
- **Root:** the normalized name of the publication schedule.
- **Names:** the system normalizes `schedule_name`, `aggregate` and `event` in the body.
  It trims them, collapses the spaces and makes them lowercase.

No read entry point returns the publication schedules.

### The registration

> [!WARNING]
> A `due_at` in the past makes one schedule run for each schedule run interval since that
> time. Each of these schedule runs publishes one event.

A `schedule registered` event registers a publication schedule. Its body has these values:

- **`schedule_name`:** the name of the publication schedule.
- **`aggregate`:** the aggregate of the event to publish.
- **`root`:** the root of the event to publish.
- **`event`:** the event to publish.
- **`version`:** the version of the contract of the event to publish, for example `1.0`.
- **`body`:** the body of the event to publish. It must be a JSON object.
- **`due_at`:** the run due time of the first schedule run. It is UTC text that ends in
  `Z`, for example `2027-01-01T06:00:00Z`.
- **`interval_seconds`:** the schedule run interval, in whole seconds. It is at least 1.
- **`deadline_seconds`:** optional. The time from the run due time to the assignment
  deadline of the published event, in whole seconds. It is at least 1.

This call registers a publication schedule that publishes a `requested` event of the
aggregate `report` each day:

```sql
CALL log_insert_with_retry('system consumer coordination', 'daily report',
  'schedule registered', '1.0',
  '{"schedule_name": "daily report", "aggregate": "report", "root": "daily",
    "event": "requested", "version": "1.0", "body": {},
    "due_at": "2027-01-01T06:00:00Z", "interval_seconds": 86400,
    "deadline_seconds": 3600}'::JSONB,
  NULL);
```

Rules for the registration:

- **Validation:** the registration validates the stored body against its contract. Thus a
  schedule run cannot fail on the body.
  - A registration fails if the event to publish has no contract.
  - A registration fails if the stored body does not match the contract.
- **System aggregates:** a publication schedule for an event of a system aggregate is
  rejected.
- **Replacement:** a registration with the name of an existing publication schedule
  replaces that publication schedule.

### The schedule runs

The pacer makes a schedule run when the run due time has passed. A schedule run has two
parts, in one transaction:

1. The pacer publishes the stored event. The assignment due time of the published event
   is the run due time.
   - With `deadline_seconds`, the published event also has an assignment deadline: the
     run due time plus `deadline_seconds`.
2. The pacer appends a `schedule run` event.

The next run due time is the run due time of the schedule run plus the schedule run
interval. It does not depend on the time at which the pacer made the schedule run.

- **Missed schedule runs:** the pacer makes each missed schedule run, in the order of the
  run due times. It makes one of them in each pacer round.
- **Late schedule runs:** a late schedule run can publish an event whose assignment
  deadline has passed. This queued event expires in the next pacer step of its consumer
  group. No consumer gets it.
- **Published events:** a schedule run publishes a normal event of its aggregate. A
  consumer processes it as any other event.
- **No subscription:** if no consumer group subscribes to the event at the schedule run,
  the system stores only the event.
- **Idempotent events:** a schedule run whose root already has the event of an idempotent
  contract publishes nothing (see chapter 3, "Idempotent contracts"). The `schedule run`
  event records the skip, and the schedule goes on.
- **Failed schedule runs:** the pacer tries a failed schedule run again after a pause
  (see "Transactions and failures").

### The removal

A `schedule removed` event stops the schedule runs. Its body has one value,
`schedule_name`.

```sql
CALL log_insert_with_retry('system consumer coordination', 'daily report',
  'schedule removed', '1.0', '{"schedule_name": "daily report"}'::JSONB, NULL);
```

- The queued events of the earlier schedule runs stay in the consumer group queues.
- The removal of a publication schedule that does not exist changes nothing.

## System events

This chapter has four system events of its own. Each of them has the aggregate
`system consumer coordination`.

- `schedule registered` and `schedule removed`: a client appends them with
  `log_insert_with_retry`.
  - Roles: `scheduler_log`, together with `publisher_log`.
  - Root: the normalized name of the publication schedule.
- `event expired` and `schedule run`: the pacer appends them. `log_insert_with_retry`
  rejects them.

`log_insert_and_queue_due_with_retry` and its batch form append an `event queued` event
for each event, as each event publication does (see chapter 5, "Consume events").

- Role: `publisher_log`.
- The body of this `event queued` event also holds the assignment due time and the
  assignment deadline.

## Check the scheduled events

This check proves that the pacer works. Connect to the event database with a client login
that has the permission roles `publisher_log` and `reader_consumer_queue`. The check needs
two conditions:

- The check of chapter 3, "Write events", is done. Thus the event `placed` of the
  aggregate `order` has the contract `1.0`.
- The consumer group `reminders` has no subscription and no consumer.

The check appends events, and the log keeps them. Run the first two statements. Then wait
for two minutes, and run the third statement:

- ```sql
  CALL log_insert_with_retry('system consumer coordination', 'reminders',
    'consumer group subscription registered', '1.0',
    '{"consumer_group_name": "reminders", "aggregate": "order", "event": "placed",
      "version": "1.0"}'::JSONB,
    NULL);
  ```
  - The result is one row, with one event ID.
- ```sql
  CALL log_insert_and_queue_due_with_retry('order', '123', 'placed', '1.0', '{}'::JSONB,
    now(), now() + INTERVAL '1 minute', NULL);
  ```
  - The result is one row, with one event ID.
- ```sql
  SELECT event_id FROM consumer_queue_read_expired(group_filter => 'reminders');
  ```
  - The result is one row, with the event ID that the second statement returned.

The consumer group `shipping` of the check of chapter 5, "Consume events", also gets a
queued event, if its subscription still exists. The results of this check do not change.
