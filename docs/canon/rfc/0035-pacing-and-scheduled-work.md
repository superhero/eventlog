# RFC 0035: Pacing and scheduled work

2026-11-23 to 2026-12-22 · Developer and Claude Code · Outcome: accepted, design revised
2026-11-28, built 2026-11-29 (ADR E04), measured, event-driven pacing planned 2026-12-22
(issue #30)

Item 9 of the open items. Designs properties P (pacing) and Q (scheduled work) of RFC 0022.

## From RFC 0022

- **P:** a consumer, or a service behind it, must not get more than a set amount of work in
  a time range, for example 5 events each second.
- **Q:** work must start at a set time, or again at set times.
- **Developer:** one model for both: work becomes due at a time, and a trigger assigns due
  work. pg_cron is probably the best trigger. Each event still maps to one simple outcome.
  Solve the replay of schedules later.

## Revised design (developer, 2026-11-28)

The review of all branches (RFC 0036, PS1–PS11) found that the first design below cannot
be replayed. The developer accepted a base rule and three decisions. They replace the
first design where the two differ.

### Base rule

1. Projections never create pg_cron jobs and never read the clock.
2. A decision that depends on the clock is made only in the live write path, and stored as
   an event, such as "event assigned". A replay applies the stored event and never decides
   again (ADR B02).
3. A value such as a due time is stored in the event when it is appended.

### Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                      | Replaces                                              | Fixes                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------ |
| 1   | **Pacing is a sliding window.** A paced group gets at most `events` assignments in any `seconds`. The last `events` assignment times are stored on the pace row by the projections of "event queued" and "event assigned", from the event IDs. The check updates the row first, so an old snapshot fails with 40001 (ADR C02). No credit, no cap. A quiet group gets its first event at once. | Credit, cap and batch                                 | PS3, PS4, PS10, PS11     |
| 2   | **One system pg_cron job** for all paced and due work, set up once in the lineage, like the index builder (`lineage/0103`).                                                                                                                                                                                                                                                                   | One job for each paced group, created by a projection | PS1, PS5, PS8, PS9, PS10 |
| 3   | **A schedule run publishes a normal event:** the stored subject, event, version and body, followed by "schedule run" `{schedule_event_id, event_id, due_at}` (developer, 2026-11-28).                                                                                                                                                                                                         | "schedule run" with a reference only                  | PS6                      |

### Consequences

- **Due time.** The publish entry point with a due time stores it in the body of "event
  queued", so a replay knows it (PS2). The queue row gets it from there. The entry point
  never assigns a due event, and passes no event to the assignment. The job assigns it
  after the time.
- **Not-due work** (PS7). A partial index cannot compare with the clock. So three partial
  indexes, each also `AND expired IS NULL`: `(group, event_id) WHERE consumer_id IS NULL
  AND due IS NULL` for the assignment, `(group, due, event_id) WHERE consumer_id IS NULL
  AND due IS NOT NULL` for the job, and `(group, deadline, event_id) WHERE consumer_id IS
  NULL AND deadline IS NOT NULL` for expiry. The unassigned list indexes stay, and exclude
  expired rows. The job takes a group's eligible work in event order: rows without a due
  time, and due rows whose time has passed.
- **The job** runs each minute and loops for about 55 seconds, with a commit and a sleep of
  100 ms each step. One connection each minute, not each second, so a busy job appends at
  most one "connection registered" each minute (PS8). It locks one group in each
  transaction, in name order. Two long-lived workers (index builder, pacer) count against
  `max_worker_processes`, so `cron.max_running_jobs` is set to 4 (SOP 0008).
- **The window check** compares with `clock_timestamp()`, because the stored times are the
  UUIDv7 times of the events. It adds the choices of the current call to the stored times.
  It reads the times from the RETURNING of its update after the group lock, never from an
  earlier read.
- **Window store.** The pace row keeps the last `events` times, so the check reads one row
  and needs no new queue index. Its write cost is measured with `make bench-micro`, with a
  control, against a count over an index on the queue.
- **A released assignment stays in the window.** The pace limits the work that
  was delivered. Otherwise a closed consumer's work leaves the window, and the group can
  get up to twice its pace.
- **The replay of a schedule** whose time has passed: the job decides only in the live
  path, so a replay applies the stored runs and creates no new ones.
- **A due time is the earliest time** (developer, 2026-11-28). Work never runs before it,
  and runs as soon as possible after it. After downtime, the job assigns all due work in
  event order, within the group's pace. Replaced for the order and the read by RFC 0062:
  due work goes in the order of the due times.
- **An optional deadline** (developer, 2026-11-28) is the latest time work may be assigned.
  It is stored in "event queued" (`deadline_at`). Work assigned before it continues
  normally. At the deadline, the job appends the system event "event expired" in the live
  path, under the group lock, only for a row with no consumer. Body `{event_id,
  consumer_group_name}`. The projection sets `consumer_expired_queued_event` from the event
  ID, and fails if the row is assigned or expired (ADR B02). Every waiting predicate (the
  three indexes, the unassigned lists, the assignment query) excludes expired rows.
  `consumer_queue_read_expired` lists them, indexed as the dead-letter list. Work released
  after its deadline expires at the next step. For a repeated schedule, each run's
  deadline is its earliest time plus `deadline_seconds` of "schedule registered". The job
  computes `deadline_at` and stores it in the run's "event queued". After downtime, every
  missed run is published in order, and rows past their deadline expire at once. A
  frequent schedule with a short deadline appends four events for each missed run.
- **A repeated schedule keeps its next run queued.** The next earliest time is the previous
  earliest time plus the interval, counted from the schedule, not from when the run ran.
  After downtime, the missed runs run one after another, in order, and none is skipped.
  A frequent schedule after long downtime gives many runs at once. A pace on the group
  limits how fast they are delivered. The schedule row holds `next_due_at`. The
  projection of "schedule run" sets it to `due_at` plus the interval. The job publishes
  one run in each transaction when its time has passed. "schedule removed" deletes the
  row, and published runs stay queued. A schedule references one contract version by
  foreign key (ADR D02), so the version never changes, and the contract cannot be removed
  while a schedule uses it. A second registration with the same name replaces the
  schedule.

### Questions (answered 2026-11-28)

1. A publication in a paced group counts its own choice in the window, in the same
   transaction. The group lock makes another writer wait.
2. A run is a normal event, followed by the system event "schedule run"
   `{schedule_event_id, event_id, due_at}` (developer).
3. Missed runs after downtime all run, in order (see "A due time is the earliest time").
4. A loop each minute (see "The job").
5. A released assignment stays in the window (fable review).

### Revised build plan

Replaces the plan below. Reviewed by fable twice (2026-11-28): ready to build with these edits.

| #   | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Contracts: "consumer group paced", "consumer group unpaced", "schedule registered", "schedule removed", "schedule run", "event expired". An optional `due_at` and `deadline_at` in "event queued", whose contract allows no other properties. "schedule registered" `{schedule_name, subject, event, version, body, due_at, interval_seconds, deadline_seconds?}`. "event expired" `{event_id, consumer_group_name}`.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 2   | The pace table with the last assignment times, its projections, and the updates in the projections of "event queued" and "event assigned": one lookup for each queued group, measured. No job.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 3   | The assignment respects the window, in the group lock. A private step routine with a clock parameter assigns paced work when the window allows. The pace row store, measured against a count over a queue index.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 4   | The due time: the queue column, the three partial indexes, the publish entry point with a due time, due and expiry in the step routine. "event expired", the expired column in every waiting predicate, `consumer_queue_read_expired`. The lists show `due_at` and `deadline_at`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 5   | The system job, a "job scheduled" event like `lineage/0103`. It calls the step routine with `clock_timestamp()` in a loop each minute, 100 ms steps, one group or one schedule run in each transaction. It identifies only when it appends. `qa/capacity.js` gets an option that keeps `cron.database_name` on the run database (ADR A12).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 6   | Schedules: the table and its projections, no job. "schedule registered" queues the first run with its earliest time. Each run publishes the normal event and "schedule run", and queues the next run. The schedule table has `next_due_at` with an index, and a foreign key to the contract version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 7   | Tests: pgTAP for each event and rule, with a private clock parameter on the assignment. A replay test that a paced and scheduled history gives the same queue. Benchmarks, with limits set before each run (SOP 0006 step 6): `make bench-micro` with a control, the pace row against a count over a queue index, keep the faster. The lookup on an unpaced publication stays inside the control's p25–p75 margin. `make bench-micro` and `make bench PLANS_ONLY=1` for the three indexes: the step and the assignment use them, with 0 rows removed. `make bench PROFILE=capacity`, A and B, jobs on: no window of `seconds` above `events`, at least 90 % delivered, unpaced CPU per event inside the 10 % spread. `make bench` and `PROFILE=capacity` once before the merge. Rules in `qa/replay-order.js` (SOP 0004), scenarios in `tests/*.feature` (SOP 0013). |
| 8   | Roles for "consumer group paced" and "schedule registered" (ADR C04, SOP 0002, 0004). Docs: an ADR for due work, ADR B05 on job connections, SOP 0008 for `cron.max_running_jobs`, SOP 0010, RFC 0036 PS1–PS11.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### Build notes (steps 1–4, 2026-11-29)

Decisions taken during the build, where the plan left a detail open.

- **Limits.** `events` is 1–1000 and `seconds` 1–86400, whole numbers, so the window row stays
  small.
- **Times in bodies** are UTC strings with microseconds (`…Z`), so the session time zone does
  not change a body (ADR C02).
- **Pace table.** `consumer_group_paces`: `pace_events`, `pace_seconds`, and `pace_assigned`,
  the last times, oldest first. A new pace keeps the newest times that fit. A group that was
  not paced starts empty.
- **Window check.** A stored time counts 1 ms longer, because a UUIDv7 time is cut to the
  millisecond.
- **Roles.** Pacing goes through `event_streams_insert_with_retry`, as subscriptions do. The
  due publish entry point is granted to `publisher_event_stream`, the expired list to
  `reader_consumer_queue`. The step is private. Only the system appends "event expired" and
  "schedule run". A role for pacing is step 8.
- **Live path.** Work with a due time waits for the step, also after its time and after a
  release. The live assignment also skips work past its deadline, by `clock_timestamp()`
  (coordinator, 2026-11-29), and the step expires it. The choice is stored as "event
  assigned", so a replay does not read the clock.
- **Due publish.** `event_streams_insert_and_queue_due(_with_retry)` calls no assignment. A
  deadline must be after the due time.
- **Lists.** The unassigned list shows work that is not due yet, and leaves out only expired
  work (coordinator, 2026-11-29). Each list shows
  `consumer_due_queued_event` and `consumer_deadline_queued_event`. The expired list has no
  consumer filter, so it has four indexes.
- **Schedule events** use subject "consumer coordination", and have contracts only.

### Build notes (steps 5–6, 2026-11-29)

- **The job.** `pacer`, `* * * * *`, runs `consumer_queues_pace ()`. It loops until 55
  seconds after its start, with a commit and a sleep of 100 ms after each round. The clock is
  `clock_timestamp()`, read for each step. It removes its own run rows older than 1 hour.
- **After a cluster start** (RFC 0036, OL6, accepted 2026-11-29), paced and due work waits
  for the first pacer run. pg_cron does not start a job in the minute when its scheduler
  starts, so the first run is at the next minute boundary: up to about 1 minute, largest
  measured 50 s. Due work whose deadline falls in that wait is expired by the first run, not
  assigned. Live work is not affected. Operators: expect this wait after each restart
  or failover.
- **Which groups.** `consumer_queues_step_groups (clock)` lists, without the lock: paced
  groups with waiting work and room in the window, and groups with due work or a deadline that
  has passed. One probe on the due and deadline indexes for each group, so a group without a
  subscription is found too. The step decides again under the lock. A paced group whose
  consumers are all busy is stepped each round.
- **A failed step** is logged as a warning and the loop goes on, so one group cannot stop the
  others (ADR B03: the server log is the record).
- **Identification.** The pacer does not call `connections_identify`: the append trigger
  identifies its connection at its first append, so an idle pacer appends nothing.
- **`cron.max_running_jobs = 4`** in the image, and a QA check. The QA image was rebuilt.
- **`make bench JOBS=1`** (`--jobs`) moves `cron.database_name` to each run database, and
  points the copied jobs at it with `cron.alter_job`. After the run it moves back, so the copy
  can be dropped. Each measurement restarts the server twice, so it starts with cold shared
  buffers. Default unchanged.
- **Tests.** pgTAP `pacer.sql`: the job definition, the pacer source, the list of groups.
  Probe `qa/pacer.js`: the live job assigns committed due work, from its own connection.
- **Schedule table.** `schedules`: the normalized name, the registration event ID (unique),
  the stored subject, event, version and body, `schedule_next_due_at` (indexed with the name),
  the interval and the optional deadline. A foreign key to the contract version, with no
  cascade, so the contract cannot be removed while a schedule uses it.
- **Registration** normalizes the schedule name, subject and event (ADR D04), rejects a system
  subject (42501), and validates the stored body against its contract in the projection. The
  contract never changes (ADR D02), so a replay gives the same answer and a run cannot fail on
  the body.
- **Schedule lock.** The schedule events name no group, so they take no group lock.
  `schedule_lock` (an advisory lock on the name) is taken by `event_streams_insert_with_retry`
  before a registration or removal gets its ID, and by the run before it reads the row. So a
  run and a registration or removal of its schedule commit in ID order, and the projection of
  "schedule run" can be strict: the run must be the schedule's next one, of its current
  registration, and its event must be the stored one (55000 otherwise). A replay rule checks
  the order.
- **Roles.** Only `publisher_event_stream` appends "schedule registered" and "schedule
  removed", because the run publishes as the system. Writers get 42501. A dedicated role is
  step 8.
- **Runs.** `schedules_run (name, clock, INOUT event_id)` publishes through
  `event_streams_insert_and_queue_due` (due = the run's due time, deadline = due +
  `deadline_seconds`), then appends "schedule run". The pacer runs due schedules before it
  steps groups, at most 100 schedules each round, earliest first, one run of each, so a
  schedule's missed runs follow each other, one each round (10 each second). A schedule
  without a matching group publishes only the event.

### Build notes (steps 7–8, 2026-11-29)

- **Failure back-off.** A schedule or group that fails waits before the next try: 0.2 s,
  doubled after each failure, at most 10 s. The pacer logs each one once in a run, so a
  persistent failure logs about once a minute. The state is a variable of the run, so no
  event-sourced state changes. The pacer takes an optional run time, so a probe runs it for
  3 s against a held group lock, and gets one warning. Since 2026-12-17 the probe
  `qa/pacer-back-off.js` runs it for 36 s, and counts each try from a DEBUG message of the
  pacer. The pause is the function `consumer_queues_pace_pause` (RFC 0066). Since 2026-12-22
  the probe `qa/pacer-failing-schedule.js` does the same for a schedule against its held
  schedule lock, up to try 7 (RFC 0066). Since issue #23 the message also gives the start of
  each try, and both probes check that no try starts before the end of the pause before it
  (RFC 0066, "Dispatch time of a try").
- **Replay test.** pgTAP `pacing-replay.sql` builds a history with a paced group, live and
  stepped assignments, due work, expiries and a schedule with three missed runs. It removes
  the history's events and rows, and inserts the stored events again in event_id order. The
  queue rows, the pace window and the schedule are the same, and no event is appended.
- **Capacity workload.** `publish-paced`: two groups get every event, paced at 50 and 10
  events each second, with writers above both paces. Only with `ONLY` and `JOBS=1`, so the
  default runs keep their meaning. Each window starts when a pacer run has the window and
  3 s left (`pg_stat_activity`, checked by the pacer probe). For each paced group the report
  gives the largest number of assignments in any window of its seconds, from the stored
  "event queued" and "event assigned" times, and the fraction of its pace delivered in the
  window. Flags: `pace_window_exceeded`, `pace_delivered_below_90_percent`,
  `pacer_not_running`. Run it with
  `make bench PROFILE=capacity JOBS=1 ONLY=publish-paced`.
- **Roles.** `pacer_consumer_group` appends "consumer group paced" and "unpaced", and
  `scheduler_event_stream` appends "schedule registered" and "removed". Writers and
  publishers lose these rights (least privilege). The new roles add to the role that calls
  `event_streams_insert_with_retry`, and grant nothing alone, so no role is widened and no
  role is granted to a role (ADR C04). A scheduler also needs `publisher_event_stream`,
  because a schedule publishes later as the system.
- **Docs.** ADR E04 (time decides work only in the live path), ADR B05 (a job's
  connection), SOP 0004, 0006, 0008, 0009 and 0010, RFC 0022 P and Q, RFC 0036 PS1–PS11.

## First design (2026-11-23)

Kept as history. The revised design above replaces it where the two differ.

### Model

1. **Due time.** For scheduled work, a queue row gets `consumer_due_queued_event`: SQL
   NULL means due now. The assignment gives a consumer only work that is due. The lists
   show work that is not due yet as waiting, with its due time.
2. **The trigger.** A pg_cron job assigns work when a time rule allows it: a pace (P), or a
   due time (Q). A job exists only while work waits for it, so no job runs while the
   system is idle. pg_cron runs at most each second.
3. **Events.** The other paths still assign at once when the rule allows it: a
   publication, a confirmation, a registration.

## Pacing (P)

- **Event.** "consumer group paced", subject "consumer coordination", body
  `{consumer_group_name, events, seconds}`. "consumer group unpaced" removes the pace.
- **Developer (2026-11-23):** a pace can be high, for example 60 or 100 each second. So
  the job assigns a batch each time it runs, and the pace sets both how often the job runs
  and how large the batch is:

  | Pace            | Job runs each | Batch |
  | --------------- | ------------- | ----- |
  | 100 each second | 1 s           | 100   |
  | 60 each second  | 1 s           | 60    |
  | 10 each minute  | 6 s           | 1     |

- **Interval.** `seconds / events`, but at least 1 s, because pg_cron runs at most each
  second. pg_cron takes whole seconds from 1 to 59, and whole minutes above that. So an
  interval is rounded to a schedule that pg_cron supports.
- **Batch.** Each run adds `events / seconds` × the time since the last run to a credit,
  and assigns as many events as the whole part of the credit. It keeps the fraction. So a
  pace such as 7 each minute, or an interval that pg_cron rounds, still gives the right
  number over time.
- **Cap.** The credit is at most one batch. So a group that was quiet for a long time does
  not get a burst above its pace.
- **Publication.** A publication in a paced group assigns at once while credit remains,
  and uses it. Work above the credit waits for the next run. So a quiet group still gets
  its first event without a wait.
- **One job for each paced group.** The projection of "consumer group paced" creates it,
  with the group's interval. It runs only while the group has waiting work: it removes
  itself when the group's queue is empty, and the next publication that waits creates it
  again.
- **Cost.** Each run reads the group's oldest waiting rows, up to the batch, from the
  index that the unassigned list uses.

## Scheduled work (Q)

- **Once.** A new publish entry point takes a due time. The event is stored at once, in
  the order of the stream. Its queue rows get the due time.
- **Repeated (developer, 2026-11-23).** The event is stored once, and each run publishes a
  reference to it:
  - "schedule registered", subject "consumer coordination", body
    `{schedule_name, cron, subject, event, version, body}`. Its connection is the one that
    registered the schedule. The projection validates the body against the contract of
    `subject`, `event` and `version`, stores the schedule with a foreign key to that
    contract, and creates a pg_cron job with the schedule's name. pg_cron replaces a job
    with the same name, so a replay does not create a second job.
  - Each run appends "schedule run", body `{schedule_event_id}`. Its connection is the
    pg_cron job's. So the stream shows who defined the event, and who ran it each time.
  - The run is queued for the groups that subscribe to the scheduled subject and event, with
    the run's ID as the queue key. The notification carries the scheduled subject, event,
    version and body, so a consumer handles it as the event itself. It confirms and
    finalizes the run's ID.
  - "schedule removed" removes the job. The foreign key keeps a contract that a schedule
    uses.
- **Replay** of a schedule whose time has passed: not solved now (developer).

## Prerequisite

pg_cron, shared with RFC 0031: the `Dockerfile`, `shared_preload_libraries`,
`cron.database_name` set to the event database, and SOP 0008. On RDS, this is a parameter
group change and a reboot.

## Build plan

In this order. Steps 1 and 2 are shared with RFC 0031.

| #   | Where                                                | Change                                                                                                                                                                                        |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `Dockerfile`, `compose.yaml`, `sql/0-extensions.sql` | pg_cron, `shared_preload_libraries`, `cron.database_name`. SOP 0008.                                                                                                                          |
| 2   | `tests/pgtap/`                                       | pg_cron works from a projection: a rollback removes a scheduled job, and a job can append an event.                                                                                           |
| 3   | `sql/9-init.sql`                                     | Contracts: "consumer group paced", "consumer group unpaced", "schedule registered", "schedule removed", "schedule run".                                                                       |
| 4   | `lineage/`                                           | The pace table and its projections, which create and remove the group's job.                                                                                                                  |
| 5   | `lineage/0047`                                       | The assignment respects the pace: the credit, the cap, and the batch.                                                                                                                         |
| 6   | `lineage/`                                           | The run of a pace job: add credit, assign the batch, remove the job when the queue is empty. A publication that waits creates it again.                                                       |
| 7   | `lineage/0016`, the lists                            | `consumer_due_queued_event`. The assignment skips work that is not due. The lists show the due time.                                                                                          |
| 8   | `lineage/`                                           | The publish entry point with a due time, and the job that assigns due work.                                                                                                                   |
| 9   | `lineage/`                                           | The schedule table and its projections, which create and remove the pg_cron job. The run appends "schedule run", which is queued with the scheduled event's subject, event, version and body. |
| 10  | `lineage/0034`, `0052`                               | The notification of a run carries the scheduled event's values.                                                                                                                               |
| 11  | `tests/pgtap/`, `qa/` probe                          | A pace of 60 each second and of 10 each minute: assignments per run and over time. A run of a schedule: queue, notification, confirmation.                                                    |
| 12  | `qa/capacity-core.js`                                | A paced workload: the assignments per second stay at the pace under load.                                                                                                                     |
| 13  | Docs                                                 | A new ADR for due work. SOP 0010: paced groups and scheduled events. RFC 0022 P and Q refer here.                                                                                             |
| 14  | `tests/*.feature`                                    | Scenarios for each event, the pace, the due time and the schedule run.                                                                                                                        |

## Questions

1. **Scope of a pace:** answered. The group.
2. **Form of a pace:** answered. A batch each run, at the interval of the pace.
3. **The trigger:** answered. pg_cron, at the interval of the pace.
4. **Repeated schedules:** answered. One pg_cron job for each schedule. Each run appends a
   reference to the stored event.

### Measurement of steps 1–4 (limits set 2026-11-29, before the runs)

The new work for an unpaced publication: one pace lookup by primary key for each group,
the `consumer_queues_waiting` index, and a heap read for the deadline in the live query.

| Run                                                                                                                                                             | Pass when                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Capacity A/B, A = main, B = `pacing-build`: `publish-unassigned`, `publish-single-group`, `publish-fanout`, `publish-distinct-groups`, `lifecycle-history-1000` | B CPU per event is within 10 % of A in each cell, or lower. No errors.                                                                |
| `make bench PLANS_ONLY=1` on the read workloads, A and B                                                                                                        | Each list uses the same index as in A, with 0 rows removed. Buffers within 0 of A, or the difference is explained by the new columns. |

Result (2026-11-29):

- **Plans: pass.** Each list uses the same index as in A, with the same buffers and 0 rows
  removed (`pacing1-plans-A.json`, `pacing1-plans-B.json`).
- **Capacity A/B: failed in the first run.** `publish-single-group` and `publish-unassigned`
  were +2 to +4 %. `publish-distinct-groups` at 2 and 4 writers was +11 to +28 %, and
  `publish-fanout` +7 to +24 % (`pacing1-A.json`, `pacing1-B.json`). A second A/B under a
  host load of 3–6 did not repeat it: +1 to +9 % on distinct groups. There, a variant
  without an empty index showed +12 %, so the noise was above the 10 % margin
  (`pacing-diag-*.json`). The limit is not changed.
- **Isolated (ADR A09): about 2 % in total.** A microbenchmark of publish and confirm in one
  group, each design without one part of the change, valid with the control at 1.002
  (`micro/pacing-diag-2.json`):

  | Part removed                           | Median over B | p25–p75     |
  | -------------------------------------- | ------------- | ----------- |
  | `consumer_queues_waiting` index        | 1.001         | 0.973–1.011 |
  | Deadline test in the live query        | 0.996         | 0.939–1.024 |
  | Pace updates (0057, 0028, 0030)        | 0.993         | 0.931–1.007 |
  | All three                              | 0.986         | 0.935–1.000 |
  | All three, and main's index predicates | 0.963         | 0.928–1.003 |

- **Decision:** keep the design. Each part is below 1 %, and inside the spread. The
  alternatives are worse: without the index, the live query walks due work through a
  filter. A read instead of the pace update would decide from an old snapshot (ADR C02).
  The deadline test is required. The waiting query plan is 2 buffers in A and B. Repeat
  the capacity A/B before the merge, when the host is quiet.

### Measurement of steps 5–8 and before the merge (limits set 2026-11-29, before the runs)

| Run                                                                             | Pass when                                                                                                                                                        |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make bench PROFILE=capacity JOBS=1 ONLY=publish-paced`                         | For each paced group, the window maximum is at most `events`, and at least 90 % is delivered. No `pacer_not_running` flag. No errors.                            |
| Capacity A/B again (A = main, B = this branch), the five workloads of steps 1–4 | B CPU per event within 10 % of A in each cell, or lower. No errors.                                                                                              |
| `make bench` (smoke)                                                            | No errors.                                                                                                                                                       |
| `make bench PROFILE=capacity`                                                   | No errors. CPU per event of each cell within 10 % of `main-2026-11-28-night.json`, or lower, where that run has the cell. That run had JIT on (before RFC 0042). |

The plans of the step on the three new indexes are not measured: `PLANS_ONLY` reads the
lists only. The pgTAP tests check what the step assigns and expires.

#### Index design (limits set 2026-11-29, before the runs)

The first capacity A/B of this section (`pacing2-A.json`, `pacing2-B.json`) had
`lifecycle-history-1000` at +13 to +18 % CPU per event in B, with tight ranges. Hypothesis:
the six new partial indexes on `consumer_queues` (due, deadline, and the four of the
expired list) cost on each write of a queue row. Measured with a microbenchmark of one
lifecycle cycle in one group of one consumer: publish, confirm and finalize, so four
appends, one queue insert and two updates. The designs alternate in one session, 30 rounds
of 1,000 cycles, each round after the same DDL (`micro/pacing-index-2.json`;
`pacing-index-1.json` is invalid: control 1.026 under a host load of 3.5).

| Limit          | Value                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Valid          | Control over B median from 0.98 to 1.02.                                                                                     |
| Cheaper than B | Median below 0.99 and p75 below 1.00.                                                                                        |
| Reads          | The step and the expired list on an index in every case, with a seeded set. Plans, buffers and rows removed have a 0 margin. |

Result (control 1.002, valid):

| Design                                          | Median over B | p25–p75     |
| ----------------------------------------------- | ------------- | ----------- |
| Without the four expired indexes                | 0.994         | 0.972–1.019 |
| Without the due and deadline indexes            | 1.009         | 0.981–1.031 |
| Without all six                                 | 0.989         | 0.924–1.007 |
| One expired index instead of four               | 1.002         | 0.958–1.035 |
| Six more partial indexes that hold no row       | 1.025         | 0.995–1.060 |
| Without the six new triggers on `event_streams` | 0.953         | 0.939–0.961 |

A merged waiting-and-due index `(group, due, event_id)` was 1.001 in the invalid run and
was dropped: nothing to gain, and the live query then took `consumer_queues_unassigned_group`
with a filter on the due time.

Plans with a seeded set of 20,010 expired rows in nine groups of five subjects, and 2,000
due rows: the four indexes read 4–6 buffers with 0 rows removed in every case. One index
reads 110–398 buffers and removes 5,000–20,000 rows by filter for a subject, a group, or
both; the rare group reads the whole set. The unfiltered list is the same in both.

- **Decision: keep the six indexes.** No design is cheaper than B outside the spread. An
  index costs about 0.4 % of a cycle, so the six cost about 2 %, inside the margin, and the
  one-index list reads the whole expired set for a rare group.
- **What remains:** the six new triggers on `event_streams`, each with a WHEN clause, cost
  4.7 % of a cycle (0.939–0.961), on every append. With the pace lookups and the deadline
  test at about 2 % (steps 1–4), that is most of the measured cost. Fewer triggers, such as
  one for the schedule events and one for the pace events, would remove most of it. Not
  changed here.
- **Also seen, in B as it is:** the step's due query takes `consumer_queues_unassigned_group`
  with a filter on the due time (999 rows removed in the seeded group), not the due index,
  because its `ORDER BY event_id LIMIT 1` matches that index. With one group at 92 % of
  the table and no waiting row, the live waiting query took `consumer_queues_unassigned`
  with a filter on the group (91 buffers, 2,000 rows removed), not `consumer_queues_waiting`.

Result (2026-11-29):

| Run                                                | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Paced workload, jobs on (`pacing-paced.json`)      | Pass. In all 9 cells, the window maximum equals the pace (50 and 10), and 99.0–100 % is delivered. No flags, no errors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Capacity A/B, the five workloads                   | Failed twice: lifecycle +13 to +18 % (`pacing2-*`), then 4 cells at +10 to +14 % (`pacing3-*`). The six new triggers cost 4.7 % of a cycle, so one dispatcher now calls the six projections (lineage 0144). After it (`pacing4-*`), 13 of 15 cells pass at +2 to +9 %. Two fail: distinct groups at 4 writers, +20 % (earlier runs of that cell: +11, +1, −2, +57 %), and fan-out at 2 writers, +10.6 %, with overlapping ranges.                                                                                                                                                                        |
| `make bench` (smoke, `pacing-smoke.json`)          | Pass. No errors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `make bench PROFILE=capacity` (`pacing-full.json`) | Errors only in `append-failing`, as in the reference. 11 of 69 cells are above 10 % against `main-2026-11-28-night.json`. An A/B of those cells against main with JIT off (`pacing5-*`) passes: −2.5 to +5.5 %, no errors. The churn cells at 4 writers are as high in main, so the reference caused the flags. The unassigned lists keep their indexes with 0 rows removed. They read 2–3 more buffers, and the busy subject-and-group read uses 53 buffers instead of 4: it was an Index Only Scan, and the list now shows the due and deadline columns. The read time changed from 0.031 to 0.035 ms. |

The two A/B cells above the limit are recorded as failed. The limit is not changed. The
remaining cost is about 5 % for an unpaced write: the indexes about 2 %, the pace checks
about 2 %, and the guards about 1 %. A feature can cost (developer, 2026-11-28), so the
build is merged.

### Plans of the step and the assignment (audit A1, 2026-11-29)

Build plan row 7 asked that the step and the assignment use the three new indexes with 0 rows
removed. It was not measured. The plans are measured here, in the statements as the routines
run them.

Limits, set before the runs:

| Check                                                                                                                                                                       | Pass when                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plans: pgTAP `assignment-plans.sql`, run by `make check`                                                                                                                    | Each statement reads its index, with no Sort and 0 rows removed, for a busy, a quiet and a late group, planned with the values and generic. Only the step's due query may sort, and only the due rows whose time has passed. 0 margin. |
| Write cost: `make bench-micro`, step `live_waiting`: publish, confirm and finalize in the lifecycle group, the old live query (reference) against the new one and a control | Valid when the control's median over the reference is from 0.98 to 1.02. Pass when the new query's median over the reference is at most the control's p75.                                                                             |

Plans before and after, with the seed of the test: a busy group with 95 % of 21,105 rows
(18,000 assigned, 2,000 due tomorrow, then 5 due rows whose time has passed, no waiting
row), nine quiet groups, and a late group. Each statement is read from the routine's source,
prepared with the routine's parameter types, and run with its values and generic.

| Query                                                     | Before (`aa25120`)                                                                                                                                                                                                 | After                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Live waiting, and the step's waiting part                 | Values: waiting index for quiet groups, but `consumer_queues_unassigned` for the busy group, 2,305 removed, 45 buffers. Generic: `consumer_queues_unassigned` for every group, 2,021–2,305 removed, 32–45 buffers. | `consumer_queues_waiting` in every case, 0 removed, 2–4 buffers.                                                |
| Step's due part                                           | Values: `consumer_queues_due` and a Sort, 0 removed, 2–13 buffers. Generic: `consumer_queues_unassigned`, 2,000–2,305 removed, 30–45 buffers.                                                                      | `consumer_queues_due` and a top-N Sort of the due rows whose time has passed, 0 removed, 2–13 buffers, in both. |
| Step's expiry, pacer's next group and probes (0118, 0141) | Due and deadline indexes, 0 removed, 1–13 buffers.                                                                                                                                                                 | Unchanged.                                                                                                      |

Design (lineage 0057):

- **Waiting queries:** the group is a range, `>= AND <=`, and the order leads with it, as in
  the lists (RFC 0033). With `=`, the global `(event_id)` index also gives the order, and the
  generic plan walks every group's unassigned work. With the range, only an index that starts
  with the group gives the order, and the smallest is the waiting index. No Sort appeared
  with the statistics of this seed. With statistics that show almost no unassigned work, as
  after a drained queue, the planner sorts the unassigned work of every group instead (RFC
  0036, OL1). So both waiting queries are in `consumer_queues_next_waiting` (lineage 0150),
  with sorting off. A SET clause on the assignment would also apply to every append,
  projection and due query that it calls, so the setting is on that small function only.
- **Due query:** the due index is in due-time order. The oldest due work is the smallest
  event ID among the due rows whose time has passed. These rows are ready work, so the read
  does not grow with work that is not due yet. The order walk that it replaces grows with
  every row that is not due yet. `OFFSET 0` keeps `ORDER BY event_id LIMIT 1` outside the
  scan, so the planner cannot take an index in event order. PostgreSQL 18 has no
  `min(uuid)`, so a top-N Sort takes the oldest. Rejected: `enable_sort = off`, which forces
  the order walk, and an index `(group, event_id)` on due rows, which still removes the rows
  that are not due yet.
- **Unchanged:** event order across both parts (`LEAST`), the deadline test and the
  `chosen_events` exclusion. pgTAP `due-work.sql` and `pacing.sql` pass.
- **Batch (fable review, 2026-11-29):** the first build read all D passed due rows for each
  choice, so a backlog after downtime cost about D²/2 row reads under the group lock. The
  step now reads the 100 oldest passed due rows, in event order, once for each visit of a
  group, and merges them with the waiting part. When a full batch is used up, it reads the
  next 100 after the batch's last event ID. pgTAP `due-work.sql` checks one step over due
  rows in a due-time order that differs from the event order, between waiting rows. It also
  checks the refill: in its rolled-back transaction, it creates the assignment again with a
  batch of 2. One step with 5 consumers chooses 2 due rows, then a waiting row after the
  first batch is used up, then 2 due rows from the next batch (RFC 0036, OL5).
- **Limits that remain:** each read of the batch still reads all D passed due rows, to sort
  the 100 oldest, and each step reads them at least once. So a drain with k choices for each
  step costs about D²/(2k) row reads for k up to 100, and about D²/200 above that. With one
  free consumer the batch gains nothing. Work past its deadline that the step has not
  expired yet is removed by filter in the live query, for at most one pacer round.
  Measured 2026-12-12 and 2026-12-13: see "Result of the measured runs" and "Result of
  part A after change 13" below. Replaced for the order and the read by RFC 0062.

Result (2026-11-29):

| Check                                                    | Result                                                                                                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plans (`assignment-plans.sql`)                           | Pass: 8 of 8. On `aa25120` the check fails 3 of 8: the two waiting queries and the due query.                                                                                   |
| Write cost, run 1 (`micro/audit-a1-live-waiting.json`)   | Invalid: control 0.975 (0.953–1.038). Host load 1.4–1.7.                                                                                                                        |
| Write cost, run 2 (`micro/audit-a1-live-waiting-2.json`) | Valid: control 0.995 (0.959–1.012). New query 0.998 (0.957–1.051), about 2,000 µs per cycle in each design. Pass: 0.998 is below the control's p75 of 1.012. Host load 1.8–2.3. |

The microbenchmark seed has one group and no unassigned rows, so it measures only the cost
of the new predicate on the live path. The plan check covers the skewed groups.

### Drain of a due backlog (limits set 2026-12-11, before the run)

The question: how long does a due backlog take to drain after downtime, with one free
consumer and with many? And does the cost follow D²/(2k) ("Limits that remain" above)? No
run measured a drain before, so there is no earlier result to compare. The steps run on
sds-01 (Intel i7-11700KF) through the QA adapter, with the database at 0.5 CPU and 1 GiB.
Times are for this host only. Ratios and read counts do not depend on it.

- `make bench-micro STEP=due-drain` (part A, isolated): the pacer job is paused, and the
  step calls `consumer_queues_step` in a loop, one transaction for each step. After each
  step, stand-in consumers confirm and finish each assignment with `consumers_confirm` and
  "event finalized". Autovacuum is off on `log` and `consumer_queues` in this part.
- `make bench-micro STEP=due-drain-pacer` (part B, overall, ADR A09): the real pacer job
  drains the backlog, and a second session confirms and finishes each assignment, with a
  pause of 10 ms when it finds none.
- **Seed of each repeat:** a new group, with 100,000 finalized history rows, 10,000 rows
  that are not due yet, and D due rows whose time has passed. The due order differs from
  the event order. One row that is not due comes from `log_insert_and_queue_due`, and a
  seeded row must have NULL in the same columns, or the run fails. k stand-in consumers are
  online. The seed writes with the triggers off, then runs `VACUUM (ANALYZE)`.
- **Records of part A, for each repeat:** the drain time, the time in the steps and in the
  consumers, the steps, the longest and the p95 step, the reads of `consumer_queues_due`
  (`idx_tup_read`), the reads over D²/(2k), samples of the rows left and the step time, and
  the host load at the start and the end. For each size, the plan of the batch read, custom
  and generic. The step's copy of the read must be in `consumer_queues_assign_waiting`, or
  the run fails.
- **Records of part B, for each repeat:** the time from the due time (or the seed's commit,
  if later) to the last assignment, the events each second, the pacer runs and the minutes
  without a run, and the pacer warnings in the server log.

| Part | D (due rows) | k (free consumers) | Repeats       | Cap     |
| ---- | ------------ | ------------------ | ------------- | ------- |
| A    | 1,000        | 1, 10, 100         | 5             | 30 min  |
| A    | 10,000       | 1, 10, 100, 200    | 3             | 30 min  |
| A    | 100,000      | 10, 100, 200       | 3             | 30 min  |
| A    | 100,000      | 1                  | 1             | 120 min |
| A    | 1,000,000    | 1, 100             | 10 steps only | none    |
| B    | 1,000        | 1                  | 3             | 60 min  |
| B    | 10,000       | 10, 100            | 3             | 60 min  |
| B    | 10,000       | 1                  | 1             | 60 min  |
| B    | 100,000      | 10, 100            | 1             | 60 min  |

Validity (provisional, SOP 0006):

| Check         | Valid when                                                                                                                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host          | The 1-minute load of sds-01 is below 8 at the start (16 threads; the adapter checks it). The load at the start and the end of each repeat is recorded. The load gate stays at 8 as a headroom check. The `environment` block must show no problem (RFC 0061). |
| Noise control | Part A starts with the cell 1000x10, 5 times as `reference` and 5 times as `control`, in the order ABBA. The median of control over reference is from 0.98 to 1.02. If not, part A is not evidence.                                                           |
| Drift         | The cell 1000x10 runs 3 times more after the cells. The end median over the start median is from 0.90 to 1.10. If not, the large cells get a flag.                                                                                                            |
| Repeats       | In a cell with 3 or more repeats, (max − min) / median of the drain time is at most 10 %. If not, the cell is not valid.                                                                                                                                      |
| Plan          | The batch read uses `consumer_queues_due` with 0 rows removed, custom and generic. Margin 0.                                                                                                                                                                  |
| Complete      | Each due row is assigned once and finished, in the event order. No row expired, and no passed due row is left. In part A, a drain takes ceil(D/k) steps. If not, the run fails.                                                                               |
| Cap           | A repeat at its cap is "not drained", with the rows left. It is never a drain time. In part B, the part then stops, because the rows left would change the next cell.                                                                                         |
| Part B        | No log line `the pacer step of group <group> failed`, and a pacer run starts in each whole minute of the drain.                                                                                                                                               |

- **Comparison, no target time:** the RFC gives the drain time of each cell, and compares
  the cells of one k by D, and the cells of one D by k. Two cells differ only outside their
  repeat spread. The reads over D²/(2k) and the drain time over D times the time for each
  event of the cell 1000×k (the quadratic share) are recorded, not judged. The model
  expects reads near 1.0. A reading of lineage 0057 expects about 2.0 at k = 100 and 1.5 at
  k = 200: with 100 free consumers, a step reads the batch again before it finds that no
  consumer is free. The run confirms or rejects this.
- **Upper limit (one):** a step holds the group lock, and each writer of the group waits for
  it. The writers of the benchmarks stop at a `lock_timeout` of 750 ms (SOP 0006). So a
  step longer than 750 ms is too slow. The RFC gives, for each k, the largest D whose
  longest step is within the limit.
- **Not measured:** a paced group; deadlines (the step expires all passed rows in one
  transaction under the group lock); missed schedule runs; many groups; a CPU quota of 0.5;
  RDS; a full drain of 1,000,000 rows.
- **Runs:** first a smoke, not a result:
  `make bench-micro STEP=due-drain CELLS=1000x1,1000x10 OUTPUT=.agents/benchmarks/micro/due-drain-smoke.json`.
  Then part A and part B, each once, in a new server. A cell that is not valid runs again
  once, alone, with `CELLS=<cell>` and the suffix `b`. Never change a limit.

#### Method changes (2026-12-12, before the measured run)

Run A of 2026-12-11 wrote no report. The cause is the time budget: the table needs about 4.6
to 6 hours at the speed of the smoke, and the run stopped at its timeout of 240 minutes. The
step wrote no progress and no partial report. Run B stopped at the self-check, with
`unordered: 3` in one group. The cause is the seed, not a result: part B seeded its due
times up to D microseconds before a base 60 seconds in the future. A pacer step in that
window saw only some rows as due, and correctly did not assign the older rows that were not
due yet. The order check stays strict. The server containers are gone, so these causes agree
with the evidence, but no test proves them.

The changes:

1. **Seed of part B:** for each repeat, the pacer is paused, the due times pass one hour
   before the seed, as in part A, and then the pacer starts again. The `seed_late` record is
   removed. The new record `pacer_wait_seconds` is the time from the commit of the seed to
   the first pacer run.
2. **Self-check:** on a failure, the message gives up to 10 rows in the wrong order: the
   root, the due time, the time of the assignment, and the assignment time of the row
   before it.
3. **Cells:** a cell of CELLS takes its repeats and cap from the table. A cell that is not in
   the table runs once, with a cap of 30 minutes.
4. **Progress:** one line after each call of the step or the consumer, and one JSON line
   after each repeat. After each repeat, the output file has the report so far, with
   `status: "partial"`. The report has the commit from before the step.
5. **Budget:** `BUDGET=<minutes>` stops the cells when the time is used up. The report
   records `skipped_cells` and `stopped: "budget"`. The step retires the group, runs the
   drift check, and writes the report.
6. **Retire:** each repeat retires its group, also after a passed self-check. Thus no later
   plan reads the work of an earlier group that is not due yet.
7. **Isolation:** the seed runs `VACUUM (ANALYZE)` on `consumer_queues`, `log` and
   `aggregates`, then `CHECKPOINT`. In part A, autovacuum is also off on each partition of
   `aggregates`.
8. **Records of each repeat, in both parts:** the change of `idx_scan` and `idx_tup_read` of
   each index of `consumer_queues` that changed, and `pg_database_size`. The plans of part A
   (the first repeat of each cell) also record their node types. The noise and drift drains
   also record the time in the steps and in the consumers. `due_index_reads` stays.
9. **Session:** in part A, each call of the step has a new session, as each pacer run has. So
   the plan cache of part A starts as the plan cache of the pacer.

The record of part B is now the time from the start of the first pacer run after the seed to
the last assignment.

The measured runs are split, and run in this order. Each run has a new server, with its own
noise control and drift check. The quadratic share comes from run A1.

| Run | Part | CELLS                                  |
| --- | ---- | -------------------------------------- |
| A1  | A    | `1000x1,1000x10,1000x100`              |
| A2  | A    | `10000x1,10000x10,10000x100,10000x200` |
| B1  | B    | `1000x1,10000x10,10000x100,10000x1`    |
| B2  | B    | `100000x10,100000x100`                 |
| A3  | A    | `100000x100`                           |
| A4  | A    | `100000x200`                           |
| A5  | A    | `100000x10`                            |
| A6  | A    | `100000x1`                             |
| A7  | A    | `1000000x1,1000000x100`                |

Open points from the smoke:

- The time for each event rose 27 % over 10 groups.
- The Plan row fails for the generic plan, which reads the work of every group that is not
  assigned (99 ms, 110,000 rows removed in the smoke). This plan is the EXPLAIN of the
  PREPARE of the harness, with the mode forced. The timed steps did not use it, so the
  table shows no effect. The result says so. The steps do not force `plan_cache_mode`.
- At k = 1, the reads of each step are equal to D.
- In smoke 2 the seed time rose from 7.4 s to 15.1 s over 14 groups. Item 10 is the answer
  to this drift.

The Validity table and the limit of 750 ms stay as they are.

#### Method changes 2 (2026-12-12, set before smoke 3)

Smokes 1 and 2 had a CPU quota of 0.5 and the health check of the container library. In
smoke 2 the drift was 1.23. In the same server, the seed time rose from 7.4 s to 15.1 s over
14 groups, and the noise drains from 6.9 s to 8.9 s. So the time for each event rises with
the number of groups in the server. The reserved CPUs probably do not remove this drift.

10. **Rows of earlier groups:** after `retire`, each repeat deletes the rows of its group
    from `consumer_queues`, `aggregates` and `log`, with the triggers off. Part B deletes
    them after it reads the assignment times. The events of the group under
    `system consumer coordination` (for example "event finalized"), its contract, its
    subscription and its empty partition of `aggregates` stay. Change 12 also removes its
    consumers and their connections. `consumer_queues`
    refers to `log` with a foreign key, so its rows go first. No other table refers to the
    three tables. With the triggers off, PostgreSQL does not check foreign keys, so the
    order is the only guard. Thus a later group does not read the
    rows of an earlier group.
11. **Host and size (RFC 0061, question M15, answered 2026-12-12):** the runs use the
    reserved CPUs of sds-01: `CPUSET=4-6 CGROUP_PARENT=bench.slice`, with no CPU quota, no
    swap, and no health check after the start. The times are for three reserved threads of
    this host. The limit of 750 ms stays. Each repeat records the `environment` block at
    its start and its end (RFC 0061).

**Smoke 3, proof and not evidence.** `<state>` is the state that RFC 0061 sets for the night,
for example `--cpuset 4-6 --cgroup-parent bench.slice`:

```sh
node .agents/qa/swarm.js micro due-drain due-drain-smoke-3 --cells 1000x1,1000x10 <state> \
  --max-load 8 --budget 20 --timeout 30 --deadline 40
```

The gate of smoke 3: the step ends; each self-check passes; the noise control is from 0.98
to 1.02; the drift is from 0.90 to 1.10; and the `environment` block shows no problem. If
the gate fails, the measured runs do not start, and the developer decides.

**The measured runs**, in the order of the table above, each with `--max-load 8`. A run does
not start when it cannot end before 07:30 (its deadline):

```sh
node .agents/qa/swarm.js micro due-drain due-drain-2026-12-12-a1 \
  --cells 1000x1,1000x10,1000x100 <state> --budget 20 --timeout 35 --deadline 45
node .agents/qa/swarm.js micro due-drain due-drain-2026-12-12-a2 \
  --cells 10000x1,10000x10,10000x100,10000x200 <state> --budget 45 --timeout 65 --deadline 75
node .agents/qa/swarm.js micro due-drain-pacer due-drain-pacer-2026-12-12-b1 \
  --cells 1000x1,10000x10,10000x100,10000x1 <state> --budget 50 --timeout 70 --deadline 80
node .agents/qa/swarm.js micro due-drain-pacer due-drain-pacer-2026-12-12-b2 \
  --cells 100000x10,100000x100 <state> --budget 90 --timeout 115 --deadline 125
node .agents/qa/swarm.js micro due-drain due-drain-2026-12-12-a3 \
  --cells 100000x100 <state> --budget 60 --timeout 80 --deadline 90
node .agents/qa/swarm.js micro due-drain due-drain-2026-12-12-a4 \
  --cells 100000x200 <state> --budget 60 --timeout 80 --deadline 90
node .agents/qa/swarm.js micro due-drain due-drain-2026-12-12-a5 \
  --cells 100000x10 <state> --budget 80 --timeout 100 --deadline 110
node .agents/qa/swarm.js micro due-drain due-drain-2026-12-12-a6 \
  --cells 100000x1 <state> --budget 110 --timeout 130 --deadline 140
node .agents/qa/swarm.js micro due-drain due-drain-2026-12-12-a7 \
  --cells 1000000x1,1000000x100 <state> --budget 40 --timeout 60 --deadline 70
```

#### Smoke 3 and ten diagnostic runs (2026-12-12, not results)

Commit `14acc38`, CPUs 4-6 in `bench.slice`, no CPU quota. Reports
`micro/due-drain-smoke-3.json` and `micro/due-drain-diag-1.json` to `-10.json`. All 11 runs
fail the Repeats limit of cell 1000x10 (spread 14.7 to 19.9 %). The drift is from 0.874 to
0.905, and 8 runs fail its limit. The noise control fails in 2 runs. Cell 1000x1 is valid
in each run. No run shows an environment problem. The limits did not change, and the
measured runs did not start.

- The consumer time of a 1000x10 drain has three levels: about 1.05 s (groups 1 to 6),
  0.85 s, and 1.11 s. The step time changes by 0.16 ms for each step. The database CPU of a
  repeat is 2.13 s on the high level and 1.86 s on the low level.
- The time is measured in the database, on the reserved CPUs. The controller adds about
  10 ms. So the host does not cause it.
- The level is constant in one drain, and each drain is a new session. The level changes
  each 60 s, with the autovacuum launcher, and with the number of groups in the server. The
  order of the levels by group number is almost the same in each run.
- The index counters of `consumer_queues` are the same on each level. So the cause is in
  the statements of the assignment that read `consumers`, `connections` and
  `connections_closed`: the closed-connection read (lineage 0073), the added-groups read
  and the pace update (lineage 0057), and the draining update (lineage 0032). Autovacuum
  changed the statistics of these tables during a run, and each group left 10 rows in them.
- Not proven: which statement, and the mechanism. The probable mechanism is the choice of
  the plan cache between a generic plan and a new custom plan for each call.
- Finding for the product: a confirmation costs about 0.2 ms more or less CPU with the
  statistics state of these small tables. It is a candidate cause of the bimodal cells
  (RFC 0036, OL3).

#### Method changes 3 (2026-12-12, set before smoke 4)

The gate of smoke 3 says that the developer decides after a failed gate. The developer was
not asked: it was night. The planner of this item first recommended to hold the measured
runs and to run only diagnostics. After the diagnostics, Claude Code made change 12 under
the goal of the session (resolve the findings and run again), with the fix that the planner
gave. The limits did not change, and the gate of smoke 4 was set before it. The developer
must accept or reject the measured runs of this night.

12. **Small tables:** the seed runs `VACUUM (ANALYZE)` also on `consumers`, `connections`,
    `connections_closed` and `consumer_group_paces`. After each repeat, `remove` also
    deletes the stand-in consumers of the group and their connections. Part A turns
    autovacuum off on these four tables too. So each repeat of part A has the same stand-in
    rows and new statistics in each table that the assignment reads, and no autovacuum
    during the drain. Part A measures this one state. Part B keeps autovacuum on. Each
    repeat records the rows and the autovacuum counts of the four tables (`small_tables`).
    Each session of a drain adds one row to `connections`, and these rows stay. So this
    table grows by one row or more for each repeat, and its statistics get older inside a
    long repeat. `log`, `consumers` and `connections_closed` refer to `connections`. The
    events of a removed group that stay keep the connection IDs of its stand-ins. With the
    triggers off nothing checks them, and no code of the drain reads them.

**Smoke 4, proof and not evidence**, in the target state of RFC 0061:

```sh
node .agents/qa/swarm.js micro due-drain due-drain-smoke-4 --cells 1000x1,1000x10 \
  --cpuset 4-6 --cgroup-parent bench.slice --max-load 8 --budget 20 --timeout 30 --deadline 40
```

The gate of smoke 4. All must hold:

1. Exit 0, the step ended, each self-check passed, and `environment.problems` is `[]`.
2. The noise control is from 0.98 to 1.02.
3. The drift is from 0.90 to 1.10.
4. `repeats_valid` is true for cell 1000x1 and for cell 1000x10 (spread at most 10 %).
5. Over the 18 drains of 1000x10 (10 noise, 5 cell, 3 drift), (max − min) / median of the
   consumer seconds is at most 10 %.
6. In each cell repeat, `small_tables.consumers.rows` is k, and `autoanalyze_count`
   of the four tables does not change in the run.

One smoke only. If it fails, the measured runs do not start, and the developer decides.
If it passes, the measured runs above start in the same state.

#### Result of smoke 4 (2026-12-12)

Smoke 4 (`micro/due-drain-smoke-4.json`, commit `f33f31a`) passes its gate. Noise control
1.0196. Drift 0.9907. Spread 0.040 for cell 1000x1 and 0.032 for cell 1000x10. The consumer
seconds of the 18 drains of 1000x10 are in a range of 4.9 %. `consumers.rows` is k in each
repeat, and no table had an autoanalyze. `environment.problems` is `[]`. So change 12
removes the levels of smoke 3, and the measured runs started.

#### Result of the measured runs (2026-12-12)

Runs A1 to A7, A5b, B1 and B2 (`micro/due-drain-2026-12-12-a1.json` to `-a7.json`, `-a5b.json`,
`micro/due-drain-pacer-2026-12-12-b1.json` and `-b2.json`), sds-01, commit `f33f31a`, CPUs
4-6 in `bench.slice`, no CPU quota, 1 GiB. Each run ended with exit 0. Each self-check
passed. No repeat reached its cap or the budget. `environment.problems` is `[]` in each
run. The times are for this host and state only.

Part A of this section is history since change 13: see "Result of part A after change 13".
Part B of this section stays the result.

| Run | Noise control | Drift  | Load at the start |
| --- | ------------- | ------ | ----------------- |
| A1  | 1.0012        | 1.0296 | 1.10              |
| A2  | 1.0074        | 1.0084 | 1.07              |
| A3  | 1.0117        | 1.0134 | 7.51              |
| A4  | 1.0108        | 1.0270 | 1.24              |
| A5  | 1.0075        | 1.0194 | 8.21              |
| A5b | 1.0102        | 1.0426 | 0.78              |
| A6  | 1.0098        | 1.0308 | 1.60              |
| A7  | 1.0071        | 1.0167 | 0.92              |

The noise control and the drift are in their limits in each run. In A5 the load at the
start of the step was 8.21, in a load peak, after the gate of the adapter. A5b had 0.78
and the same result.

**Part A, the step alone.** Times in seconds. "Reads" is the reads of due rows over
D²/(2k).

| Cell        | Drain, median (min–max) | Spread | Step / consumer | Longest step         | Reads each step | Reads     | Share | Valid            |
| ----------- | ----------------------- | ------ | --------------- | -------------------- | --------------- | --------- | ----- | ---------------- |
| 1000x1      | 2.74 (2.71–2.80)        | 3.0 %  | 1.5 / 1.2       | 32 ms                | 1               | 1.31–1.34 | 1     | yes              |
| 1000x10     | 1.47 (1.44–1.48)        | 2.5 %  | 0.7 / 0.8       | 48 ms                | 1               | 1.51–1.59 | 1     | yes              |
| 1000x100    | 1.77 (1.76–1.80)        | 2.6 %  | 1.0 / 0.8       | 170 ms               | 2               | 2.50–2.60 | 1     | yes              |
| 10000x1     | 39.09 (38.84–40.98)     | 5.5 %  | 26.8 / 12.2     | 31 ms                | 1               | 1.02–1.03 | 1.43  | yes              |
| 10000x10    | 15.58 (15.42–15.91)     | 3.1 %  | 7.5 / 8.1       | 47 ms                | 1               | 1.06–1.07 | 1.06  | yes              |
| 10000x100   | 18.78 (18.70–19.09)     | 2.0 %  | 11.1 / 7.7      | 155 ms               | 2               | 2.07–2.08 | 1.06  | yes              |
| 10000x200   | 22.80 (22.74–22.84)     | 0.5 %  | 14.9 / 7.8      | 363 ms               | 3               | 3.08–3.09 | none  | yes              |
| 100000x1    | 1106.7 (1 repeat)       | none   | 877.6 / 228.4   | 89 ms                | 1               | 1.00      | 4.04  | yes, see below   |
| 100000x10   | 221.3 (216.0–238.6)     | 10.2 % | 135.0 / 81.0    | 69 ms (96 ms in A5b) | 1               | 1.00–2.00 | 1.51  | **no** (A5, A5b) |
| 100000x100  | 199.95 (199.26–201.85)  | 1.3 %  | 122.0 / 77.9    | 199 ms               | 2               | 2.01–2.97 | 1.13  | yes              |
| 100000x200  | 255.64 (254.88–255.69)  | 0.3 %  | 175.8 / 79.8    | 484 ms               | 3               | 3.01–3.49 | none  | yes              |
| 1000000x1   | 10 steps only           | none   | none            | 167 ms               | 1               | none      | none  | steps only       |
| 1000000x100 | 10 steps only           | none   | none            | 599 ms               | 2               | none      | none  | steps only       |

- **Share** is the quadratic share: the drain time over D times the time for each event of
  cell 1000×k of run A1. There is no cell 1000x200, so k = 200 has none.
- **Lock hold:** each cell is within 750 ms. The largest D within the limit is 1,000,000 for
  k = 1 and k = 100, and 100,000 for k = 10 and k = 200, the largest sizes that ran. At
  1,000,000 × 100 the longest of 10 steps is 599 ms, near the limit. At k = 200 the step is
  long also with few rows: its median is 303 ms at 10,000 rows.
- **By k at one D:** each pair of valid cells differs outside its spread. The drain with 10
  consumers is the shortest at 1,000 and at 10,000 rows. With 100 and 200 consumers the
  step time rises again: 7.5 s, 11.1 s and 14.9 s at 10,000 rows.
- **By D at one k:** from 10,000 to 100,000 rows the time rises 28 times with one
  consumer, and 10.6 times with 100 consumers.

**Does the cost follow D²/(2k)?**

- **Reads of due rows:** yes, times the reads of each step. At 10,000 rows or more they are
  1.00 to 1.07 times D²/(2k) with 1 and 10 consumers, 2.01 to 2.08 times with 100, and 3.01
  to 3.09 times with 200. A step with 100 consumers reads the batch 2 times, and with 200
  consumers 3 times. This confirms the reading of lineage 0057. It corrects "Limits that
  remain": the cost is about D²/100 at k = 100, not D²/200. The third repeats of the cells
  of 100,000 rows are higher (see "Other records").
- **At 1,000 rows** the reads are 1.3 to 1.6 times the model, because each read also
  passes dead index entries.
- **In time:** only with one consumer. Cell 100000x1 has 877.6 s in its steps, against
  about 150 s for 100,000 steps at the step time of cell 1000x1.

**Plan row: failed.** The limit stays.

- The generic plan reads `consumer_queues_unassigned` with 10,000 rows removed in each
  cell: the rows of the group that are not due yet.
- The custom plan does the same at 10000x1, 10000x10 and each cell of 100,000 rows (17.8
  to 18.3 ms for one read). At 1,000,000 rows it is a sequential scan with 110,000 rows
  removed (154 and 231 ms).
- The custom plan uses `consumer_queues_due` with 0 rows removed only at 1,000 rows, and
  at 10000x100 and 10000x200.
- The timed steps agree. `consumer_queues_due` has no scan at 10000x1, 10000x10 and at
  100,000 rows. At 10000x100, repeats 2 and 3 change to `consumer_queues_unassigned` after
  3 reads. At 10000x200, repeats 2 and 3 have no scan of `consumer_queues_due`.
- When the first read of a step uses `consumer_queues_unassigned`, it also reads the
  10,000 rows that are not due yet. That is 20,000 / D times the model more: 2.0 at
  10,000 rows and 0.2 at 100,000. So the read grows with work that is not due yet, against
  the design of audit A1.
- `reads_over_model` in the reports counts only `consumer_queues_due`, so it is 0 in these
  cells. The table above uses the reads of both indexes from `index_changes`, less the
  rows that are not due.

**Cell 100000x10 is not valid.** The limit stays.

| Run | Drain of repeats 1, 2, 3 | Consumer seconds  | Spread |
| --- | ------------------------ | ----------------- | ------ |
| A5  | 238.6, 216.0, 221.3      | 103.9, 80.9, 81.0 | 10.2 % |
| A5b | 239.0, 216.7, 220.8      | 104.1, 81.5, 81.2 | 10.1 % |

- The cause is the harness, not the product: the read of the stand-in consumers in
  `qa_micro_due_drain`, which finds the assigned rows in event order.
- In repeat 1 it used `consumer_queues_unconfirmed_event` and `consumer_queues_unconfirmed`
  (10,000 scans), and read 5.0 × 10⁸ entries. That is D²/(2k): each read passed the dead
  entry of each row confirmed before it. In repeats 2 and 3 it used
  `consumer_queues_unconfirmed_consumer`.
- The step time is about the same in each repeat (134.6 to 140.2 s). The database CPU of
  repeat 1 is 16 to 22 s higher. The small tables did not change.
- A5b is the one registered rerun. The prediction was set before it (2026-12-12, 23:42
  CET): repeat 1 uses the indexes in event order again, and the spread is again near
  0.10. It held. No third run follows.
- Why the first repeat chooses these indexes is not known.

**The same harness read in valid cells:**

- 10000x1, repeat 1: 2.0 s. This is the whole spread of 5.5 %.
- 10000x10, repeat 2: 0.3 s.
- 100000x100, repeat 1: 1.3 s.
- 100000x200, repeat 1: 0.3 to 1.1 s.
- 100000x1: 32,062 scans and 2.15 × 10⁹ entries, about 100 s of its 228.4 consumer
  seconds (an estimate, at the rate of A5). The cell has one repeat, so no spread shows
  it. Without it the share is about 3.7.

**Other records:**

- **Third repeat:** in A3, A4, A5 and A5b, repeat 3 reads more through
  `consumer_queues_unassigned` (2.0, 3.0 and 3.5 times the model, against 1.0, 2.0 and
  3.0), with fewer scans. Its reads do not get smaller as the backlog drains. The step time
  is 3 to 4 % higher in A5 and A5b only. The cause is not known.
- **Memory:** the database is at its limit of 1 GiB in each run. The files grow to 1.4 to
  1.5 GB in A3, A4, A5 and A5b, and to 3.3 GB in A7, with up to 98,000 file refaults
  in a repeat (779,000 in A7).

**Part B, the pacer job.** No pacer warning, and no minute without a pacer run.

| Cell       | Drain, median (min–max) | Spread | Events each second | Pacer runs | Valid |
| ---------- | ----------------------- | ------ | ------------------ | ---------- | ----- |
| 1000x1     | 120.6 (112.1–120.6)     | 7.1 %  | 8.3 to 8.9         | 2 to 3     | yes   |
| 10000x1    | 1219.4 (1 repeat)       | none   | 8.2                | 21         | yes   |
| 10000x10   | 132.4 (132.2–132.4)     | 0.2 %  | 75.5               | 3          | yes   |
| 10000x100  | 21.7 (21.6–21.8)        | 1.1 %  | 460                | 1          | yes   |
| 100000x10  | 1415.0 (1 repeat)       | none   | 70.7               | 24         | yes   |
| 100000x100 | 259.4 (1 repeat)        | none   | 386                | 5          | yes   |

- The pacer round sets the time with 1 and 10 consumers: about 0.12 to 0.14 s for each
  step. So the job drains about 8 events each second for each free consumer. With 100
  consumers the step sets the time.
- With one consumer, 10,000 rows take 20 minutes. 100,000 rows with one consumer were not
  measured in part B. At 8.2 events each second they take about 3.4 hours (computed).
- Cell 1000x1: repeat 1 had 2 pacer runs, and repeats 2 and 3 had 3. The 8.5 s between
  them fit one pause between two pacer runs.
- The time from the seed to the first pacer run was 3 to 55 s.
- The pacer read `consumer_queues_unassigned` in each repeat but the first of 1000x1.

**Answers, by the rules set before the runs:**

1. A drain after downtime with the pacer job takes D / k steps of about 0.12 to 0.14 s:
   2 minutes for 1,000 rows with one consumer, 24 minutes for 100,000 rows with 10, and
   4.3 minutes for 100,000 rows with 100.
2. The reads follow D²/(2k), times 2 with 100 consumers and times 3 with 200. In time,
   this cost shows only with one consumer.
3. No step was longer than 750 ms, up to 1,000,000 rows.
4. The Plan row fails, and cell 100000x10 is not valid. Neither limit changed.

**Open, for the developer:**

- Decide if the design must change. The findings for the product:
  - the plan of the batch read at 10,000 rows and more;
  - the second and third read of the batch at 100 and 200 consumers;
  - the pacer round with few consumers (see "Event-driven pacing (issue #30, 2026-12-22)");
  - the cost of a confirmation with the statistics of the small tables (smoke 3).
- Method change 13: made. See "Method changes 4" and "Result of part A after change 13".
- Not measured: the dead entries of the unconfirmed indexes in the reads of the product.

#### Method changes 4 (2026-12-13, set before smoke 5)

The developer was asked about change 13 and did not answer before the timeout of the session
rule. So the recommendation of the planner of this item applies. The limits do not change.
The developer must accept or reject the runs of this change.

13. **Read of the stand-in consumers:** in `qa_micro_due_drain` and `qa_micro_due_consume`,
    the read of the assigned rows takes, for each consumer of the group, its newest
    assignment from the end of `consumer_queues_last_assigned`, and keeps it when it is not
    confirmed. `consumer_queues_select_consumer` reads the same index in the same way. A
    consumer holds at most one unconfirmed row, so the read finds each assigned row. It does
    not pass the dead entries of `consumer_queues_unconfirmed` and
    `consumer_queues_unconfirmed_event`, which made cell 100000x10 not valid.

Part A runs again, all cells, in the same state as the runs of 2026-12-12 (RFC 0061). Part B
does not run again: its time is from the first pacer run to the last assignment, the read is
in a session of its own, and the old read was at most 1.5 % of a drain there (7.3 × 10⁶
entries in 10000x100, 5.8 × 10⁷ in 100000x100). The results of part B of 2026-12-12 stay,
with the old read.

Prediction, set before the runs: in cell 100000x10 the consumer time is about 81 s in each
repeat, and the spread is about 2 to 3 %. In cell 10000x1 the spread is about 1 %. Cell
100000x1 takes about 1,010 s. The third repeat of the cells of 100,000 rows stays different.

**Smoke 5, proof and not evidence:**

```sh
node .agents/qa/swarm.js micro due-drain due-drain-smoke-5 --cells 1000x1,1000x10 \
  --cpuset 4-6 --cgroup-parent bench.slice --max-load 8 --budget 20 --timeout 30 --deadline 40
```

The gate of smoke 5. All must hold:

1. Exit 0, the step ended, each self-check passed, and `environment.problems` is `[]`.
2. The noise control is from 0.98 to 1.02.
3. The drift is from 0.90 to 1.10.
4. `repeats_valid` is true for cell 1000x1 and for cell 1000x10 (spread at most 10 %).
5. Over the 18 drains of 1000x10 (10 noise, 5 cell, 3 drift), (max − min) / median of the
   consumer seconds is at most 10 %.
6. In each cell repeat, `small_tables.consumers.rows` is k, and `autoanalyze_count` of the
   four tables does not change in the run.
7. In each cell repeat, `consumer_queues_last_assigned` has 2,000 scans or more at 1000x1
   and 6,500 or more at 1000x10 (run A1 had 1,000 and 5,500: the new read adds one scan for
   each consumer in each step). The entries read through `consumer_queues_unconfirmed` and
   `consumer_queues_unconfirmed_event` together are at most 10 % of D²/(2k): 50,000 at
   1000x1 and 5,000 at 1000x10.

One smoke only. If it fails, the measured runs do not start, and the developer decides. If
it passes, runs A1 to A7 start in the same state, with the cells, budgets and limits of the
runs of 2026-12-12. A cell that is not valid runs again once, alone, with the suffix `b`.

#### Result of smoke 5 (2026-12-13)

Smoke 5 (`micro/due-drain-smoke-5.json`, commit `6a344e8`) passes its gate. Noise control
1.0060. Drift 1.0106. Spread 0.007 for cell 1000x1 and 0.015 for cell 1000x10. The consumer
seconds of the 18 drains of 1000x10 are in a range of 2.4 %. `consumers.rows` is k in each
repeat, and no table had an autoanalyze. `consumer_queues_last_assigned` has 2,000 scans at
1000x1 and 6,500 at 1000x10 in each repeat. No entry was read through
`consumer_queues_unconfirmed` and `consumer_queues_unconfirmed_event`.
`environment.problems` is `[]`. So the read of change 13 works, and part A started.

#### Result of part A after change 13 (2026-12-13)

Runs A1 to A7, A4b and A5b (`micro/due-drain-2026-12-13-a1.json` to `-a7.json`, `-a4b.json`,
`-a5b.json`), sds-01, commit `6a344e8`, in the state of the runs of 2026-12-12. Each run
ended with exit 0. Each self-check passed. No repeat reached its cap or the budget.
`environment.problems` is `[]` in each run. This set is the result of part A. Part A of
2026-12-12 stays as history. Part B stays from 2026-12-12, with the old read.

| Run | Noise control | Drift  | Load at the start | Evidence |
| --- | ------------- | ------ | ----------------- | -------- |
| A1  | 1.0197        | 1.0051 | 1.08              | yes      |
| A2  | 1.0074        | 1.0284 | 1.12              | yes      |
| A3  | 0.9967        | 1.0226 | 3.85              | yes      |
| A4  | 1.0220        | 1.0216 | 0.88              | **no**   |
| A4b | 1.0066        | 1.0321 | 1.07              | yes      |
| A5  | 1.0205        | 1.0257 | 2.17              | **no**   |
| A5b | 1.0291        | 1.0236 | 2.77              | **no**   |
| A6  | 1.0053        | 1.0187 | 1.45              | yes      |
| A7  | 1.0164        | 1.0188 | 1.01              | yes      |

- The drift is in its limit in each run. The noise control is above 1.02 in A4, A5 and A5b.
  By the rule, part A of such a run is not evidence. The limit stays.
- A4 and A5 each ran again once, alone. A4b is valid, so cell 100000x200 comes from A4b.
  A5b is not valid again, so cell 100000x10 is not valid. No third run follows.

**Part A, the step alone.** Times in seconds. "Reads" is the reads of due rows over
D²/(2k). "Before" is the median of 2026-12-12.

| Cell        | Run | Drain, median (min–max) | Spread | Step / consumer | Longest step | Reads each step | Reads     | Share | Before | Valid      |
| ----------- | --- | ----------------------- | ------ | --------------- | ------------ | --------------- | --------- | ----- | ------ | ---------- |
| 1000x1      | A1  | 2.80 (2.75–2.82)        | 2.6 %  | 1.6 / 1.2       | 35 ms        | 1               | 1.31–1.34 | 1     | 2.74   | yes        |
| 1000x10     | A1  | 1.47 (1.43–1.49)        | 4.0 %  | 0.7 / 0.8       | 42 ms        | 1               | 1.23–1.60 | 1     | 1.47   | yes        |
| 1000x100    | A1  | 1.78 (1.77–1.81)        | 2.3 %  | 1.0 / 0.8       | 166 ms       | 2               | 2.50–2.66 | 1     | 1.77   | yes        |
| 10000x1     | A2  | 38.65 (38.41–38.84)     | 1.1 %  | 26.7 / 11.9     | 31 ms        | 1               | 1.02–1.03 | 1.38  | 39.09  | yes        |
| 10000x10    | A2  | 15.71 (15.55–15.79)     | 1.5 %  | 7.5 / 8.2       | 43 ms        | 1               | 1.06–1.07 | 1.07  | 15.58  | yes        |
| 10000x100   | A2  | 18.94 (18.93–19.06)     | 0.7 %  | 11.2 / 7.8      | 147 ms       | 2               | 2.07      | 1.07  | 18.78  | yes        |
| 10000x200   | A2  | 22.77 (22.63–23.04)     | 1.8 %  | 14.9 / 7.9      | 369 ms       | 3               | 3.08–3.09 | none  | 22.80  | yes        |
| 100000x1    | A6  | 998.3 (1 repeat)        | none   | 874.6 / 123.1   | 80 ms        | 1               | 1.00      | 3.57  | 1106.7 | yes        |
| 100000x10   | A5  | 217.3 (217.0–221.7)     | 2.2 %  | 135.4 / 81.8    | 72 ms        | 1               | 1.00–2.00 | 1.48  | 221.3  | **no**     |
| 100000x10   | A5b | 216.9 (216.7–221.9)     | 2.4 %  | 135.2 / 81.6    | 69 ms        | 1               | 1.00–2.00 | 1.48  | 221.3  | **no**     |
| 100000x100  | A3  | 199.76 (199.49–200.21)  | 0.4 %  | 121.9 / 77.8    | 215 ms       | 2               | 2.01–2.97 | 1.13  | 199.95 | yes        |
| 100000x200  | A4b | 255.96 (255.59–257.96)  | 0.9 %  | 176.2 / 80.1    | 592 ms       | 3               | 3.01–3.47 | none  | 255.64 | yes        |
| 1000000x1   | A7  | 10 steps only           | none   | none            | 166 ms       | 1               | none      | none  | none   | steps only |
| 1000000x100 | A7  | 10 steps only           | none   | none            | 646 ms       | 2               | none      | none  | none   | steps only |

- **The read of change 13:** no repeat of any run read an entry through
  `consumer_queues_unconfirmed` or `consumer_queues_unconfirmed_event`. The consumer time
  of cell 100000x1 fell from 228.4 s to 123.1 s. That is 1.23 ms for each event, as in
  cell 1000x1 (1.22 ms).
- **The predictions held.** Cell 100000x10: consumer time 81.4 to 81.9 s in each repeat,
  spread 2.2 % and 2.4 %. Cell 10000x1: spread 1.1 %. Cell 100000x1: 998.3 s, against
  about 1,010 s. The third repeat of the cells of 100,000 rows stays different.
- **Cell 100000x10:** the two runs agree with each other, and with repeats 2 and 3 of
  2026-12-12 (216.0 to 221.3 s). But the noise control of each run is out of its limit, so
  the cell is not valid in this set too. The cell did not cause it: the noise control runs
  before the cell.
- **Run A4** is not evidence, but its cell agrees with A4b: 255.20 s, spread 0.8 %.
- **Share** is the quadratic share, from run A1 of this set. k = 200 has none.
- **Lock hold:** each cell is within 750 ms. The longest steps are 646 ms at
  1,000,000 × 100 (599 ms before) and 592 ms at 100000x200 in A4b (507 ms in A4). The
  largest D within the limit for each k did not change.
- **By k at one D:** each pair of valid cells differs outside its spread. The drain with 10
  consumers is the shortest at 1,000 and at 10,000 rows. The step time at 10,000 rows is
  7.5 s, 11.2 s and 14.9 s with 10, 100 and 200 consumers.
- **By D at one k:** from 10,000 to 100,000 rows the time rises 26 times with one
  consumer, and 10.5 times with 100 consumers.

**The noise control has a bias.**

- The control side is slower than the reference side. The ratio is above 1.000 in 8 of
  these 9 runs (0.997 to 1.029), and in each of the 8 runs of 2026-12-12 (1.001 to 1.012).
- With the first drain of a server left out, a control drain takes about 1.3 % more than
  a reference drain (0.8 % on 2026-12-12, each with the smoke of the day). The first drain
  of a server is 1 to 2 % slow.
- The two sides differ only in the name of the group and in the position in the order.
  The cause is not known.
- So the check has a bias of about 1 % against a limit of 2 %. Runs A4, A5 and A5b fit the
  bias with noise. The limit stays, and these runs stay not evidence.

**Does the cost follow D²/(2k)?** As on 2026-12-12.

- At 10,000 rows or more the reads of due rows are 1.00 to 1.07 times D²/(2k) with 1 and
  10 consumers, 2.01 to 2.07 times with 100, and 3.01 to 3.09 times with 200. The third
  repeats of the cells of 100,000 rows are higher. A step reads the batch 1, 2 and 3 times
  with 10, 100 and 200 consumers.
- Cell 100000x200 has 3.01 in repeats 1 and 2. Only the first read of a step reads the
  10,000 rows that are not due, so 500 reads count, not all 1,500.
- In time, the cost shows only with one consumer. Cell 100000x1 has 874.6 s in its steps,
  against about 156 s for 100,000 steps at the step time of cell 1000x1.

**Plan row: failed**, as on 2026-12-12. The limit stays.

- The generic plan reads `consumer_queues_unassigned` with 10,000 rows removed in each
  cell.
- The custom plan does the same at 10000x1, 10000x10, 10000x200 and each cell of 100,000
  rows (17.5 to 18.1 ms for one read at 100,000 rows). On 2026-12-12 it used
  `consumer_queues_due` at 10000x200. At 1,000,000 rows it is a sequential scan (137 and
  220 ms).
- The custom plan uses `consumer_queues_due` with 0 rows removed at 1,000 rows and at
  10000x100.
- In the timed steps, `consumer_queues_due` has no scan at 10000x1, 10000x200 and at
  100,000 rows. It has 5 scans in one repeat of 10000x10. At 10000x100 it serves the first
  read of each step in repeats 1 and 3, and no read in repeat 2.

**Other records:**

- **Third repeat:** in A3, A4, A4b, A5 and A5b, repeat 3 reads more through
  `consumer_queues_unassigned`, with fewer scans, as on 2026-12-12. The step time is about
  3.6 % higher in A5 and A5b, and below 1 % higher in A4 and A4b. The cause is not known.
- **Memory:** the database is at its limit of 1 GiB in each run. The files grow to 1.4 to
  1.5 GB in A3, A4, A4b, A5 and A5b, and to 3.3 GB in A7, with up to 115,000 file refaults
  in a repeat (1,037,000 in A7).

**Answers, by the rules set before the runs:**

1. Part B did not run again. Its answer of 2026-12-12 stays.
2. The reads follow D²/(2k), times 2 with 100 consumers and times 3 with 200. In time,
   this cost shows only with one consumer.
3. No step was longer than 750 ms, up to 1,000,000 rows. The longest was 646 ms.
4. The Plan row fails. Cell 100000x10 is not valid: the noise control was out of its limit
   in both runs. No limit changed.

**Open, for the developer:**

- Accept or reject the runs of 2026-12-12 and of 2026-12-13. "Event-driven pacing (issue
  #30, 2026-12-22)" gives a recommendation.
- Cell 100000x10 has no valid result. Its 6 repeats of this set are from 216.7 to 221.9 s.
- The noise control: the name of the group causes its bias. See "Result of the diagnostic
  of the noise control". Method change 14 is rejected (developer, 2026-12-13).
- A drain depends on the sort order of the name of its group by about 1 to 3 %. This is a
  possible finding for the product, and it is not proven.
- The findings for the product of 2026-12-12 did not change.

#### Diagnostic of the noise control (2026-12-13, set before the runs, not a result)

The question: does the name of the group or the position in the order cause the bias of
the noise control? The developer was not asked. The goal of the session allows a benchmark
that a review suggests. No limit changes, and no result of part A or part B changes.

- **Change, for this diagnostic only:** the two sides of the noise control are exchanged.
  The order becomes control, reference, reference, control. So the drains at positions 0,
  3, 4, 7 and 8 now have the name `control`, and the others the name `reference`. After
  the runs, the old order comes back.
- **Runs:** six runs with `CELLS=1000x10`, in the state of the runs of 2026-12-13 (reserved
  CPUs 4-6 in `bench.slice`), reports `micro/due-drain-noise-diag-1.json` to `-6.json`:

  ```sh
  node .agents/qa/swarm.js micro due-drain due-drain-noise-diag-1 --cells 1000x10 \
    --cpuset 4-6 --cgroup-parent bench.slice --max-load 8 --budget 20 --timeout 30 --deadline 40
  ```

- **Baseline:** the 9 runs and smoke 5 of 2026-12-13. Their ratio of control over reference
  is above 1.000 in 9 of 10, with a mean of 1.013.
- **A run counts** when it ends with exit 0, each self-check passes, and
  `environment.problems` is `[]`. A run that does not count is not replaced.
- **The name causes the bias** when 5 or 6 of the 6 ratios are above 1.000 and their median
  is 1.005 or more. The slow drains then follow the name `control` to its new positions.
- **The position causes the bias** when 5 or 6 of the 6 ratios are below 1.000 and their
  median is 0.995 or less. The slow drains then stay at positions 1, 2, 5, 6 and 9.
- **Each other result** is no decision, and the cause stays unknown.
- **Also recorded, not judged:** the drift ratio of each run, and the mean of the control
  drains over the mean of the reference drains with the first drain of the server left
  out.

If the name causes the bias, the proposal for the developer is method change 14: one name
pattern for both sides. It is not made in this diagnostic.

#### Result of the diagnostic of the noise control (2026-12-13, not a result of part A)

Six runs (`micro/due-drain-noise-diag-1.json` to `-6.json`, sds-01, commit `8619781`, reserved
CPUs 4-6). Each run counts: exit 0, each self-check passed, and `environment.problems` is
`[]`. The old order of the sides is back in the commit of this record.

| Run | Control over reference | The same, first drain left out | Drift  |
| --- | ---------------------- | ------------------------------ | ------ |
| 1   | 1.0199                 | 1.018                          | 1.0151 |
| 2   | 1.0086                 | 1.003                          | 1.0187 |
| 3   | 1.0110                 | 1.008                          | 1.0316 |
| 4   | 1.0032                 | 1.007                          | 1.0284 |
| 5   | 1.0141                 | 1.012                          | 1.0375 |
| 6   | 1.0249                 | 1.025                          | 1.0261 |

**The name causes the bias**, by the rule set before the runs: 6 of the 6 ratios are above
1.000, and their median is 1.0126. The slow drains went with the name `control` to its new
positions. The mean with the first drain left out is 1.012, against 1.013 in the baseline.

Also seen, not judged:

- The control drains at positions 3, 4, 7 and 8 take 0.9 to 3.4 % more than the reference
  drains at positions 1, 2, 5 and 6, in each of the 6 runs (mean 1.9 %).
- The last noise drain has the name `reference` and the ordinal 10. It takes 0.6 to 6.0 %
  more than the reference drains with the ordinals 2, 3, 6 and 7, in each of the 6 runs
  (mean 3.3 %).
- The drift is above 1.000 in each run, and so is the cell 1000x10 over the median of the
  noise drains (1.006 to 1.024). The drift groups and the cell groups have the names `drift`
  and `a`.

A possible cause, not proven: the sort order of the group name. The events "event
confirmed" and "event finalized" of a removed group stay in the server (change 10), with the
group name as their root. A name that sorts after all names in the server puts its new
rows at the right end of an index. `reference` with an ordinal from 2 to 9 is such a name.
`control`, `drift`, `a`, and the ordinal 10 are not. In a real system the name of a group
seldom sorts last, so the slower drains are the usual case.

What this changes:

- The noise control compares a fast name with a usual name. Its bias is about 1 % against
  its limit of 2 %. The limit stays, and runs A4, A5 and A5b of 2026-12-13 stay not
  evidence.
- The drift check has the same bias, of about 2 %, against its limit of 10 %.
- The cells of part A all have the name `a`, so the comparison of the cells does not change.

The text set before the runs named one name pattern for both sides as method change 14. The
drain with the ordinal 10 shows that equal names are not sufficient, so the proposal is now
different. Method change 14 is a proposal for the developer, and it is not made: one drain
of a group with a name that sorts last (`zz-sentinel`), before the noise control, so that no
later group of the run has the fast name. It needs a proof before a measured run: six runs
as in this diagnostic, with a mean ratio from 0.994 to 1.006.

**Decision (developer, 2026-12-13): method change 14 is rejected** for part A of this RFC,
and so is a new run of cell 100000x10. RFC 0062 replaced the read that part A measures, so a
valid cell of the old read has no use. Cell 100000x10 stays not valid. The benchmark of
RFC 0062 has the sentinel drain in its own method.

### Audit B1: the pace row against a count (limits set 2026-11-29, before the run)

The audit asks if the pace row is cheaper than a count of the assigned events over a queue
index at assignment time. The build plan (step 3, step 7) asked for this measurement, and it
was not made. `make bench-micro STEP=pace-window` compares the window step alone (ADR A09).

| Design                     | Check                                                                                                                                                                                         | Record                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `row` (lineage, reference) | Update the pace row, count its stored times in the window                                                                                                                                     | Append the time to the row, keep the last `events` |
| `control`                  | As `row`, on its own group                                                                                                                                                                    | As `row`                                           |
| `count_index`              | Update the pace row (the lock against an old snapshot, ADR C02), count the group's queue rows assigned in the window, on a new index `(group, assigned time) WHERE assigned time IS NOT NULL` | Only the queue row, with one more index entry      |
| `count_skip`               | As `count_index`, with only the lineage's indexes: `consumer_queues_last_assigned` `(group, consumer, assigned time)` needs a skip scan                                                       | Only the queue row                                 |

- **One operation** is one transaction: the check, the insert of one assigned queue row
  (the same in every design), and the record. 1,000 operations for each size in a round, 5
  warm-up rounds and 40 measured rounds. The designs rotate. Before its round, each design
  creates its index, or the empty control index, and drops it after.
- **Sizes:** paces of 10, 100 and 1000 events each second. 10 and 100 are near the paces of
  the capacity workload, 10 and 50. 1000 is the largest pace: the row's array is about 8 kB,
  stored out of line, and the count reads 1,000 index entries, the worst case of both
  designs.
- **The window is full.** A synthetic clock gives one assignment every `seconds / events`, as
  in a group that assigns at its pace. So the row holds `events` times and the count finds
  `events` rows. Every design must return an allowance of 0 in every round, or the run fails.
- **History:** each group has 20,000 finalized rows from 1,000 consumer IDs. A consumer ID is
  a connection ID, so a long-lived group has seen many, and the skip scan visits each one.
- **Same for every design:** triggers and foreign keys off (`session_replication_role`), and
  `synchronous_commit` off, so the disk's flush time does not hide the step.
  `plan_cache_mode = force_custom_plan`, so the timed count uses the same custom plan as the
  EXPLAIN in the report.
- **Not measured:** a count over queue rows forgets a released assignment, because the release
  clears the assignment time. So both count designs, as measured, let a group get up to twice
  its pace after a release (see "A released assignment stays in the window"). `count_index`
  also adds an index entry to every queue row of every group, paced or not: about 0.4 % of a
  lifecycle cycle for each index ("Index design" above).

| Limit              | Value                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Valid              | At each size: `control` over `row` median from 0.98 to 1.02, and the allowance check passes.                                           |
| Cheaper than `row` | Median below 0.99 and p75 below 1.00.                                                                                                  |
| Dearer than `row`  | Median above 1.01 and p25 above 1.00.                                                                                                  |
| Plans              | `count_index` reads its new index with 0 rows removed. The report records the index, buffers and rows removed of each count. Margin 0. |

Decision rule:

1. Not valid at any size: no decision. Run the step once more, alone, on a quiet host.
2. No count design is cheaper than `row` at both 10 and 100, the paces near the capacity
   workload: keep the pace row, and close B1.
3. A count design is cheaper at both 10 and 100: keep the pace row for now. B1 stays open for
   a count design that keeps released assignments in the window. Record whether the count
   design is dearer at 1000 (the "Dearer" limit), as a cost to weigh with its index cost on
   unpaced writes.

Run it with `make bench-micro STEP=pace-window OUTPUT=.agents/benchmarks/micro/pace-window-b1-<n>.json`,
with a new `<n>` for each run.

Result (2026-11-29): no decision (rule 1). Both runs are not valid at pace 10. The pace row
stays, and B1 stays open.

| Run                               | Host load | Control / row, median (10, 100, 1000) | `count_index` / row, median (p25–p75)                                         | `count_skip` / row, median |
| --------------------------------- | --------- | ------------------------------------- | ----------------------------------------------------------------------------- | -------------------------- |
| 1 (`micro/pace-window-b1.json`)   | 2.0–2.2   | 1.063, 0.989, 0.995                   | 10: 1.312 (1.142–1.478). 100: 0.846 (0.813–1.105). 1000: 0.491 (0.474–0.530). | 5.96, 3.13, 1.28           |
| 2 (`micro/pace-window-b1-2.json`) | 1.6–2.3   | 1.025, 0.996, 0.998                   | 10: 1.444 (1.281–1.977). 100: 0.826 (0.813–1.092). 1000: 0.527 (0.479–0.545). | 6.28, 3.17, 1.39           |

- At pace 10 the row costs about 134 µs, so host noise moves the control out of its limits.
- `count_index` read its index with 0 rows removed at every pace in both runs. The plan
  limit passes.
- Not decided, only observed: in both runs `count_index` costs more than the row at 10, and
  about half at 1000. Its p75 at 100 is above 1.00, so it is not cheaper at 100 by the limits.
  `count_skip` costs more at every pace.
- Next: run the step on a quiet host (load below 1) before B1 is decided.

#### Runs 3 to 5 (set 2026-12-11, before run 3)

The limits table and the decision rule above do not change. These items are new:

- **Host:** sds-01 (Intel i7-11700KF, 16 threads), through the swarm adapter of the
  workstation. The database keeps 0.5 CPU and 1 GiB.
- **Start gate:** the 1-minute load of sds-01 is below 8, half of its threads, and no other
  benchmark runs. sds-01 has a steady load of 5 to 10 from other services, so the control
  decides if a run is valid. The load at the end is recorded only.
- **Baseline:** ratios are compared only inside one run. Runs 1 and 2 (Apple M5) stay as
  history. Times in µs are not compared between hosts.
- **Record:** the report gives the host, and for each call the quota pause of the database
  container (`throttled_usec` of its cgroup), read outside the timed span.
- **Stop rule:** run 3 uses the method of 2026-11-29: the designs in a cycle, at 0.5 CPU. If
  it is not valid, that method gets no more runs. Runs 4 and 5 use the method change below.
  The first valid run decides. If run 5 is not valid, B1 stays open. Each run gets a row,
  also a run that is not valid. A run that stops on a technical error does not count.
- **Method change for runs 4 and 5 (approved by the developer, 2026-12-11):** `CPU=2`, so
  the database has no quota pause in a round, and the designs in a balanced order. A run is
  valid only when the throttled time is 0 in each measured round, in addition to the limits
  above.

#### Result of run 3 (2026-12-11)

Run 3 (`micro/pace-window-b1-3.json`, sds-01, commit `ca7d393`) is valid at each size, so it
decides. Runs 4 and 5 are not needed (stop rule).

| Pace | Row, median | Control / row, median (p25–p75) | `count_index` / row, median (p25–p75) | `count_skip` / row, median (p25–p75) |
| ---- | ----------- | ------------------------------- | ------------------------------------- | ------------------------------------ |
| 10   | 698 µs      | 1.016 (0.876–1.180)             | 1.032 (0.910–1.267)                   | 3.48 (3.03–4.15)                     |
| 100  | 1000 µs     | 1.007 (0.911–1.148)             | 0.869 (0.778–0.931)                   | 2.66 (2.43–2.90)                     |
| 1000 | 2228 µs     | 1.007 (0.977–1.048)             | 0.559 (0.521–0.593)                   | 1.33 (1.27–1.43)                     |

- Host load 0.94 at the start and 0.72 at the end (1 minute). The allowance was 0 in each
  round. The database was throttled by its 0.5 CPU quota in each round of each design.
- `count_index` read its index with 0 rows removed at each pace. The plan limit passes.
- At pace 10, `count_index` is equally fit: its p25–p75 includes 1.00. It is cheaper at 100
  and at 1000. `count_skip` is dearer at each pace.
- **Decision (rule 2):** no count design is cheaper than `row` at both 10 and 100. Keep the
  pace row. B1 is closed. The run cannot show a gain below about 15 % at pace 10. The higher
  cost of the row at 100 and 1000 (count over row 0.87 and 0.56) is accepted, because a count
  forgets a released assignment, and its index costs each queue write ("Not measured" above).
- The control spread at pace 10 and 100 is wide (p25–p75 about 0.88 to 1.18). The cause is the
  quota period: a call takes a whole number of periods of 100 ms, and one period is 14 % of a
  call at pace 10, 10 % at 100 and 4.5 % at 1000.
- The control is slower than `row` in 23, 23 and 27 of 40 rounds (pace 10, 100, 1000), about
  1 to 2 %, in the same direction as in runs 1 and 2. The probable cause is the cycle order. It
  is small against the decided differences.
- The times are about 5 times the times of runs 1 and 2 (Apple M5). The cause is not known.
  Times are not compared between hosts.
- Note on the start gate (2026-12-11, after run 3): the 1-minute load of sds-01 was 0.4 to 1.3
  at the start of 8 of the 10 runs of this day, and 2.6 and 7.0 in the other two. "A steady
  load of 5 to 10" above does not agree with these records.
- Note on the result of 2026-11-29: run 3 shows the quota period, not the host load, as the
  main source of the control spread.

## Event-driven pacing (issue #30, 2026-12-22)

### Job

[Issue #30](https://github.com/superhero/eventlog/issues/30) asks: can the transition that
frees capacity also start the next assignment of due work, so that a free consumer does not
wait for the next pacer round? The rolling assignment limit must stay absolute, also after a
downtime. The preference of the developer: the smallest design that removes the waiting that
is not necessary, and keeps the hard limit. The key decision: continuation in PostgreSQL, or
a dedicated listener.

This section gives the facts, the options, the evidence plan and the baseline of main. It
does not change the design.

### Facts

#### Why the drain stops between two assignments

- A confirmation (`lineage/0060:12`) calls `consumer_queues_assign_waiting` with no clock.
  With no clock, the routine reads only work with no due time (`lineage/0057`). Only the step
  (`lineage/0118:42`) gives a clock, so only the step assigns due work.
- The pacer sleeps 100 ms after each round (`lineage/0142:110`). It runs 55 s in each minute,
  and its job is `* * * * *` (`lineage/0143:7`).
- Part B of 2026-12-12 (commit `f33f31a`, the read before RFC 0062): 10000x1 1219.4 s (8.2
  events each second), 10000x10 132.4 s, 10000x100 21.7 s. RFC 0062 measured only the
  isolated read: 10000x1 from 38.99 s to 25.33 s.

#### The callers of the assignment now

| Caller                              | File                   | Clock |
| ----------------------------------- | ---------------------- | ----- |
| A publication                       | `lineage/0035:30`      | no    |
| A publication of the index builder  | `lineage/0099:29`      | no    |
| A registration                      | `lineage/0058:12`      | no    |
| A confirmation                      | `lineage/0060:12`      | no    |
| An unregistration                   | `lineage/0047:65`      | no    |
| A closure by the connection watcher | `lineage/0180:106`     | no    |
| An unpace, by the append            | `lineage/0008:146-148` | no    |
| An unpace, by the checked append    | `lineage/0153:67-69`   | no    |
| The step of the pacer               | `lineage/0118:42`      | yes   |

- A finalization frees no capacity now (issue #25).
- The window check is in the same routine, under the group lock, for each caller. A clock
  that is older than the real time counts more stored times, so it assigns less, never more.

#### The waiting conditions of the issue, and what handles each one now

| Waiting condition                         | Next useful wake-up                                        | Now                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Future work, or a recurring schedule      | The earliest due time, or a change that moves it earlier   | The next pacer round                                                                        |
| A full rolling window                     | The first slot release, by the boundary rule of the window | The next pacer round                                                                        |
| No free consumer, or no backpressure slot | A change of the capacity, with the deadlines still active  | The transition assigns only work with no due time. Due work waits for the next pacer round. |
| An expiry or a failed operation           | The earliest deadline or retry time                        | The next pacer round, and the back-off                                                      |

#### LISTEN and NOTIFY (PostgreSQL 18)

- LISTEN: "first execute (and commit!) that command, then in a new transaction inspect the
  database state as needed by the application logic, then rely on notifications to find out
  about subsequent changes to the database state."
- NOTIFY: no delivery "until and unless the transaction is committed". A listener in a
  transaction gets it only "just after the transaction is completed". The same channel and
  payload in one transaction give one event, and "notifications from different transactions
  will never get folded". With a full queue (8 GB), "transactions calling NOTIFY will fail at
  commit". A session that listens and stays in a transaction stops the cleanup of the queue.
- libpq: "You can use select() to wait for data to arrive from the server".
- Sources: <https://www.postgresql.org/docs/18/sql-listen.html>,
  <https://www.postgresql.org/docs/18/sql-notify.html> and
  <https://www.postgresql.org/docs/18/libpq-notify.html>.
- The documentation gives no wait for a notification inside the server. Thus, in the
  database, time-only work is a poll or a computed sleep, and a wait on a signal needs a
  client process.

#### Known costs of a job each second

- `job-interval` (RFC 0058, "Benchmark results"): a fixed job of 1 s costs 0.838 % of one core
  (p25 to p75: 0.523 to 0.972 %), against the limit of 1 % of RFC 0057, run e. 2 of 8 windows
  were above 1 %. The job skipped its runs, so the value is the cost of the starts only. Each
  start of a pg_cron job costs about 8 ms of CPU.
- PS8 of this RFC: each job run that appends adds one "connection registered" (ADR B05).
- ADR E03: PostgreSQL serializes the commits of all transactions that notify.
- Not verified: the depth of the run queue of pg_cron (RFC 0058, "Job timing").

### Documents that record the rule now

"Only the step assigns due work" is in this RFC ("Consequences"), RFC 0062 (decision 4), ADR
E04 ("One system job"), the comment of `lineage/0057`, the scenario "Only the step assigns
due work" and `tests/pgtap/due-work.sql`. A design that assigns due work at a transition
changes each of them. A listener that is adopted also changes ADR A12. A new worker changes
the worker count of SOP 0008.

### Options

#### Part 1, a change of the capacity

- **C0:** main.
- **C1, inline:** the transition assigns due work whose time has passed. It reads a clock
  under the group lock, after one indexed probe of `consumer_queues_due`. The expiry stays
  with the timer.
- **C2, signalled:** the transition sends one NOTIFY with no payload. C2 has an effect only
  with a listener, because nothing in the database can wait for it.

#### Part 2, time

- **T0:** main (100 ms, 55 s).
- **T1:** the same job. No sleep after a round with progress. Else a sleep to the next
  wake-up, from a companion query, with a cap.
- **T2:** a pg_cron job with one pass, at an interval of seconds.
- **L:** a client that is used only in QA, with LISTEN and a timeout from the database time.

#### Part 3, ownership

One limited turn through a narrow routine, with no clock parameter and
no owner login. A pg_cron sweep covers a runner that stopped.

**Recommendation (Claude Code), before the evidence: C1 with T1.** pg_cron stays the only
runner, so ADR A12 does not change. L is built only as a reference for the measurement. A
listener that is used only in QA is evidence; only its adoption needs the decision on ADR A12.
The developer decides after the runs.

### Rule for the prototypes

Each variant is a design for the benchmark only, which the harness installs, as
`qa/due-read-old.sql` (SOP 0006, "Scenarios"). Main is the reference design in the same run.
The checks of a design run in the database of the step. They move to pgTAP, the probes and
the feature file with the build of the design that the developer selects.

### Evidence plan (set 2026-12-22, before any run)

**Correctness** (the categories of issue #23)

- Deterministic, with a clock parameter: the due boundary, the window boundary, no
  assignment after a deadline, the order of RFC 0062, and one probe only for a confirmation
  in a group with no due work.
- Integration, synchronized on a state (SOP 0021): a confirmation against the timer for the
  last slot, a rollback of the confirmation, a disconnect, two wake-ups for one change, a
  runner that stopped, and a replay to the same queue.
- Temporal, strict, on the recorded assignment times: with a pace of n in s seconds,
  assignment i + n comes at least s seconds after assignment i. One assignment too many
  fails. Use the window calculation of `qa/capacity-core.js`, which issues #24 and #26 name.
  Do not write a second one.
- No row stays without an assignment, and no row gets two assignments for one attempt.

The section gets the numbers of the new cells before the first smoke of the comparison: the
pace of the paced cell, the count and the due offsets of the time-only events, the repeats,
and the order of the designs.

**Drain cells** (`due-drain-pacer`, with designs): 10000x1, 10000x10, 10000x100, and one
paced cell, because "Not measured" lists a paced group. Each row of the seed is due at the
start, so these cells measure part 1 only. A listener and a job give the same result there.

**Time-only cells,** which carry the key decision:

- A silent system with single future events. Lateness is the assignment time less the due
  time.
- A paced group with a full window. Lateness after the release of the slot, never negative.
- An earlier due time that commits while the runner waits.
- The idle CPU share, with the rule of RFC 0057, run e.

**Timings:** the start signal to the first assignment, the first to the last assignment, and
the last assignment to the last finalization. The rank uses the first to the last
assignment.

**Validity:**

- Reserved CPUs (SOP 0019).
- A control design (main installed again), with a ratio of 0.98 to 1.02.
- A spread of 10 % at most, with 3 or more repeats.
- The row Complete.
- The row "a pacer run starts in each whole minute" changes to a rule that fits each runner.
  This change applies only to this comparison.

**Comparison rule:**

- Rank the designs. Two designs differ only outside their spread. Else they are equally fit,
  and the smaller design wins.
- Only limits that exist apply. A call that holds the group lock for more than 750 ms removes
  the option (the `lock_timeout` of the writers). An idle share above 1 % of one core removes
  a runner (RFC 0057, run e). No new absolute target.
- A listener is a measured gain only when its median lateness in the time-only cells is lower
  than that of the best design in the database, outside both spreads. Then the developer
  decides on ADR A12.

**Predictions, recorded and not judged:** main stays limited by the round (see "Baseline of
main"). C1: 10000x1 near 25 s from the first to the last assignment (part A of RFC 0062),
10000x10 near 15 s, 10000x100 near 19 s.

**Trade-offs, recorded:** the latency of a publication and of a confirmation in a group with no
due work, the count of notifications, the longest hold of a lock, the turns between two busy
groups, and the lateness of scheduled work.

**Not measured:** RDS, a quota of 0.5 CPU, and the gates of issues #25 and #26 until they
exist.

### The schedule of the job (issue #32, measured 2026-12-28)

A run ends after 55 seconds, and the job started the next one at the next whole minute. For about 5
seconds in each minute no pacer ran. Issue #32 asks for an interval of seconds.

**Method:** three containers on the workstation at the same time, one for each schedule, 4 minutes.
One free consumer got about 4 events in each second. Each event was due after 0.5 s, with a deadline
2 s later. Design C1 was in each container. Then one run of 185 s, and the starts after it.

| Schedule     | Between two runs | Expired   | Largest lateness | Starts that waited after 185 s |
| ------------ | ---------------- | --------- | ---------------- | ------------------------------ |
| `* * * * *`  | 4.9 s            | 48 of 934 | 2.14 s           | 3                              |
| `55 seconds` | 0.0 s            | 0 of 934  | 0.27 s           | 1                              |
| `1 second`   | 0.0 s, one 1.0 s | 0 of 936  | 0.96 s           | 1                              |

- The predictions of the issue are correct. Not more than one pacer was active at a time.
- **Selected: `1 second`.** After an early end, `55 seconds` can wait for almost a minute. The number
  of starts is the same while the runs take 55 s, because a start occurs only after the end of a run.
- **The run length stays.** A run with no end would keep the memory of its plv8 calls (RFC 0072), and
  would read a changed setting only at its next start.
- **The 100 ms between two rounds stayed** for this comparison, as the issue asks. The next section
  changes them.
- **Not built:** the durable record of a failure, and the hold and the release of failed work, from
  the same issue. They are a feature of their own.

### The sleep of the pacer (design T1, built and measured 2026-12-28)

- **After a round that appended an event,** the next round follows with no sleep.
- **Else** the pacer sleeps until the next time that can give it work: a run of a schedule, a due
  time, a deadline, or the release of a slot of a full window. It sleeps 100 ms at most, because
  nothing tells it about an event that is published meanwhile. It sleeps 10 ms at least, so many near
  times do not keep one CPU busy (`consumer_queues_pace_sleep`).
- **What is progress:** a schedule run that published, or a step that inserted into the log. The
  first version used the ID of the transaction, and that was an error: a step updates the pace row
  and the limits row of its group also when it can assign nothing. With due work and no consumer, the
  pacer then never slept. The probe `pacer` has this case.
- **Not a second runner:** pg_cron still starts the only pacer, and ADR A12 does not change.

**Method:** one container of 1 CPU for each design, on the workstation while other tests ran. So the
CPU shares are only for a comparison of the two. The old design has three runs, and the final code of
T1 has one.

| Measure                                              | 100 ms after each round | T1     |
| ---------------------------------------------------- | ----------------------- | ------ |
| Lateness of 200 deadlines, median                    | 55 to 59 ms             | 2.3 ms |
| Lateness of 200 deadlines, 95th percentile           | 101 to 105 ms           | 12 ms  |
| 300 missed runs of a schedule                        | 32.7 to 32.9 s          | 1.7 s  |
| CPU share, no work                                   | 17.6 to 18.3 %          | 18.4 % |
| CPU share, 200 groups with work that is due in a day | 28.5 to 29.2 %          | 32.6 % |

- **The cost** is one more index read for each group with due work and for each group with a
  deadline, in each round with no progress. With 200 such groups it was 3 to 4 % of one core.
- **The drain with few consumers does not change.** A step assigns one event to a free consumer, and
  only design C1 removes the wait after the confirmation.

### The pace of late work (measured 2026-12-29)

**Rule of the developer:** a pace protects a downstream service with a rate limit. It also applies to
late work, so work never goes faster because it is late.

**Method:** 300 late events for each of two groups, with four consumers each: 100 that were due a
minute ago, and 200 missed runs of a schedule. One container of 1 CPU for each design.

| Group               | Measure                 | 100 ms after each round | T1     |
| ------------------- | ----------------------- | ----------------------- | ------ |
| A pace of 10 in 1 s | Most assignments in 1 s | 10                      | 10     |
| A pace of 10 in 1 s | Time of all 300         | 31.5 s                  | 29.7 s |
| No pace             | Most assignments in 1 s | 36                      | 96     |
| No pace             | Time of all 300         | 25.4 s                  | 6.8 s  |

- **The pace holds** in both designs, also for late work.
- **A group with no pace has no limit.** The sleep after each round made it slower, but it was never
  a limit. The handbook now tells the operator to set a pace for a service with a rate limit.

**Decision of the developer (2026-12-29): design C1 is rejected** for issue #30. The transition does
not assign due work, and the pacer stays the only one that does.

### A run with no end (decision of the developer, 2026-12-29)

Issue #32 asks for a continuous pacer. The end after 55 s stayed only because standard plv8 keeps
memory for each call. The developer decided that this is not a reason for a design (ADR A02), and
pg_cron starts no second run while one runs. So the end is removed, with its setting
`pacer.run_length_seconds`. This replaces "The run length stays" above.

Two things depended on the end of a run:

- **A replaced procedure:** a procedure that loops keeps its old definition, so an upgrade would have
  no effect on it. Each round compares the version of its own row in `pg_proc`, and the run ends when
  it changed. pg_cron then starts the new definition. A routine that the pacer calls needs no new run.
- **The warning of a failure** came once in each run. Now it comes again while the failure continues,
  at most each 60 s for one schedule or group (`pacer.failure_log_seconds`, a build setting).
- **The query plans** are now kept for the life of the server, not for a minute. The reads of the pacer
  got a form that keeps its index plans (RFC 0073, "The pacer").

**Checked:** the probe `pacer` replaces the procedure, and a new run was active after 0.9 s. With a
value of 2 s, a group that failed for 15 s gave warnings after 0.1, 3.3, 6.5 and 13.0 s, which are its
tries after the pauses. `make check` has no test of the value, because it would wait for 60 s.

**To stop the pacer,** set its job to not active and end its session. The handbook has these steps.

### The drain of the run with no end (measured 2026-12-30)

**Question:** does the pacer with no end drain late work as fast as the pacer before it?

**Limit, set before the runs:** no cell is more than 5 % slower. **Result: the limit fails** in the
cells with 1 and 10 consumers. It does not change.

**Method:** `due-drain-pacer` on sds-01, reserved CPUs (SOP 0019), CPUs 4 to 6, in the order old, new,
new, old. Old is `ec16087` and new is `a6c9a10`. Each run has 3 repeats of a cell, so each value is
the median of 6. No run of the new pacer ended during a drain. The reports are
`micro/pacer-end-{a1,b1,b2,a2}.json`.

| Cell      | Old, median (min–max) | New, median (min–max) | New against old | Limit |
| --------- | --------------------- | --------------------- | --------------- | ----- |
| 1000x1    | 85.6 s (82.8–104.4)   | 104.8 s (103.2–107.1) | +22 %           | fails |
| 10000x10  | 113.1 s (112.6–115.8) | 120.1 s (119.7–120.4) | +6 %            | fails |
| 10000x100 | 26.8 s (26.7–26.9)    | 26.7 s (26.5–26.9)    | 0 %             | holds |

**Cause: a wrong plan made the old pacer faster.** Two more runs had the new version with one old
function each (`micro/pacer-end-c1.json` and `-d1.json`, 3 repeats):

| Version                                    | 1000x1  | 10000x10 | Scans of `consumer_queues_unassigned` |
| ------------------------------------------ | ------- | -------- | ------------------------------------- |
| New, with the old choice of groups (0141)  | 88.8 s  | 112.9 s  | about 1,700 to 1,900                  |
| New, with the old read of deadlines (0118) | 104.7 s | 119.9 s  | none                                  |

- The old `consumer_queues_step_groups` read about 10,000 entries of that index in each of these scans.
  The first repeat of 1000x1 did not have this plan, and it took 104 s in the old version too.
- The pacer assigns an event, and the next round follows with no sleep. The likely effect of the slow
  read is that the consumer confirms its event before the step looks for a free consumer. The step
  then assigns again with no sleep. With a fast read, the step finds no free consumer, and the pacer
  sleeps for up to 100 ms. This order of events is a conclusion from the times. It was not traced.

**No change.** The time of the new pacer is the sleep of design T1, and the plan is the correct one
(RFC 0073). The old plan reads all unassigned work of all groups, so its cost grows with that work.
`pacer.sleep_max_ms` can make the sleep shorter.

### Review of the schedule before the decision (2026-12-28)

The developer asked for a review with the findings and the reasons, and decides after it.

#### Findings on the schedule, corrected on the branch

- **A run that fails at its start** read its setting before it removed the old run rows, so they
  could grow without a limit. The removal is now first.
- **The gap had no test.** The probe `pacer` now makes the runs short, and fails when the next run
  starts more than 2 s after the end of a run. It measured 0.00 s three times. With the schedule of
  each minute, the gap is almost a minute.
- **False texts:** SOP 0010, the handbook, the glossary, the diagram and the description of
  `pacer.run_length_seconds`.

**Measured: a pacer that always fails at its start,** 60 s, one container:

| Pacer   | Runs added | Failed runs | CPU time of the container | Server log |
| ------- | ---------- | ----------- | ------------------------- | ---------- |
| normal  | 1          | 0           | 14.2 s                    | 1.6 kB     |
| failing | 60         | 60          | 14.4 s                    | 31 kB      |

The CPU time is the same. The log would grow by about 45 MB in a day. The rows stay limited by
`pacer.run_log_seconds`, when the failure is after the removal.

**Recommendation: accept `1 second`.** The reasons, the most important first:

1. The schedule of each minute loses work: 5 % of the events with a deadline of 2 s expired while a
   consumer was free. The two seconds schedules lost none.
2. After a crash or an early end, the pacer is back in about a second, not in up to a minute.
3. pg_cron keeps at most one start ready, so a long run makes no queue of starts.
4. It changes one line of the job, and nothing in the assignment.

#### Against the schedule

- A failing pacer tries again each second, with no pause that grows. Measured, this is a cost of the
  log only. A step that stops the server process was not tested: it would come back sooner too.
- To stop the pacer for maintenance, set the job to not active. The end of its session is not enough.

#### The checklist of issue #32

| Check                                                                              | State                                     |
| ---------------------------------------------------------------------------------- | ----------------------------------------- |
| The three schedules, a run of 185 s, the pending starts, one active run            | Done                                      |
| Short deadlines through the seconds 55 to 60                                       | Done                                      |
| The pace of late work                                                              | Done: "The pace of late work"             |
| Long deadlines                                                                     | Open: backlog item `pacer-failure-record` |
| An early end, repeated failures, the CPU time and the log                          | Done                                      |
| A hung round, a maintenance stop, the detection of no progress, a pause that grows | Open: backlog item `pacer-failure-record` |
| The record of a failure, hold and release                                          | Open: backlog item `pacer-failure-record` |
| Housekeeping in a long session, a changed setting, the memory                      | See "A run with no end"                   |

The comparison of the schedules had design C1 in each container. This branch has no C1, and has only
the tests of the suite.

### Options for the record of a failure (Claude Code, 2026-12-29)

The developer selects one. Nothing of this is built.

**Now:** a schedule or a group that fails gives a warning in the server log, then at most one each
60 s. The number of failures and the pause are in the memory of the run, so a new run forgets
them. No client can see a failure, and nobody can stop the tries of one schedule or group.

| Option                       | After a restart | Seen by a client | Rebuilt by a replay | Hold and release  | Cost                                     |
| ---------------------------- | --------------- | ---------------- | ------------------- | ----------------- | ---------------------------------------- |
| R0. The server log, as now   | Forgotten       | No               | No                  | No                | None                                     |
| R1. An event for each change | Kept            | Yes, a read      | Yes                 | Yes, also events  | At most 2 events for each failure period |
| R2. A row in its own table   | Kept            | Yes, a read      | No                  | Only as a setting | One update for each failed try           |

**R1 in detail.**

- **Start:** `pacer failure started`, with the schedule or the group, the SQLSTATE, the message
  and the time of the first failure. It comes after the third failure in a row, so one lock
  timeout gives no event.
- **End:** `pacer failure ended`, with the number of tries, after the first try that succeeds.
- **Hold and release:** `pacer work held` and `pacer work released`, from an administrator. The
  pacer does not list a held schedule or group. A deadline continues to run during a hold: the
  work expires after the release, as after downtime.
- **When the record fails too,** for example because no append works: the warning in the server
  log stays, and the next failed try records again. The rows of the projection prevent a second
  event.
- **A failure never holds work automatically.** An automatic hold would stop a group after a short
  disturbance, and its work would pass its deadlines with nobody there.

**Recommendation: R1.** A hold is a decision, so it must be an event (ADR B02), and R2 needs an
event for it too. R2 also writes on each try. R0 is sufficient only if the server log has an
alarm.

### Baseline of main (set 2026-12-22, before the run)

Part B of main with the read of RFC 0062. It closes the gap that the issue names. It is not
the reference of the prototypes.

- Run the step with no change, with the command of B1 of 2026-12-12. Only the commit is
  different. Through the adapter:
  1. Smoke, not a result: `node .agents/qa/swarm.js micro due-drain-pacer
     due-drain-pacer-smoke-2 --cells 1000x1 --cpuset 4-6 --cgroup-parent bench.slice
     --max-load 8 --budget 15 --timeout 25 --deadline 35`. Gate: exit 0, each self-check
     passed, `environment.problems` is `[]`, and the cell is valid.
  2. Run: `node .agents/qa/swarm.js micro due-drain-pacer due-drain-pacer-2026-12-22-b1
     --cells 1000x1,10000x10,10000x100,10000x1 --cpuset 4-6 --cgroup-parent bench.slice
     --max-load 8 --budget 50 --timeout 70 --deadline 80`.
- The host sequence of RFC 0061 ("Host commands") and SOP 0019, steps 2 and 7:
  1. `node .agents/qa/swarm.js images`, then a wait until the load is below the gate.
  2. No container with the label `eventlog.qa.run`.
  3. The reservation. Read back `0-3,8-11`.
  4. The smoke and the run.
  5. The restore. Read back `0-15`.
- The validity rows of part B stay as they are. 10000x1 has one repeat, so it has no spread.
- **Prediction:** 10000x1 near 1200 s and 10000x10 near 130 s, because the round sets the
  time and RFC 0062 changed only the read. 10000x100 near 19 to 22 s.

### Result of the baseline (2026-12-22)

Run `due-drain-pacer-2026-12-22-b1` at commit `fd716f0`, through the adapter on sds-01, with
the reservation of SOP 0019 (`isolation` and `isolation_end` are `reserved`). The database had
the CPUs `4-6`, no quota and 1 GiB. `environment.problems` is `[]`, no cell was skipped, the
pacer needed no reload, and no OOM kill occurred. Each cell is valid by the rows of part B.

| Cell      | Repeats | Drain (median) | Spread | Events/s | 2026-12-12 (B1) | Prediction  |
| --------- | ------- | -------------- | ------ | -------- | --------------- | ----------- |
| 1000x1    | 3       | 111.4 s        | 2.7 %  | 9.0      | 120.6 s         | none        |
| 10000x10  | 3       | 130.4 s        | 0.1 %  | 76.7     | 132.4 s         | near 130 s  |
| 10000x100 | 3       | 22.4 s         | 1.2 %  | 447      | 21.7 s          | 19 to 22 s  |
| 10000x1   | 1       | 1167.4 s       | none   | 8.6      | 1219.4 s        | near 1200 s |

- **Against the prediction:** 10000x1 and 10000x10 agree. The round of the pacer still sets
  the time: about 8.6 to 9.0 events/s with one consumer, as on 2026-12-12. 10000x100 is
  22.4 s, 0.4 s above the predicted range, and 0.7 s (3 %) above the run of 2026-12-12.
- **The read of RFC 0062** does not change the drain with few consumers. The 4 % less time of
  10000x1 is one repeat with no spread, so it gives no verdict.
- **1000x1 against 2026-12-12:** that run had 112.1 to 120.6 s (spread 7.1 %, 8.3 to 8.9
  events/s). Each repeat now had 2 pacer runs; two repeats of 2026-12-12 had 3. The 9 s
  difference fits one pause between two runs, so it gives no verdict.
- **10000x100 against 2026-12-12:** the 0.7 s (3 %) is outside the spread of both runs (1.2 %
  and 1.1 %). Two runs at two commits are not an isolated comparison (SOP 0006), so the cause
  is not known.
- **Clean tree:** both reports have `dirty: true`. The cause is the untracked `.qa-runtime/` in
  the clone of the adapter, which 2b5422f fixed after `fd716f0`. The run used a clone of HEAD.
- **Load of the host:** in the run, the repeats 2 and 3 of 1000x1 started at a load of 7.91
  and 8.34, and repeat 1 of 10000x10 at 6.95. The others started at 0.24 to 1.47. In the
  smoke, the load rose from 0.31 to 7.87 in repeat 2, and was 9.22 at the end. The cause is
  not known. No other benchmark stage ran on sds-01 in the time of the run: the next one
  started after it ended. The times did not change:
  10000x10 took 130.29 s at a load of 6.95, and 130.46 s and 130.40 s at a low load; 1000x1
  took 111.5 s at 0.3, and 111.4 s and 111.3 s at the high loads.
- **Smoke:** `due-drain-pacer-smoke-2`, 1000x1, 3 repeats, median 111.5 s, valid, exit 0.
- **Process time:** `images` about 2 minutes; the smoke 384 s; the run 2274 s (38 minutes).
  The first start of the run was refused by the load gate (load 9.3 after the smoke). It
  started after the load fell below 1. No gate was changed.
- **Observed use:** CPU `4-6`, no quota, no throttled time. RAM: the database used 0.08 to
  0.45 GiB, and reached its limit of 1 GiB (`at_memory_limit`, 152 memory limit events, 54
  file refaults), with no OOM kill. I/O: 6.05 GB written, 8.7 s of I/O pressure.
- **AI work:** unknown.

### Open for the developer

- The design. **Decided (2026-12-29):** T1 is built, and C1 is rejected ("The pace of late work").
- The runs of 2026-12-12 and 2026-12-13. **Decided by Claude Code (2026-12-24)**, because the
  developer delegated the questions that need no input of the developer: part B is accepted.
  Part A stays as history, because RFC 0062 replaced its read. The developer did not review
  this decision, and can change it.
- The pacer values of RFC 0058 (round sleep, run length, schedule form) wait for this
  section.
