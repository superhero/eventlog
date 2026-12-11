# RFC 0056: Sequential event ID

2026-12-07, answers 2026-12-11 · Developer and Claude Code · Outcome: open, steps 1 and 2 to run

## Proposal

The developer proposes to replace the UUIDv7 event ID with an incremented number, and to
keep the time of the event in a second column (2026-12-07).

## Now

- `log.event_id` is a UUIDv7 (16 bytes) from `uuidv7()`. Its first 48 bits are the
  milliseconds since 1970. The replay order is the event ID order (ADR B02).
- `log_insert` takes the aggregate lock, then makes the ID. Thus the ID order is the commit
  order in one aggregate, and in one consumer group (SOP 0002).
- The time of an event comes from its ID (`uuid_extract_timestamp`, 19 places).
  `event_id_lower_bound` changes a time to the lowest ID of that time, for the statistics
  reads (RFC 0051).
- The event ID is in the primary key of the log, in `consumer_queues` (foreign key), in
  `aggregates` (RFC 0055), in about 90 lineage files, in the SDK and in the portal.

## Problems of the UUIDv7

| Problem                               | Effect                                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The order depends on the server clock | If the clock steps back, related events in different sessions can be misordered, and a replay fails (ADR B02, consequences).                                                         |
| 16 bytes                              | Each key and each foreign key on the event ID is twice the size of a `BIGINT`. `aggregates` has 1,877 MB at 10M events (RFC 0055), and the ID is about a third of each row.          |
| The time is in the ID                 | The time has only millisecond precision, and a time range needs `event_id_lower_bound`. The time cannot be correct and the order correct at the same time when the clock steps back. |
| Random bits                           | In one millisecond, two sessions get IDs in a random order. In one aggregate the lock prevents this, but across aggregates the order in one millisecond is random.                   |

## Options

| Option                     | Event ID                                      | Time                                       | Notes                                                                           |
| -------------------------- | --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------- |
| A. Now                     | UUIDv7                                        | From the ID                                | No change.                                                                      |
| B. Sequence and time       | `BIGINT` from a sequence, made after the lock | `recorded_at TIMESTAMPTZ`, a second column | The proposal. 8 + 8 bytes in the log. The keys in the other tables are 8 bytes. |
| C. Sequence, time and UUID | As B                                          | As B                                       | B, plus a UUID for references outside the database. 32 bytes in the log.        |

## What option B changes

- **Order.** The sequence decides the order, not the clock. A clock step changes only
  `recorded_at`. The order rule of ADR B02 stays: the number is made after the lock, so in
  one aggregate and one group the number order is the commit order.
- **Gaps.** A rollback uses a number. Thus the numbers have gaps. A reader must never take
  a gap as a missing event.
- **Commit order across aggregates.** As now, a later number can commit before an earlier
  one. A reader that follows the log by number can miss an event that commits late. This
  is the same as now, and the consumers do not read the log in that way (ADR E02).
- **Time ranges.** The statistics read by `recorded_at`. The log needs an index for it: a
  BRIN index is small, because the time and the number grow together. Or a read finds the
  first number of a time with a search on the number.
- **Replay.** A replay inserts the stored number and the stored time. The sequence must
  then start after the highest number (`setval`).
- **SDK and portal.** A `BIGINT` is larger than a JavaScript number can hold exactly
  (2^53). The SDK gives the ID as a text or a `bigint`, never as a number.
- **Size.** In `aggregates`, `consumer_queues` and their indexes, each ID shrinks from 16 to
  8 bytes.
- **Global uniqueness.** A UUID is unique in all databases. A number is unique in one log
  only. Option C keeps a UUID for references outside the database, at a cost.
- **Information.** A reader of an ID sees how many events are older. A UUIDv7 shows the
  time instead.
- **Amazon RDS.** Sequences and BRIN work on RDS (ADR A02).

## Questions for the developer

1. Is a global UUID needed for references outside the database (option C), or is B
   enough?
2. The name of the column: `event_id` stays, with the type `BIGINT`, or a new name, such as
   `position` or `sequence`? A new name changes the ubiquitous language (SOP 0014).
3. Does `recorded_at` come from `clock_timestamp()` at the insert, or from
   `transaction_timestamp()`? The first is closer to the append. The second is the same for
   each event of a batch.
4. Does step 3 of the benchmark plan need a prototype of option B before the build, or does
   it run as a gate on the build branch before the merge?

## Answers of the developer (2026-12-11)

The developer accepted the four recommendations of the plan.

1. Option B is enough. No global UUID. A reference outside the database is the log and the
   number. Steps 1 and 2 still measure option C, so its cost is known.
2. The column keeps the name `event_id`, with the type `BIGINT`. The value is still an
   identity (ADR B02). `position` and `sequence` suggest a log with no gaps, and both are
   PostgreSQL keywords.
3. `recorded_at` comes from `clock_timestamp()`, made after the lock, at the same place as
   the number. In one aggregate and one group, the time then grows with the number, as now.
   Steps 1 and 2 also measure `transaction_timestamp()`.
4. Step 3 runs as a gate on the build branch, before the merge. No prototype.

## Notes before the run

- **Cache of the sequence.** A cache of 32 gives each session 32 numbers at a time. A later
  commit in one aggregate can then have a lower number, which breaks the order rule of ADR
  B02. Only a cache of 1 keeps "number order = commit order in one aggregate". Step 1 measures
  the cache of 32 as a reference only.
- **Created time.** Now the roots page takes the created time of a root from the event ID in
  `aggregates`. With a `BIGINT` key, the page reads the log row of the first event of each
  root. Step 2 measures this cost.

## Benchmark plan (SOP 0006, ADR A09)

1. **Isolated** (`make bench-micro STEP=event-id`).
   - Part a, the ID alone: `uuidv7()` against `nextval()` with a cache of 1 and of 32, in 1
     session (time) and in 8 sessions at the same time (database CPU for each ID).
   - Part b, the insert: one append writes copies of the log, `aggregates` (20 partitions)
     and `consumer_queues`, each with the indexes of the lineage. The keys are `uuid` (now),
     `bigint_clock` (option B), `bigint_xact` (B with `transaction_timestamp()`) and
     `bigint_uuid` (option C). Each design starts with the same 1,000,000 events, and the
     tables grow in the rounds. Alone, and in a batch of 100.
2. **Reads** (`make bench-micro STEP=event-id-reads`). The timelines, the roots pages and the
   statistics reads of events, log growth and assignment, with a UUID key, and with a
   `BIGINT` key through a BRIN index on `recorded_at` (`bigint_brin`) or a search for the
   first number of a time (`bigint_search`). Each design must return the rows of `uuid`.
   The sizes of the tables and indexes of each key, and of the log of option C, at 1 and 10
   million events.
3. **Overall** (`make bench PROFILE=capacity`). Option B against now, on the build branch,
   before the merge. The same `ONLY` for both sides, in turn:
   `append-distinct,append-shared,publish-no-subscriptions,publish-distinct-groups,publish-history-1000000,lifecycle-history-1000000`,
   then the full profile of B.

## Limits (set 2026-12-11, before the first run)

These limits are provisional (SOP 0006). They do not change after a run.

- **Host.** sds-01 (Intel i7-11700KF, 16 threads), through the swarm adapter. The database
  has 0.5 CPU and 1 GiB. A run starts when the 1-minute load is below 8, half of the 16
  threads. The control decides if a run is valid.
- **Validity.**
  - Step 1: in each part and each kind, the median ratio of `control` over the reference
    (`uuidv7`, `uuid`) is from 0.98 to 1.02. If not, the comparisons of that part are not
    evidence.
  - Step 2: for each read, the median ratio of `control` over `uuid` is from 0.98 to 1.02.
    If not, that read is not evidence. The rows, the plans and the sizes need no control.
  - Each design returns the rows of the reference, and each copy has the same number of
    rows. If not, the run fails.
- **Comparison.** Only inside one run. A design is cheaper or dearer only when the p25 to
  p75 of its ratio over the reference does not include 1.00. If it does, the designs are
  "equally fit".
- **Upper limits.** Each comes from a time of the same run. A design above its limit is
  removed.
  - Step 1, part a: one ID takes more than 50 % of one single append of `uuid` in part b.
    In 8 sessions, the same with the CPU for each ID.
  - Step 1, part b: an append takes more than 1.5 times the append of `uuid` (the current
    append time and 50 %), alone or in a batch.
  - Step 2: a read takes more than 2 times the same read of `uuid` (the current read time
    and 100 %).
  - Step 3: the database CPU for each event of B is more than 1.5 times that of now, in a
    cell of the `ONLY` list.
  - Sizes: no limit. The RFC records them.
- **Runs.** Two runs of each step. A third run only when a control is outside its range.
  Each run is recorded, also a run that is not valid. The first valid run is the result,
  and the second shows whether it repeats.
- **Baselines.** No number of the M5 is compared with a number of sds-01.
- **Not measured in steps 1 and 2.** The foreign keys and triggers of the log, the
  aggregate lock, contention between writers (step 3, RFC 0031), and the WAL flush (the
  rounds have `synchronous_commit` off).

## Decision

Open. Steps 1 and 2 run next, then the numbers go to the developer before the build. Step 3
runs on the build branch before the merge. There are no migrations during development (ADR
A03), so the build changes `sql/` and `lineage/` in place, and a new database starts from
them. ADR B02, SOP 0002 and RFC 0055 change with it.
