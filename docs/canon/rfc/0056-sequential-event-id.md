# RFC 0056: Sequential event ID

2026-12-07, answers 2026-12-11, NUMERIC option 2026-12-14, key chosen 2026-12-21, build
approved 2026-12-22, merged 2026-12-25 · Developer and Claude Code · Outcome: the developer
chose the NUMERIC key (issue #28), the build and the merge. The key is on `main`. The
notification channel has a random token (question 7). The correction design has open questions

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
3. **Overall** (`make bench PROFILE=capacity`). Superseded on 2026-12-22 by "Method of step 3
   (2026-12-22)" in "Build (2026-12-22)": the key is `NUMERIC`, not option B, and the host is
   reserved CPUs with no quota. The text below is the record. Option B against now, on the
   build branch, before the merge. The same `ONLY` for both sides, in turn:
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
    cell of the `ONLY` list. Superseded on 2026-12-22: step 3 of the `NUMERIC` key has no upper
    limit, and runs on reserved CPUs, not at 0.5 CPU ("Method of step 3 (2026-12-22)").
  - Sizes: no limit. The RFC records them.
- **Runs.** Two runs of each step. A third run only when a control is outside its range.
  Each run is recorded, also a run that is not valid. The first valid run is the result,
  and the second shows whether it repeats.
- **Baselines.** No number of the M5 is compared with a number of sds-01.
- **Not measured in steps 1 and 2.** The foreign keys and triggers of the log, the
  aggregate lock, contention between writers (step 3, RFC 0031), and the WAL flush (the
  rounds have `synchronous_commit` off).

## Results of steps 1 and 2 (2026-12-11 and 2026-12-12)

All runs are on sds-01, with 0.5 CPU and 1 GiB for the database. The raw reports are in
`.agents/benchmarks/micro/`. Each run is in the table, also when a control is not valid.

| Run                        | Commit  | Start (UTC)      | Minutes | Load at start, end | Valid controls |
| -------------------------- | ------- | ---------------- | ------- | ------------------ | -------------- |
| `rfc0056-event-id-a`       | 6fdcc73 | 2026-12-11 19:00 | 54      | 2.04, 0.90         | 4 of 4         |
| `rfc0056-event-id-b`       | cacab1e | 2026-12-11 20:51 | 53      | 0.77, 0.69         | 4 of 4         |
| `rfc0056-event-id-reads-a` | cacab1e | 2026-12-12 02:37 | 53      | 0.79, 0.96         | 4 of 16        |
| `rfc0056-event-id-reads-b` | cacab1e | 2026-12-12 03:31 | 49      | 1.10, 1.21         | 5 of 16        |

Commit 6fdcc73 was amended after run a. The code of the two steps is the same in all runs.

### Step 1, part a: the ID alone

Run a is the result. Each ratio is to `uuidv7`, with its p25 to p75. Run b is the median
ratio of the second run.

| Design       | 1 session | Ratio            | Run b | 8 sessions, CPU | Ratio            | Run b |
| ------------ | --------- | ---------------- | ----- | --------------- | ---------------- | ----- |
| `uuidv7`     | 3.72 µs   | 1                | 1     | 3.19 µs         | 1                | 1     |
| `control`    | 3.76 µs   | 1.01 (0.96–1.06) | 1.01  | 3.25 µs         | 1.00 (0.96–1.05) | 0.99  |
| `nextval_1`  | 1.10 µs   | 0.29 (0.26–0.32) | 0.25  | 1.83 µs         | 0.57 (0.55–0.60) | 0.55  |
| `nextval_32` | 0.50 µs   | 0.13 (0.11–0.14) | 0.12  | 1.12 µs         | 0.34 (0.32–0.37) | 0.34  |

- `nextval()` with a cache of 1 is cheaper than `uuidv7()`, in 1 session and in 8.
- The cache of 32 is a reference only (see "Notes before the run").
- Upper limit: one ID of `nextval_1` is 0.4 % of a single append of `uuid`, and 0.6 % in 8
  sessions. The limit is 50 %.

### Step 1, part b: the append

Run a is the result. Each ratio is to `uuid`, with its p25 to p75.

| Design             | Alone  | Ratio, run a     | Ratio, run b     | Batch  | Ratio, run a       | Ratio, run b     |
| ------------------ | ------ | ---------------- | ---------------- | ------ | ------------------ | ---------------- |
| `uuid` (now)       | 294 µs | 1                | 1                | 251 µs | 1                  | 1                |
| `control`          | 299 µs | 1.01 (0.97–1.05) | 1.01 (0.94–1.09) | 252 µs | 1.00 (0.96–1.08)   | 1.00 (0.92–1.05) |
| `bigint_clock` (B) | 291 µs | 0.99 (0.96–1.06) | 1.01 (0.92–1.07) | 231 µs | 0.95 (0.85–1.02)   | 0.93 (0.88–1.03) |
| `bigint_xact`      | 291 µs | 1.00 (0.96–1.06) | 1.00 (0.94–1.06) | 232 µs | 0.93 (0.87–0.9997) | 0.96 (0.92–0.99) |
| `bigint_uuid` (C)  | 309 µs | 1.06 (0.97–1.14) | 1.10 (1.04–1.16) | 259 µs | 1.04 (0.95–1.11)   | 1.04 (0.95–1.09) |

- **Option B** (`bigint_clock`) is equally fit as now, alone and in a batch, in both runs.
- `bigint_xact` is cheaper in a batch in both runs, by a small margin. Its median time is
  the same as that of `bigint_clock`. Thus the source of the time shows no difference.
- **Option C** (`bigint_uuid`) is equally fit in run a. Run b does not repeat this alone,
  where C is dearer.
- No design is above the limit of 1.5. The highest median ratio is 1.10.
- The `BIGINT` copies have the BRIN index on `recorded_at`. Step 2 removes that index, so an
  append of option B writes one index less than in this step.

### Step 2: rows, plans and sizes

These results need no control. They are the same in runs a and b, but the buffers of the
statistics reads change by less than 0.3 %.

- **Rows.** Each design returns the rows of `uuid` in each read, at both sizes.
- **Plans.** Each design uses the same indexes as `uuid`. `bigint_brin` also uses the BRIN
  index.

| Read, shared buffers     | 1M `uuid` | 1M `bigint_search` | 10M `uuid` | 10M `bigint_search` |
| ------------------------ | --------- | ------------------ | ---------- | ------------------- |
| Timeline, short root     | 104       | 104                | 130        | 130                 |
| Timeline, typical root   | 84        | 84                 | 1,005      | 1,006               |
| Timeline, long root      | 999       | 999                | 1,248      | 1,248               |
| Roots, first page        | 329       | 430                | 432        | 531                 |
| Roots, page 100          | 329       | 430                | 433        | 531                 |
| Statistics of events     | 1,829     | 1,919              | 18,149     | 17,522              |
| Statistics of log growth | 6,502     | 6,426              | 64,989     | 63,459              |
| Statistics of assignment | 40,429    | 40,426             | 407,359    | 407,002             |

- **Created time.** A roots page reads about 100 buffers more with a `BIGINT` key: 4 for
  each of its 25 roots, for the log row of the first event.
- **`bigint_brin`.** The statistics of events read 428,417 buffers at 10 million events, 24
  times those of `uuid`, and remove 9.6 million rows. The search for the first number of a
  time reads the log from its start.
- **Sizes.** `aggregates` with its indexes: 189.1 MB with a UUID key and 172.8 MB with a
  `BIGINT` key at 1 million events, and 1,877.5 MB and 1,714.2 MB at 10 million. The gain is
  8.7 %, not the third of "Problems of the UUIDv7": the roots of the seed are texts of 36
  characters.
- **Sizes that are not measured.** The reports give 0 MB for the log, the queues and the
  log of option C. The size query reads only tables with partitions. This is a defect of
  the step.

### Step 2: times

A read is evidence only when its control is from 0.98 to 1.02. The result is the first
valid run. Runs a and b have 5 rounds at 1 million events and 3 at 10 million. With 3
rounds, the p25 is the lowest ratio and the p75 is the median.

| Read                     | Events | Control a | Control b | Result | `bigint_search`  | Verdict      |
| ------------------------ | ------ | --------- | --------- | ------ | ---------------- | ------------ |
| Timeline, short root     | 1M     | 0.663     | 1.136     | none   |                  | not evidence |
| Timeline, typical root   | 1M     | 1.000     | 1.019     | a      | 1.00 (0.87–1.00) | equally fit  |
| Timeline, long root      | 1M     | 0.874     | 1.008     | b      | 0.92 (0.90–0.96) | cheaper      |
| Roots, first page        | 1M     | 0.978     | 0.891     | none   |                  | not evidence |
| Roots, page 100          | 1M     | 1.056     | 1.190     | none   |                  | not evidence |
| Statistics of events     | 1M     | 0.951     | 1.032     | none   |                  | not evidence |
| Statistics of log growth | 1M     | 1.161     | 1.000     | b      | 0.96 (0.95–1.00) | equally fit  |
| Statistics of assignment | 1M     | 1.062     | 1.010     | b      | 0.69 (0.68–0.86) | cheaper      |
| Timeline, short root     | 10M    | 2.645     | 2.140     | none   |                  | not evidence |
| Timeline, typical root   | 10M    | 1.067     | 2.132     | none   |                  | not evidence |
| Timeline, long root      | 10M    | 0.993     | 1.109     | a      | 0.94 (0.82–0.94) | cheaper      |
| Roots, first page        | 10M    | 1.006     | 1.154     | a      | 1.17 (0.81–1.17) | equally fit  |
| Roots, page 100          | 10M    | 0.977     | 1.016     | b      | 1.05 (0.76–1.05) | equally fit  |
| Statistics of events     | 10M    | 1.009     | 0.967     | a      | 0.96 (0.90–0.96) | cheaper      |
| Statistics of log growth | 10M    | 1.025     | 0.961     | none   |                  | not evidence |
| Statistics of assignment | 10M    | 0.964     | 0.962     | none   |                  | not evidence |

- **`bigint_brin` is removed.** It is above the limit of 2 in two valid reads: 7.66
  (7.57–7.66) for the statistics of events at 10 million events in run a, and 2.45
  (1.71–3.09) for the statistics of log growth at 1 million in run b. In all 8 cells of
  these two reads, its median ratio is from 1.7 to 12.5.
- **`bigint_search`** is not above the limit of 2 in a valid read. Its highest valid median
  ratio is 1.17. In the 8 valid cells it is cheaper in 4 and equally fit in 4.
- 8 of the 16 cells have no valid control, so they have no time verdict.
- Only the timeline of a typical root at 1 million events has two valid runs. Run b gives
  0.97 (0.70–0.98), cheaper, so the verdict of run a does not repeat. The medians differ by
  2 %.

### State after these runs

- Step 1 is complete. The cost of the ID and of the append is no reason against option B.
- Step 2 was not complete after runs a and b. See "Results of run c of step 2".

## Method of run c of step 2 (set 2026-12-12, before run c)

Runs a and b of `event-id-reads` had 5 rounds at 1 million events and 3 at 10 million, of at
most 21 calls. 23 of their 32 controls are not in the range. The limits do not change. Run c
is the third run that "Runs" permits. These changes are made before run c:

- **Sizes.** The size query reads each table, also a table without partitions. The step
  fails when a size is 0.
- **Designs.** `uuid`, `control` and `bigint_search`. `bigint_brin` is removed and does not
  run.
- **Calls.** The time of a read is the lowest of 3 warm-up calls of `uuid`. A round of each
  design takes about 2 seconds of calls, and is the median of its calls. The designs of a
  read have the same number of calls.
- **Rounds.** 2 warm-up rounds, then 40 rounds in a balanced order. A read of more than 2
  seconds has 10 rounds of 1 call.
- **Record.** Each round records its time and the quota pause of the container. Each plan
  records its parallel workers. The report has the number of rows of each copy.
- **Sizes of a run.** `SIZES` gives the sizes in millions of events (default `1,10`).
- **Quota.** 0.5 CPU, as in "Limits". Step 1 had 8 of 8 controls in range at 0.5 CPU with
  rounds of 1 to 4 seconds; the reads had rounds of 5 ms. `CPU=4` is used only if the proof
  fails, with the approval of the developer recorded before run c.
- **Proof.** A run with `SIZES=1` and the name `rfc0056-event-id-reads-smoke` comes first:
  `node .agents/qa/swarm.js micro event-id-reads rfc0056-event-id-reads-smoke --sizes 1`. It is
  not evidence. It passes when the step ends, no size is 0, and 6 or more of its 8 controls
  are in the range. If it does not pass, run c waits for the developer.
- **Run c:** `node .agents/qa/swarm.js micro event-id-reads rfc0056-event-id-reads-c`.
- **No valid control.** A read with no valid control in runs a, b and c has no time
  verdict. Its rows, plans and buffers are its result.

## Results of run c of step 2 (2026-12-12)

The proof and run c are on sds-01, with 0.5 CPU and 1 GiB for the database, at commit
1206700. The method was set in commit 0bb8d9b, before the proof.

| Run                                    | Start (UTC)      | Minutes | Load at start, end | Valid controls |
| -------------------------------------- | ---------------- | ------- | ------------------ | -------------- |
| `rfc0056-event-id-reads-smoke` (proof) | 2026-12-12 06:35 | 55      | 5.88, 4.65         | 7 of 8         |
| `rfc0056-event-id-reads-c`             | 2026-12-12 12:57 | 160     | 0.54, 0.31         | 12 of 16       |

- **Proof.** It passes its gate: the step ends, no size is 0, and 7 of its 8 controls are
  in the range. It is not evidence.
- **Method.** Run c follows "Method of run c of step 2", with one difference: a round has
  at most 2,000 calls. Thus the calls of a round of a short read take 0.5 to 1.4 seconds,
  and the round takes 1.8 to 5.7 seconds with its quota pauses. Each round has a quota
  pause. No plan has a parallel worker.
- **Rows.** Each copy of a table has the same number of rows with each key. Each design
  returns the rows of `uuid` in each read.
- **Plans.** The indexes and the buffers agree with runs a and b. A roots page reads about
  100 buffers more with a `BIGINT` key. The other reads differ by 5 % at most.

### Sizes

Each size is a table with its indexes, in MB. The queues have 1.1 rows for each event.

| Table             | 1M, UUID | 1M, `BIGINT` | 10M, UUID | 10M, `BIGINT` | Change  |
| ----------------- | -------- | ------------ | --------- | ------------- | ------- |
| Log               | 342.6    | 334.1        | 3,426.6   | 3,340.3       | −2.5 %  |
| `aggregates`      | 189.1    | 172.8        | 1,877.5   | 1,714.2       | −8.7 %  |
| `consumer_queues` | 317.9    | 299.6        | 3,173.5   | 2,990.6       | −5.8 %  |
| Sum               | 849.6    | 806.6        | 8,477.6   | 8,045.1       | −5.1 %  |
| Log of option C   |          | 377.3        |           | 3,771.4       | +10.1 % |

- Option B makes the three tables 5.1 % smaller: 433 MB at 10 million events.
- The log table has the same size with each key (3,125.8 and 3,125.9 MB at 10 million
  events): 16 bytes of UUID against 8 + 8 bytes. The gain of the log is in its primary key,
  300.8 MB against 214.4 MB. The size of the `BIGINT` log includes the BRIN index of the
  removed design.
- With option C, the sum is 8,476.2 MB, the same as now. The UUID column and its index use
  the gain of the other tables.

### Times

Each ratio is `bigint_search` to `uuid` in run c, with its p25 to p75, from 40 rounds (10
rounds for the statistics reads at 10 million events). "Result" is the first valid run of
the read ("Runs").

| Read                     | Events | Control c | Ratio in run c    | Run c        | Result         |
| ------------------------ | ------ | --------- | ----------------- | ------------ | -------------- |
| Timeline, short root     | 1M     | 0.979     | 0.97 (0.94–0.98)  | not evidence | none           |
| Timeline, typical root   | 1M     | 1.005     | 0.99 (0.96–1.01)  | equally fit  | a: equally fit |
| Timeline, long root      | 1M     | 0.998     | 0.97 (0.95–0.98)  | cheaper      | b: cheaper     |
| Roots, first page        | 1M     | 0.997     | 1.07 (1.05–1.08)  | dearer       | c: dearer      |
| Roots, page 100          | 1M     | 0.998     | 1.10 (1.09–1.11)  | dearer       | c: dearer      |
| Statistics of events     | 1M     | 1.011     | 1.04 (0.98–1.11)  | equally fit  | c: equally fit |
| Statistics of log growth | 1M     | 1.014     | 1.02 (0.90–1.19)  | equally fit  | b: equally fit |
| Statistics of assignment | 1M     | 1.009     | 2.35 (2.22–2.47)  | dearer       | b: cheaper     |
| Timeline, short root     | 10M    | 1.021     | 1.01 (1.00–1.03)  | not evidence | none           |
| Timeline, typical root   | 10M    | 1.000     | 1.01 (0.99–1.02)  | equally fit  | c: equally fit |
| Timeline, long root      | 10M    | 1.001     | 1.01 (0.999–1.02) | equally fit  | a: cheaper     |
| Roots, first page        | 10M    | 0.997     | 1.10 (1.09–1.11)  | dearer       | a: equally fit |
| Roots, page 100          | 10M    | 0.996     | 1.10 (1.09–1.11)  | dearer       | b: equally fit |
| Statistics of events     | 10M    | 1.043     | 0.95 (0.92–1.00)  | not evidence | a: cheaper     |
| Statistics of log growth | 10M    | 1.046     | 1.02 (0.98–1.12)  | not evidence | none           |
| Statistics of assignment | 10M    | 0.982     | 1.01 (0.99–1.04)  | equally fit  | c: equally fit |

- **Timelines.** Equally fit, or cheaper by 3 % at most. At 10 million events, the
  "cheaper" of run a for a long root came from 3 rounds, and run c does not repeat it.
- **Roots pages.** Dearer by 7 to 10 % in the four cells of run c: 0.60 ms against 0.64 ms
  and 0.61 against 0.67 at 1 million events, 0.71 against 0.78 and 0.72 against 0.80 at 10
  million. This is the created time: the log row of the first event of each root. The limit
  is 2. At 10 million events, the "equally fit" of runs a and b came from 3 rounds.
- **Statistics.** Equally fit with the search for the first number of a time, but see the
  statistics of assignment.
- **No time verdict.** The timeline of a short root, at each size, and the statistics of
  log growth at 10 million events have no valid control in runs a, b and c. Their rows,
  plans and buffers are their result: the buffers are the same or lower with a `BIGINT`
  key.
- **Upper limit.** In run c, the median ratio of `bigint_search` is from 0.95 to 1.10 in 15
  of the 16 cells. One cell is above the limit of 2.

### Statistics of assignment at 1 million events

The two valid runs of this cell contradict each other. Run b gives 0.69 (0.68–0.86), and
run c gives 2.35 (2.22–2.47). The median time of each design, in each build:

| Run                   | `uuid`   | `control` | `bigint_search` |
| --------------------- | -------- | --------- | --------------- |
| a (control not valid) | 1,072 ms | 1,136 ms  | 501 ms          |
| b                     | 592 ms   | 607 ms    | 502 ms          |
| Proof                 | 514 ms   | 521 ms    | 1,188 ms        |
| c                     | 504 ms   | 503 ms    | 1,208 ms        |

- A time of about 1.1 seconds is on `uuid` in run a, and on `bigint_search` in the proof
  and in run c. Thus it is not a property of the key.
- The plan summary is the same in each run and each design: the same index, 40,426 to
  40,460 buffers, and no parallel worker. At 10 million events the designs are equally fit.
- The cause is not known. The step runs the statement of the read directly, with the JIT
  of the session. The real routine has `jit = off` (ADR C02). The reports do not record the
  JIT or the full plan.
- By "Runs", the result is run b, the first valid run, so `bigint_search` is not removed.
  Run c does not repeat it. The proposal is: this cell has no verdict, and the build branch
  measures the real routine (see "Decision").

### Summary of steps 1 and 2

| Subject          | Option B against now                                                    |
| ---------------- | ----------------------------------------------------------------------- |
| Order            | Does not depend on the clock. This is a property, not a measurement.    |
| Cost of the ID   | Cheaper: 0.29 in 1 session, 0.57 of the CPU in 8 sessions.              |
| Append           | Equally fit, alone and in a batch of 100.                               |
| Timelines        | Equally fit, or cheaper by 3 % at most.                                 |
| Roots pages      | Dearer by 7 to 10 %, for the created time.                              |
| Statistics reads | Equally fit with the search for the first number. One cell: no verdict. |
| Size             | 5.1 % smaller at 10 million events.                                     |

- `bigint_brin` is removed. Thus option B needs no index on `recorded_at`, and a time range
  uses the first number of the time.
- Option C is equally fit on the append in run a and dearer alone in run b. It has no size
  gain.
- No rerun is planned. "Runs" permits three runs of a step, and a fourth run cannot decide
  the cell of the statistics of assignment.

## NUMERIC event ID (issue #4)

[Issue #4](https://github.com/superhero/eventlog/issues/4) of the developer (2026-12-14)
proposes one more option for the build. The developer accepted the research on 2026-12-14.
The developer approves or rejects the design after the results. Nothing is built before
that approval.

### The proposal

- **Key.** One `NUMERIC` column, with no precision limit, is the primary key of the event.
  No composite key, no second order column, and no floating point.
- **Ordinary append.** A `BIGINT` sequence with a cache of 1 gives the next integer, as the
  `nextval()` default of the column, after the aggregate lock. `NUMERIC` cannot be an
  identity column. The sequence is limited by `BIGINT`. A fractional position does not
  move the sequence.
- **Time.** A separate `recorded_at` keeps the time of the record. It is not the commit
  time.
- **Why.** The order does not depend on the clock of the server, as with option B. Also, a
  correction can go between two events at an exact fractional position, with no change to
  the numbers or the references of the other events.

### The rule for a position

The rule is `between()` in `qa/backlog.js`, the same rule as the positions of the backlog
(issue #5). A new position is the lowest position above its lower neighbor that has the
fewest decimals and is below its upper neighbor. Each decimal level starts at 1.

| Action                  | Order                                |
| ----------------------- | ------------------------------------ |
| Ordinary append         | 1, 2, 3, 4, 5                        |
| First correction batch  | 1, 2, 3, 4, 4.1, 4.2, 4.3, 5         |
| More of the batch       | 4, 4.1, 4.2, 4.3, 4.4, 5             |
| Correction, 4.1 and 4.2 | 4, 4.1, 4.11, 4.12, 4.2, 4.3, 4.4, 5 |
| Deeper correction       | 4.11, 4.111, 4.12                    |
| Before 4.1              | 4, 4.01, 4.1                         |
| After 1.9, before 2     | 1.91 to 1.99, then 1.991             |
| Between 1.9 and 1.91    | 1.901                                |
| Next ordinary append    | ... 5, 6                             |

- Trailing zeroes are aliases: 1.10 is 1.1. All comparisons are exact `NUMERIC`
  comparisons.
- Two corrections at the same place must not get the same position. They run one after
  the other under a lock, or the second one tries again after a uniqueness conflict.
- A batch past 9 items goes one decimal deeper at each 9 items. A batch of 99 items after
  one integer needs 11 decimals, and a batch of 999 items needs 111 decimals. The
  benchmark measures the cost of this in size.

### Open design items (not measured)

These need the build, or a design that the developer approves first:

- The entry points that may write a correction. An ordinary append never writes one.
- How the projections and the state of the consumers handle an event at an earlier
  position: the replay, the queues and the pacer.
- Time ranges when a correction has a later `recorded_at` than its neighbors. The search
  for the first position of a time (below) needs the times in the order of the positions.
  A correction that is recorded later breaks that order, so a time range then needs an
  index on `recorded_at`.
- The order is not the order of the commits. A time range must be checked with a clock
  step back and with corrections.
- The value in JavaScript without `Number`, and the replay.
- The full system (step 3 of "Benchmark plan"), on the build branch, before the merge.

"Corrections (issue #28)" (2026-12-21) gives the conflicts of a correction and the questions
for the developer.

### Method (set 2026-12-14, before the first run)

The steps of "Benchmark plan" get two designs more. The other designs stay in the same run,
so each comparison is inside one run.

- **Step 1** (`make bench-micro STEP=event-id`).
  - Part a: `nextval_numeric`, the `nextval()` of a cache of 1, as `NUMERIC`.
  - Part b: `numeric_int`, a `NUMERIC` key with the integers of a sequence, and
    `numeric_frac`, the same key and appends on a log with fractional positions. The append
    of both designs writes the next integer. Each table of the design has a `NUMERIC` key.
- **Step 2** (`make bench-micro STEP=event-id-reads`). `numeric_int` and `numeric_frac`
  read their own log, projection and queue. A time range uses the first position of the
  time: the search of `bigint_search` on the integers, then the lowest position after the
  integer before it. Each design must return the rows of `uuid`.
- **Fractional positions** (`numeric_frac`). In each tenth block of 100 events, the 99
  events after the first event of the block are a batch at fractional positions after it.
  The 999 events after the middle event are one batch of 999. Thus about 10 % of the events
  have a fractional position, with up to 11 decimals, and 999 have up to 111 decimals. The
  times stay in the order of the positions. The other events have integers.
- **Rounds of step 2.** 20 measured rounds, not 40, so that one run ends in the time of the
  night. A read of more than 2 seconds keeps 10 rounds of 1 call.
- **Sizes.** The size of each table with its indexes, at 1 and 10 million events. Step 2
  also records the number of fractional positions, the most decimals, and the mean size of
  the key of `numeric_frac`.
- **Host.** sds-01, reserved CPUs 4 to 6 in `bench.slice` (RFC 0061), 1 GiB for the
  database. The load gate is 8.

### Limits (set 2026-12-14, before the first run)

These limits are provisional (SOP 0006). They do not change after a run.

- **Validity.** The control limits of "Limits" apply: the median ratio of `control` over
  the reference is from 0.98 to 1.02. If not, the comparisons of that part or read are not
  evidence. Each design returns the rows of `uuid`, and each copy has the same number of
  rows. If not, the run fails.
- **Comparison.** As in "Limits": only inside one run, and a design is cheaper or dearer
  only when the p25 to p75 of its ratio does not include 1.00.
- **No upper limit for the NUMERIC designs.** The issue sets no threshold of overhead. The
  results give the time, the ratio to `uuid` and to `bigint_clock` or `bigint_search`, and
  the sizes. The developer decides.
- **Runs.** The run order is: a proof of step 2 with `SIZES=1` (not evidence), run a of step
  1, run a of step 2, then run b of step 1. Run b of step 2 waits for a later session if the
  time of the night is used. Each run is recorded, also a run that is not valid.
- **Stop.** The session stops at 06:30 CET on 2026-12-15, and restores all CPUs of sds-01.

### Change before run c of step 2 (set 2026-12-15, before run c)

Run b of step 2 stopped at 10 million events: the kernel stopped the server process (signal
9) while it wrote the `numeric_int` log. The build of a log sorts and hashes 10 million rows,
with `work_mem` of 256 MB and a hash multiplier of 2, in a container of 1 GiB. Run a of step 2
ended with the same settings, so the margin is small. Run a has 2 controls outside the range,
so "Runs" permits a third run.

- **Build.** `work_mem` is 64 MB and `hash_mem_multiplier` is 1 while the tables are built.
  Both return to the default before the reads. The reads do not change.
- **Run c:** `node .agents/qa/swarm.js micro event-id-reads rfc0056-numeric-reads-c --cpuset
  4-6 --cgroup-parent bench.slice --max-load 8`.

### Results of the NUMERIC runs (2026-12-14 and 2026-12-15)

All runs are on sds-01, on the reserved CPUs 4 to 6 with no CPU quota, and 1 GiB for the
database. The method was set in commit 55571c7, before the proof. The raw reports are in
`.agents/benchmarks/micro/`. The append times are lower than in run a of step 1 above,
because that run had a quota of 0.5 CPU.

| Run                                   | Commit  | Start (UTC)      | Minutes | Load at start, end | Valid controls |
| ------------------------------------- | ------- | ---------------- | ------- | ------------------ | -------------- |
| `rfc0056-numeric-reads-smoke` (proof) | 73ebefd | 2026-12-14 22:04 | 21      | 3.44, 8.92         | 8 of 8         |
| `rfc0056-numeric-a` (step 1)          | 73ebefd | 2026-12-14 22:29 | 20      | 4.66, 8.64         | 3 of 4         |
| `rfc0056-numeric-reads-a` (step 2)    | 73ebefd | 2026-12-14 22:54 | 61      | 5.32, 2.56         | 14 of 16       |
| `rfc0056-numeric-b` (step 1)          | 73ebefd | 2026-12-14 23:55 | 21      | 1.58, 2.29         | 4 of 4         |
| `rfc0056-numeric-reads-b` (step 2)    | 73ebefd | 2026-12-15 00:19 | 24      | 0.94, failed       | none, failed   |
| `rfc0056-numeric-reads-c` (step 2)    | a875475 | 2026-12-15 00:50 | 66      | 0.36, 2.37         | 16 of 16       |

- **Proof.** The step ends, and all controls are in the range. It is not evidence.
- **Step 1, run a.** The control of the batch append is 1.020 (limit 1.02), so the batch
  comparisons of run a are not evidence. Run b is their result.
- **Step 2, run b.** The kernel stopped the server process at 10 million events, while it
  built the `numeric_int` log. It wrote no report (see "Change before run c of step 2").
- **Step 2, run c.** It is the result of the two reads at 10 million events whose controls
  in run a are outside the range: log growth (1.05) and assignment (0.96). It repeats run a
  in the other 14 reads: each median ratio differs by 0.04 at most, except the statistics of
  assignment at 1 million events: the NUMERIC designs give 1.05 and 1.06 in run a, and 1.13
  and 1.16 in run c.
- **Rows.** Each design returns the rows of `uuid` in each read, and each copy has the same
  number of rows.
- **Positions of `numeric_frac`.** 99,900 of 1 million and 990,900 of 10 million events
  have a fractional position. The most decimals are 111. The key takes 7.4 bytes on average.

#### Step 1: the ID and the append

Run a is the result, except the batch, where it is run b. Each ratio is to `uuidv7` or
`uuid`, with its p25 to p75. The verdicts follow "Comparison".

| Part                      | Reference | `bigint_clock`   | `numeric_int`    | `numeric_frac`   |
| ------------------------- | --------- | ---------------- | ---------------- | ---------------- |
| The ID, 1 session         | 0.95 µs   | 0.27 (0.26–0.27) | 0.36 (0.35–0.36) | as `numeric_int` |
| The ID, 8 sessions, CPU   | 0.99 µs   | 0.39 (0.37–0.40) | 0.53 (0.52–0.55) | as `numeric_int` |
| Append alone              | 91 µs     | 1.00 (0.93–1.09) | 1.05 (0.95–1.12) | 1.01 (0.92–1.09) |
| Append in a batch (run b) | 91 µs     | 0.90 (0.85–0.99) | 0.93 (0.84–0.99) | 0.94 (0.87–1.02) |

- In the rows of the ID, `bigint_clock` is `nextval_1` and `numeric_int` is
  `nextval_numeric`: the same sequence with a cast to `NUMERIC`. The cast adds about 0.09
  µs. One ID of `nextval_numeric` is 0.4 % of a single append.
- **Append alone.** Each number key is equally fit with `uuid`, in runs a and b.
- **Append in a batch.** `bigint_clock` and `numeric_int` are cheaper, and `numeric_frac`
  is equally fit.

#### Step 2: the reads

Run a is the result, except the two reads marked c. Each ratio is to `uuid`, with its p25
to p75. The last column is the median of `numeric_int` and of `numeric_frac` over
`bigint_search`, in the same run.

| Read                     | Events | `bigint_search`  | `numeric_int`    | `numeric_frac`   | Over `bigint_search` |
| ------------------------ | ------ | ---------------- | ---------------- | ---------------- | -------------------- |
| Timeline, short root     | 1M     | 0.98 (0.94–1.02) | 1.02 (0.99–1.03) | 1.07 (1.07–1.08) | 1.04, 1.09           |
| Timeline, typical root   | 1M     | 0.98 (0.95–0.99) | 1.01 (0.98–1.02) | 1.05 (1.01–1.06) | 1.03, 1.07           |
| Timeline, long root      | 1M     | 0.96 (0.96–0.96) | 1.06 (1.06–1.06) | 1.10 (1.10–1.11) | 1.11, 1.15           |
| Roots, first page        | 1M     | 1.07 (1.07–1.07) | 1.15 (1.15–1.15) | 1.17 (1.17–1.17) | 1.07, 1.10           |
| Roots, page 100          | 1M     | 1.10 (1.10–1.10) | 1.15 (1.14–1.15) | 1.18 (1.17–1.18) | 1.04, 1.07           |
| Statistics of events     | 1M     | 1.02 (1.02–1.02) | 1.13 (1.13–1.13) | 1.15 (1.15–1.15) | 1.11, 1.13           |
| Statistics of log growth | 1M     | 1.03 (1.03–1.04) | 1.02 (1.02–1.02) | 1.02 (1.02–1.03) | 0.99, 0.99           |
| Statistics of assignment | 1M     | 1.08 (1.02–1.10) | 1.05 (0.98–1.08) | 1.06 (0.94–1.08) | 0.98, 0.97           |
| Timeline, short root     | 10M    | 1.00 (0.98–1.00) | 1.04 (1.02–1.08) | 1.08 (1.08–1.08) | 1.04, 1.08           |
| Timeline, typical root   | 10M    | 1.00 (1.00–1.01) | 1.11 (1.11–1.11) | 1.13 (1.13–1.14) | 1.11, 1.13           |
| Timeline, long root      | 10M    | 1.00 (1.00–1.01) | 1.11 (1.11–1.11) | 1.12 (1.12–1.13) | 1.11, 1.12           |
| Roots, first page        | 10M    | 1.11 (1.11–1.11) | 1.14 (1.14–1.14) | 1.19 (1.19–1.19) | 1.03, 1.07           |
| Roots, page 100          | 10M    | 1.11 (1.11–1.11) | 1.16 (1.16–1.17) | 1.18 (1.18–1.19) | 1.05, 1.07           |
| Statistics of events     | 10M    | 1.00 (0.98–1.01) | 1.10 (1.07–1.12) | 1.11 (1.07–1.14) | 1.09, 1.10           |
| Statistics of log growth | 10M, c | 1.24 (1.07–1.35) | 1.20 (1.03–1.31) | 1.28 (1.15–1.47) | 0.97, 0.97           |
| Statistics of assignment | 10M, c | 0.97 (0.81–1.04) | 0.97 (0.83–1.06) | 1.01 (0.88–1.05) | 1.00, 1.00           |

- **`numeric_int`.** Dearer than `uuid` in 12 of 16 reads, by 2 to 20 %. Against
  `bigint_search` it is dearer by 3 to 11 % in the timelines, the roots pages and the
  statistics of events. In the other statistics the ratio is 0.97 to 1.00. A `NUMERIC`
  key compares more slowly than a `BIGINT` or a `UUID` key.
- **`numeric_frac`.** Dearer than `uuid` in 14 of 16 reads, by 2 to 28 %, and dearer than
  `numeric_int` by 0 to 7 % more. The fractional positions cost a little more in each read.
- **Statistics of log growth at 10 million events.** Each number key is dearer than `uuid`
  in run c, by 20 to 28 %, and has a wide p25 to p75. This read takes 2.6 seconds and has 10
  rounds of 1 call.
- **No upper limit applies** to the NUMERIC designs (see "Limits" of this section).

#### Sizes of the NUMERIC keys

Each size is the table with its indexes, in MB, from step 2.

| Table             | 10M, UUID | 10M, `BIGINT` | 10M, `numeric_int` | 10M, `numeric_frac` |
| ----------------- | --------- | ------------- | ------------------ | ------------------- |
| Log               | 3,426.6   | 3,340.3       | 3,340.3            | 3,349.0             |
| `aggregates`      | 1,877.5   | 1,714.2       | 1,546.1            | 1,561.5             |
| `consumer_queues` | 3,173.5   | 2,990.6       | 2,990.4            | 2,997.1             |
| Sum               | 8,477.6   | 8,045.1       | 7,876.8            | 7,907.6             |
| Change to UUID    |           | −5.1 %        | −7.1 %             | −6.7 %              |

- At 1 million events the sums are 849.6, 806.6, 789.8 and 793.1 MB, the same changes.
- A `NUMERIC` integer of up to 8 digits takes 5 to 7 bytes, less than the 8 bytes of a
  `BIGINT`. This makes the projection 10 % smaller than with `BIGINT`. The log and the
  queues have the same size, because the alignment of the rows uses the bytes that the key
  does not use.
- The fractional positions add 8.7 MB to the log and 15.4 MB to the projection at 10
  million events.

#### NUMERIC against uuid and bigint

| Subject          | `numeric_int` against now (UUID)      | `numeric_int` against option B (`BIGINT`) | `numeric_frac` against `numeric_int` |
| ---------------- | ------------------------------------- | ----------------------------------------- | ------------------------------------ |
| Order            | Does not depend on the clock          | The same                                  | Corrections at exact positions       |
| Cost of the ID   | Cheaper: 0.36, and 0.53 of the CPU    | Dearer by about 0.09 µs                   | The same                             |
| Append           | Equally fit alone, cheaper in a batch | The same ratios to `uuid`                 | Equally fit                          |
| Timelines        | Equally fit to dearer by 11 %         | Dearer by 3 to 11 %                       | Dearer by 1 to 5 %                   |
| Roots pages      | Dearer by 14 to 16 %                  | Dearer by 3 to 7 %                        | Dearer by 2 to 4 %                   |
| Statistics reads | Equally fit to dearer by 20 %         | The same, except events: dearer by 9-11 % | Dearer by 0 to 7 %                   |
| Size             | 7.1 % smaller                         | 2.1 % smaller                             | 0.4 % larger                         |

- Not measured: the full system, the correction entry points, the reconciliation of the
  projections and the consumers, and time ranges with corrections recorded later or with a
  clock step back (see "Open design items").
- The developer decides between now, option B and the NUMERIC key.

## Corrections (issue #28)

[Issue #28](https://github.com/superhero/eventlog/issues/28) of the developer (2026-12-21)
chooses the `NUMERIC` key (see "Decision"). It also tells how a correction works:

- A correction goes between two events with exact positions, also after a later event is
  published.
- A correction uses the usual flow: publication, queue assignment and consumer
  notification. Its ID gives its place in the history. The publication makes it available
  to the subscribed consumer groups.
- The issue proposes a regression test: a late correction gets to the consumer group, and
  shows at the correct position in the history.

### The evidence

- The numbers of the issue agree with "Results of the NUMERIC runs". The read costs of the
  issue are against `BIGINT`. Against the UUID of now, the roots pages are 14 to 16 % dearer.
- No run measured the write of a correction. `numeric_frac` appended integers, and its
  times stay in the order of the positions (see "Method" of "NUMERIC event ID (issue #4)").
- Against option B, the gain of the `NUMERIC` key is only the corrections.

### The position

The issue gives the example 1.5 between 1 and 2. The rule of "The rule for a position"
gives 1.1 at that place, and issue #4 excludes midpoints. This RFC uses 1.1 until the
developer answers question 1 of "Questions about corrections".

### Conflicts

A live projection applies the events in commit order, and a replay applies them in event ID
order. ADR B02 makes the two orders equal. A correction breaks that rule, because its ID is
lower than the IDs of events that committed before it. The conflicts below are in three
classes. The files are those of the code of 2026-12-21.

**Class 1: the code of now changes or drops a correction.**

- **No entry point.** `log_insert` makes the ID (`lineage/0024-log-insert-group-locks.sql`).
  No caller can give a position (SOP 0002, step 3).
- **Connection.** The trigger gives a new ID to an event when its connection ID is higher
  than its event ID (`lineage/0066-on-event-appended.sql`). A correction from a later
  connection then loses its position.
- **Idempotent contract.** The append skips an idempotent event that the root has
  (`sql/5-procedure.sql`, `aggregate_root_event_id` in `sql/3-functions.sql`). The caller
  then gets the ID of the event that exists.
- **Place in the queue.** The queue order is the event ID order
  (`lineage/0150-consumer-queues-next-waiting.sql`,
  `lineage/0057-consumer-queues-assign-waiting.sql`, and the term "Consumer group queue" in
  the ubiquitous language). A published correction goes before the events after its position
  that wait, and after those that are assigned.
- **Pacer.** The step compares a due time with the time of the lowest event ID that waits
  (`lineage/0057-consumer-queues-assign-waiting.sql`). A correction has a low ID and a late
  time.

**Class 2: a check or a constraint fails, or a read gives a wrong result.**

- **Contract.** `qa/replay-order.js` fails when the contract was registered after the
  position. A replay in ID order fails too, in the validation of the contract
  (`sql/5-procedure.sql`). The insert into the projection (`sql/4-triggers.sql`) fails only
  when no contract of the aggregate is registered before the position.
- **Connection.** The foreign key on `connection_id` is not deferrable
  (`sql/2-tables-and-indexes.sql`). A replay in ID order inserts the correction before its
  connection exists. The foreign key of the contract is deferrable.
- **Time ranges.** The search for the first position of a time needs the times in the order
  of the positions (see "Open design items"). A late correction breaks that order.
- **Roots page.** The created and the updated time come from the first and the last event ID
  of the root (`lineage/0161-aggregate-read-roots.sql`). A correction before the first event
  gives a created time after the updated time.

**Class 3: only a rule of a document breaks.**

- ADR B02: for one aggregate or one consumer group, the replay order is the commit order,
  and an event comes after each event that its append could see. The full replay is not
  built, so no check finds this.
- ADR B05: the "connection registered" event gets an ID before the event that needed it.
- ADR B01: clients only append events.
- Chapter 4 of the handbook: the same events in the same order always give the same
  projections.
- The system does not reconcile the state of a consumer. A consumer that keeps an ordered
  state gets the correction after the events that it already handled.

### What is compatible

- The `event queued` and `event assigned` events of a correction get usual integers. Thus the
  queue replays the same, and the rule of `qa/replay-order.js` for queued events holds.
- The matched groups are stored in the event, so a replay does not match them again.
- The `aggregates` projection is a plain insert. The timeline sorts by event ID
  (`lineage/0162-aggregate-read-events.sql`), so the correction shows at its position.
- No ID and no reference of another event changes.

### Risks of the key, also with no correction

- **Text form.** `1.10::NUMERIC::TEXT` is `1.10`, and it is equal to `1.1`. As text, `'10'`
  sorts before `'9'`. The event ID is text in these places:
  - the roots of the coordination events (`lineage/0035-log-insert-and-queue.sql`,
    `lineage/0057-consumer-queues-assign-waiting.sql`)
  - JSON keys and their order
  - the text comparisons of `qa/replay-order.js`
  - the key of the guide "Prevent a second side effect"

  Thus the key needs one canonical form: `scale = min_scale`, and `event_id < 'Infinity'`,
  which also rejects `NaN`.
- **JSON number.** `jsonb_build_array` makes a `NUMERIC` a JSON number
  (`lineage/0044-event-notification-form.sql`). `JSON.parse` then gives a `Number`
  (`src/sdk/notifications.ts`). The ID must be text in each payload. The SDK types are
  `string` already.
- **Schemas.** The system contracts have a UUID pattern for `event_id` (`sql/9-init.sql`).
- **Bounds.** The UUID bounds `ffffffff-...` and `00000000-...` have no `NUMERIC` equal
  (`lineage/0057-consumer-queues-assign-waiting.sql`). The build uses `'Infinity'` and `0`,
  which the CHECK of the key keeps out of the log.
- **Channel.** The notification channel is `consumer_` and the consumer ID
  (`lineage/0062-consumer-queues-notify.sql`). The consumer ID is an event ID. A sequence
  value is easy to find, and `LISTEN` needs no privilege. Option B has the same risk.
- **Rule of a position.** It exists only in JavaScript (`between()` in `qa/backlog.js`). A
  correction needs it in SQL.
- **Locks.** The positions are global, and the locks are for each aggregate or group. Only
  the primary key stops two equal positions. The retry wrapper catches only `40P01` and
  `55P03` (SOP 0002, step 4).

### Questions about corrections

Each recommendation is the recommendation of Claude Code, not an answer of the developer.

| #   | Question                     | Options                                                                                                                                                              | Recommendation                                                                                       |
| --- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 0   | Order of the work            | (a) Answer questions 1 to 6, then approve the build. (b) Approve the build of the key now, with integers only.                                                       | (a). The answers cost little, and the gain of the key is only the corrections.                       |
| 1   | Who gives the position       | (a) The caller names the event before it, and the system calculates the position with the rule. (b) The caller gives the exact position.                             | (a). The example of the issue then gets 1.1.                                                         |
| 2   | Which events                 | (a) Only aggregates that are not system aggregates, with the contract in force at the position, never an integer, never after the last event. (b) No limit.          | (a). The system projections then keep ADR B02. An idempotent event that the root has gives an error. |
| 3   | Connection (ADR B05)         | (a) Keep the reference: the foreign key becomes deferrable, and the trigger keeps the position. (b) No connection on the row, and a system event records the writer. | (a). The foreign key of the contract is the precedent.                                               |
| 4   | Place in the queue           | (a) Event ID order, as the term says now. (b) Publication order, with a second order column.                                                                         | (a). Issue #4 excludes a second order column.                                                        |
| 5   | Time ranges                  | (a) By position: the search uses integers only, with no index on `recorded_at`. (b) By recorded time, with a B-tree index that is not measured.                      | (a). The BRIN index was removed (see "Step 2: times").                                               |
| 6   | Two corrections at one place | (a) One advisory lock for all corrections. (b) A retry after a key conflict.                                                                                         | (a). Corrections are rare, and step 4 of SOP 0002 stays the same.                                    |

These rules need no new decision:

- A correction is a separate entry point with its own permission role (ADR C04). Issue #4
  asks for authorized correction entry points, and no correction through an ordinary append.
- The notification form does not change (issue #28). A fractional ID shows a correction.

### The regression test

Events 1, 2 and 3 of one root are published. Then a correction is published after event 1.

- pgTAP proves the `event queued` row, the position between events 1 and 2 (1.1 with the
  rule, see question 1), the timeline order 1, the correction, 2, 3, and that no other ID
  changed.
- A probe or an SDK scenario proves that a consumer on a different connection gets the
  notification (SOP 0021, step 1).
- The rules of `qa/replay-order.js` hold on a log with the correction.
- An ordinary append cannot give a position.

### Documents that change with the build

ADR B02, ADR B05, SOP 0002, RFC 0055, the ubiquitous language and chapters 3 and 4 of the
handbook change with the build, not now (SOP 0014, rule 6).

## Decision

Decision of the developer (2026-12-21, [issue #28](https://github.com/superhero/eventlog/issues/28)):
the `NUMERIC` key. The issue says: "I recommend PostgreSQL `NUMERIC` for `event_id`. It
supports both ordinary sequence values and exact positions between consecutive IDs in a
single ordering scheme."

- Option B is not built. The proposal of 2026-12-12 below stays as the record.
- Points 2 and 3 of that proposal are the proposal for the build of the `NUMERIC` key, and
  the build approval covers them. They are not a decision of the developer. Point 2, no
  index on `recorded_at`, depends on question 5 of "Questions about corrections". Point 3,
  the created time from the log row of the first event, makes the roots pages 14 to 16 %
  dearer than now with the `NUMERIC` key.
- Point 5 applies too: step 3 runs as a gate on the build branch, before the merge, with
  `statistics_read_assignment` at 1 million events. It compares the `NUMERIC` key against
  now. As in "Limits" of "NUMERIC event ID (issue #4)", it has no upper limit for the
  `NUMERIC` key. The developer reviews the results before the merge.
- The build needs an approval of the developer. Issue #28 names the choice of the key, not
  the build. Question 0 of "Questions about corrections" asks which comes first.

### Build (2026-12-22)

- **Approval.** The developer approved the build in the session of 2026-12-22: "yes ofc you
  have my confirmation". The developer gave no answer to questions 1 to 6, so the build takes
  option (b) of question 0: integers only. Corrections stay with their own item.
- **Branch.** `rfc0056-numeric-key`. Commits: `bf65089` (the statistics read in the capacity
  workloads), `ec53c37` and `4ce24bf` (the time in `recorded_at`), `0470560` and `2cfd046` (the
  `NUMERIC` key from the sequence `log_event_id`, cache 1), `c07872b` (the benchmarks),
  `db51da2` (the documents), and the fixes of the review after them.
- **Deviations from the plan of the build:**
  - `log_insert` sets no time. The default of `recorded_at` is evaluated at the insert, after
    the lock, which is the same.
  - `event_id_lower_bound` is a search on the integer IDs. With a fractional ID it can return
    no ID; the item of the corrections notes it.
  - The stand-in IDs of the tests are integers above the event IDs: 10^12 + n in pgTAP,
    10^13 + n in the capacity harness.
  - The microbenchmark steps `event-id` and `event-id-reads` are retired. This RFC keeps their
    results.
- **Timeout of `schedule-skip` (2026-12-22).** In `make bench-micro` with the steps
  `validation`, `closed-check`, `live-waiting` and `schedule-skip`, one call of
  `qa_micro_schedule_run` passed the statement timeout of 600 s. The same sequence fails the
  same way at `main` (`e673b75`, the UUID key), in the idempotent lookup of
  `log_insert_and_queue_due` (`aggregate_root_event_id`). Thus the fault is not of the build.
  `schedule-skip` alone passed on the branch in 935 s, with calls of 2.2 to 3.9 s. The cause:
  `aggregate_root_event_id` (`sql/3-functions.sql`) gets a generic plan after 5 calls. The
  steps `closed-check` and `live-waiting` publish with root `1`, so one root of a partition has
  tens of thousands of events. For it, the generic plan is a merge join that reads `log` from
  its start: about 45 ms for each call, against 0.15 ms with a custom plan. It is a defect of
  `main`, not of the build, and the item `idempotent-probe-planning` fixes it on `main`. The
  cells of step 3 append events that are not idempotent, so it does not change them.
- **Merge into `main` (2026-12-25).** The developer approved the merge in the session of
  2026-12-25: "yes on all", to three questions, of which one was this merge. The question gave
  the cost: 0.1 to 0.2 ms for each read of two admin lists, and 2 to 5 % more CPU for a
  publication with a long history. A later full run gives up to 13 % in some cells ("Full
  profile on `main` after the merge (2026-12-25)"). `make check-deep` passed on the merged tree
  (`d187f64`). The capacity reference `main-2026-12-23b` has the UUID key, so it is no
  reference for `main` now.
- **Merge of `main` into the branch (2026-12-24).** The merge commit is `158ec1a`. `main` had
  code that read the time from a UUIDv7, cast IDs to UUID or sorted them as text: the lifecycle
  report and the queue statistics of the capacity seeds. The commit message has the list. Only
  local smokes ran after the merge, with no result for a comparison.
- **A cheaper unassigned list (2026-12-24, one local container, not a benchmark).** With 1
  million events and 500,000 unassigned rows, the plan of 100 rows took 0.29 ms and 404
  buffers. With an index on `(event_id)` that includes `recorded_at`, it took 0.29 ms and 305
  buffers. With the time copied into `consumer_queues`, it took 0.09 ms and 92 buffers, but each
  publication then writes 8 more bytes for each queue row. No change is clearly right, so none
  is proposed.

#### Method of step 3 (2026-12-22, before any run)

- **Sides.** A is `bf65089`: the UUID key, with the workload of the statistics read. B is the
  head of the branch `rfc0056-numeric-key`.
- **Cells** (`--only`): the six of "Benchmark plan" (`append-distinct`, `append-shared`,
  `publish-no-subscriptions`, `publish-distinct-groups`, `publish-history-1000000`,
  `lifecycle-history-1000000`), the two unassigned reads
  (`unassigned-read-history-1000000`, `unassigned-read-history-1000000-unfinished-10000`),
  the dead-letter read (`dead-letters-read-history-1000000-unfinished-10000`), and the
  statistics read (`statistics-assignment-read-history-1000000`).
- **Order.** A, B, A, B, in one reservation. Then the full capacity profile of B, one time.
- **Host.** sds-01, through the adapter, `--cpuset 4,12 --cgroup-parent bench.slice`, no
  quota, 1 GiB, with the reservation of SOP 0019. Two clean worktrees, at `bf65089` and at the
  head, with `.agents` linked and the mode `go+rX`. The stage `images` runs before each side.
  The templates of both sides are built in the session. `make bench-clean` never runs: the
  data of sds-01 is not disposable.
- **Validity.** The flags of SOP 0006, step 6, decide each metric. A report with an
  environment problem is not evidence. Both sides have the same row counts and the same
  plan summary of each read. The statistics read counts the same number of assignments on
  both sides.
- **Comparison.** For each cell: the rate, the database CPU for each event, the p95 and the
  p99, with the ratio of B over A. The noise of a cell is the larger difference between the
  two runs of one side. B is cheaper or dearer only when the ratio is outside the noise in
  both pairs. If not, the sides are equally fit.
- **Limits.** No upper limit for B. The developer reviews the results before the merge.
- **Not measured.** The path of the due drain.

#### Results of step 3 (2026-12-22)

- **Runs.** sds-01, `--cpuset 5,13 --cgroup-parent bench.slice`, no quota, 1 GiB, through the
  adapter of `main` for runs at the same time. Side A is `13759d9`, and side B is `701c4f1`.
  These are `bf65089` and `6ac3aee` with the commit `1bf35b7` of `main` added to each. That
  commit reads the image tag from `QA_POSTGRES_IMAGE`. It changes the Makefile (the image
  tag), six files in `qa/` and one feature file. It does not change `sql/`, the lineage, the
  Dockerfile or `qa/capacity.js`, and its patch is the same on both sides.
- **Deviations from the method.**
  - The CPUs are 5,13, not 4,12.
  - The runs have neighbors: runs of other items ran on the other CPU pairs at the same time.
    SOP 0019 on `main` has the rules, in "Runs at the same time" (commits `1195ce2` and
    `d0e56e4`). The branch does not have that section. The A/B result comes only from the
    interleaved pairs.
  - Each run worktree had a copy of `.agents/qa` of `main`, not a link. The adapter reads
    the workloads from the `qa/` next to it.
  - The adapter changed between A1 and B1. A1 ended at 17:17:30 UTC, and the new copy came
    at 17:19:06. The change removes the refusal of a pinned benchmark at a load above 12 (rule
    8 of SOP 0019, on `main` from 16:51 UTC). B1 started at a load of 12.17, so the adapter of
    A1 refuses it.
  - Two full runs of B, not one. The first failed (below). The rule of "Runs" in "Limits"
    permits a run again.
- **Neighbors and load.** Each receipt has the label "with neighbors".

| Run                             | Receipt    | Start (UTC) | Load at start | Load at end | Neighbor CPUs    | Status   |
| ------------------------------- | ---------- | ----------- | ------------- | ----------- | ---------------- | -------- |
| A1 `rfc0056-step3-a1`           | `7d4d2f89` | 17:04       | 4.77          | 13.95       | 4,12, 6,14, 7,15 | complete |
| B1 `rfc0056-step3-b1`           | `d03c92c2` | 17:19       | 12.17         | 2.70        | 4,12, 7,15       | complete |
| A2 `rfc0056-step3-a2`           | `c4178732` | 17:33       | 2.14          | 12.70       | 7,15             | complete |
| B2 `rfc0056-step3-b2`           | `e0b0b1be` | 17:44       | 11.78         | 2.39        | 7,15             | complete |
| B full `rfc0056-step3-b-full`   | `eacdd368` | 17:55       | 1.99          | 10.45       | 7,15             | failed   |
| B full `rfc0056-step3-b-full-2` | `13afd9cb` | 18:19       | 1.24          | 10.08       | 4,12, 6,14, 7,15 | complete |

- The load at the start was 12 for B and 2 to 5 for A. The load at the end was the
  reverse. The host counters of the receipts show the same neighbor load for A2 and B2, and
  more disk load for A1 than for B1. The I/O pressure and the nvme read are of the host. Each
  run read 34 to 52 GB itself.

| Run | CPUs 0-3,8-11 busy | 4,12 busy | 6,14 busy | 7,15 busy | I/O pressure | nvme read | Core 5 throttle |
| --- | ------------------ | --------- | --------- | --------- | ------------ | --------- | --------------- |
| A1  | 27.7 %             | 24.2 %    | 5.6 %     | 16.0 %    | 24.4 %       | 254 GB    | 5.0 s           |
| B1  | 27.8 %             | 12.3 %    | 0.1 %     | 38.6 %    | 14.1 %       | 151 GB    | 9.8 s           |
| A2  | 28.3 %             | 0.1 %     | 0.0 %     | 40.4 %    | 4.0 %        | 48 GB     | 9.8 s           |
| B2  | 27.7 %             | 0.1 %     | 0.0 %     | 37.0 %    | 4.4 %        | 35 GB     | 10.7 s          |

- The neighbor on 4,12 was the microbenchmark step `dead-letter-sort --sizes 10` (run
  `b36f5829`). The second full run of B also had a bench run on 6,14 (`77899cec`, 19:19:38
  to 19:20:27).
- **Validity.**
  - No run of the pairs has an environment problem. The failed full run has its failure as a
    problem. Each run of the pairs is at the memory limit, with 181,184 to 347,530 limit events
    and 34 to 52 GB read. SOP 0019, step 6, records this as a fact.
  - The plans are the same on both sides in their indexes. The unassigned list of B has one
    more node.
  - The statistics read counts 95,890 assignments in the last 7 days on A and 96,039 on B
    (0.16 % apart). Each side built its seed at its own time, so the window moved. This is a
    deviation from the rule of the method, so its verdict is for information only.
- **Method of the verdicts.** `make bench-compare` gives no verdict, because the two sides
  have a different `seed_version`. A script took the median of the repetitions of each cell
  and the flag rules of SOP 0006, step 6. The noise of a side is 1 - min/max of its two
  medians, and the noise of a cell is the larger of the two sides. The table is
  `.agents/benchmarks/capacity/rfc0056-step3-verdicts.txt`. Its counts (76, 13, 17) are before
  the review: the review moved the rate of the statistics read at 4 writers from equally fit to
  not valid.
- **Verdicts.** Of 120 metrics, 14 have no value: the CPU for each event of the reads, and the
  p95 and the p99 of the statistics read at 4 writers. Of the other 106: 75 equally fit, 14
  not valid, 17 B dearer and 0 B cheaper. The 17 are 12 of the unassigned list, 2 of the
  dead-letter list, 1 of the statistics read (for information only), and 2 of
  `publish-history-1000000` (the CPU at 1 and 2 writers).
  - **Not valid (14).** `generator_limited` makes 9 not valid: the dead-letter list at 4
    writers (all four runs), and the unfinished unassigned list at 2 and 4 writers (A1 and A2
    only). With the flag only on A, the rate of A is a lower limit, and B/A is at most 0.59 to
    0.63 there. The p95 and the p99 of the statistics read have too few samples (4). The rate
    of the statistics read at 4 writers is 0 on each side (1).
  - **Unassigned list** (`unassigned-read-history-1000000` and its `unfinished-10000` form):
    B dearer in each valid metric. The rate is 0.68 to 0.78 of A, and the p95 is 1.23 to
    1.42 times A. The read now takes the time of each row from the log. The plan of B has a
    new node, "Index Scan using log_pkey" with 50 loops. The buffers are 228 (B) against 5
    (A) in the first form, and the plan takes 0.093 ms (B) against 0.019 ms (A). The buffers
    and the node do not depend on the load.
  - **Dead-letter list** (`dead-letters-read-history-1000000-unfinished-10000`): the rate is
    0.88 to 0.94 of A at 1 and 2 writers. B is dearer.
  - **Statistics read**, 1 writer, for information: the rate is 0.86 to 0.87 of A. The log
    of B has 24,406 pages against 23,282 (4.8 % more). The p50 is 355 to 378 ms (B), and 439
    ms in one repetition, against 308 to 339 ms (A).
  - **Publication with history** (`publish-history-1000000`): about 2 to 5 % more CPU for
    each event at 1, 2 and 4 writers. This is at the limit of the resolution. At 1 writer the
    third B run agrees (2227). At 2 writers it does not (2943, below both medians of A). At 4
    writers the ratio is 1.024 against a noise of 0.024.
  - **Appends and the other publications**: equally fit. The resolution is 4 to 8 % for the
    CPU and 9 to 15 % for the rate. Each of the 12 CPU ratios of the appends is above 1 (1 to
    3 % in pair 2).
  - The statistics read at 4 writers had 60 statement timeouts in each run, on both sides.
    The reader has a statement timeout of 1,000 ms (`qa/capacity.js`), and the read takes
    0.31 to 0.44 s at 1 writer on 2 CPUs.
- **Timeouts of the first full run of B.** Two events, each with SQLSTATE 57014:
  - 17:59:20, `publish-history-1000` at 2 writers: two appends of the writers ended with a
    statement timeout. The run continued. The window took 5.86 s, the drain 1,100 ms
    against 24 ms in other cells, and the I/O pressure grew by 1.47 s against 0.52 to 0.68 s.
    The CPU pressure was the same.
  - About 18:05:22 to 18:05:32, `publish-history-10000000` at 2 writers (measurement 47, not
    in the report): one confirmation of a consumer ended with a statement timeout. The rule
    "every confirmation succeeds" stopped the run. The cell is inferred from the order of the
    cells in the second run, the clone time of 19 to 24 s and the stop time. The output of
    the run is gone.
  - The same run had a third stall with no error: 17:58:37, `publish-patterns-10000` at 1
    writer, a window of 5.98 s and a drain of 1,102 ms.
- **Evidence for the timeouts.**
  - The writer, reader and consumer connections have a statement timeout of 1,000 ms and a
    lock timeout of 750 ms. One lock wait above 750 ms gives 55P03, not 57014. Thus no lock
    wait was above 750 ms. A shorter wait at the end of a statement is not excluded.
  - The p99 of `publish-history-1000` at 2 writers was 11.3 ms. Its lock numbers are normal:
    15,117 calls in 14,057 ms, against 15,823 to 16,920 calls in about 13,100 ms in the
    second run. `pg_stat_statements` counts only the statements that completed, so these
    numbers cannot show the statements that ended with the timeout.
  - `publish-history-10000000` at 2 writers is near the timeout also in the second run: 126.6
    events/s and a p99 of 303 ms, with the memory at 1,023 of 1,024 MiB.
  - The neighbors were `2032218a` (`aggregates`, 1 GiB, until 17:59:48) at 17:59:20, and
    `c091d962` (`aggregates`, 4 GiB, from 18:00:10) at 18:05. The load at the end was 10.45.
  - No complete report of `main` has an error in these cells, but each ran at 0.5 CPU. Three
    earlier runs with the UUID key stopped on the same rule, at 0.5 CPU and in other cells:
    `rfc0027-step1-new-seeds`, `rfc0027-step4-after-fix` and `rfc0033-p5-confirm`.
  - Three possible causes: the key, the neighbors (one shared disk), and the conditions of the
    cell (10 million events at the 1 GiB limit, and a timeout of 1 s), which A can also have.
    The cause is not known. The second run gives the B profile, and the timeouts stay a
    finding.
- **Test of the timeouts (2026-12-22).** `--only publish-history-1000,publish-history-10000000`
  in the order A, B, B, A, with the settings of step 3 (5,13, `bench.slice`, no quota, 1 GiB).
  - The test had no method in the RFC before its run. It follows the recommendation of the
    review: these two cells, A, B, B, A, one pair. It had no rule for its result.
  - Each receipt has the label "with neighbors". The test ran from 19:57:49 to 20:12:25 UTC.
    The neighbors were 8 quick bench runs, one after the other, on 6,14: `5efcdff3`
    (19:56:32 to 19:58:04), `faca0b10`, `8e0ffca9`, `cb1f8ac2`, `459a4604`, `d6f95bb1`,
    `8819726f` and `65b6b1aa` (20:11:09 to 20:12:58). The CPUs 6,14 were 20 to 28 % busy.
  - The adapter was a new copy of `main` (19:57:36 UTC), not the adapter of step 3. The run
    `ta1` built its seed of 10 million events in the run (221 s). The other three did not.

| Run                   | Receipt    | Start (UTC) | Load at start | Load at end | Errors | p99 at 2 writers, 1,000 / 10 million |
| --------------------- | ---------- | ----------- | ------------- | ----------- | ------ | ------------------------------------ |
| A `rfc0056-step3-ta1` | `77703774` | 19:57       | 1.65          | 2.80        | 0      | 11.1 / 11.6 ms                       |
| B `rfc0056-step3-tb1` | `495cc85b` | 20:04       | 2.33          | 2.12        | 0      | 11.5 / 11.6 ms                       |
| B `rfc0056-step3-tb2` | `e7dc3b3e` | 20:07       | 2.54          | 7.72        | 0      | 11.2 / 10.8 ms                       |
| A `rfc0056-step3-ta2` | `4e973af4` | 20:09       | 8.16          | 12.29       | 0      | 14.1 / 14.8 ms                       |

- No run had a timeout. The p99 of `publish-history-10000000` at 2 writers was 10.8 to
  14.8 ms on both sides, against 303 ms in the second full run of B. The sample is 2 windows
  of 5 s of that cell for each side, and 6 windows of the cell with 1,000 events.
- Thus the key alone does not cause the timeouts, in 2 windows of each side. The test did
  not have two conditions of the full runs: the cells before in the same container, and an
  `aggregates` run on 7,15. Each of the three slow cells had such a neighbor. The memory
  counters at the 10-million cell are the same in the second full run and in the test. The
  key together with these conditions is not excluded. The cause stays not known.
- The paired ratios of the CPU for each event of `publish-history-10000000` are 1.05 to 1.12
  at 1 and 2 writers, with one repetition in each run. The noise of A is 6 to 7 %, so the
  rule of the method gives no verdict. Pair 1 is not clean, because `ta1` built its seed. Pair
  2 gives 5 % at 1 and 2 writers, in one window each.
- **Generic plan of the idempotent lookup.** The branch has the old body of
  `aggregate_root_event_id`. `main` fixed its generic plan (`ecae3c4`, `75593eb`). The cells
  of step 3 append events that are not idempotent, so the lookup does not run in them. The
  branch has the fix since the merge of 2026-12-24.
- **Limits.** No upper limit applies to B. The developer reviews these results before the
  merge.

#### Full profile on `main` after the merge (2026-12-25)

Pilot `main-pilot-2026-12-25` (receipt `1ea1a338`) and reference `main-2026-12-25` (receipt
`4fafd874`), commit `b36805e` (tag `run/numeric-reference`), alone on sds-01, with the command of
"Pilot P and capacity reference R, at the seeds of item 9" of RFC 0061. Each is complete, class A,
378 measurements, no environment problem. The reference built no template. The old side is the pilot
and the reference of 2026-12-23 (`c44a376`, the UUID key). Between the two commits, `sql/` and the
lineage change only by this build. The seeds have a different version, so these ratios are facts and
no verdict.

**The approval of the merge used a cost that was too low.** Step 3 measured only the cells with
history, and gave 2 to 5 % more CPU. The full profile gives, for the CPU of each event, the mean of
the pilot and the reference against the same mean of the old side:

| Cells                                                     | More CPU for each event |
| --------------------------------------------------------- | ----------------------- |
| Appends with no consumer                                  | 0 to 3 %                |
| `lifecycle-history-*`                                     | 2 to 4 %                |
| `publish-history-*`, `publish-single-group`, `-fanout`    | 2 to 7 %                |
| `publish-churn-1000`, `publish-churn-100000` (most pairs) | 12 to 13 %              |

- `publish-churn-1000` at 1 writer (3 %), `publish-patterns-100`, `publish-patterns-1000`,
  `publish-large-body`, `publish-distinct-groups` and `publish-unassigned` have a median that moves
  between two levels from run to run, on each side. In the reference alone, the cells with patterns
  and with a large body cost about 10 to 11 % more.
- **Cause, in part:** the choice of the consumer (`lineage/0027`) reads the whole queue when
  `consumer_queues` was analyzed while it was empty. This is an older defect (RFC 0073). A
  comparison of a `NUMERIC` costs more than of a UUID, so the same scan is slower: in
  `publish-patterns-100` the statement takes 0.50 ms against 0.31 ms. With an index plan, this
  part goes away. The rest is not explained.
- RFC 0073 removed these scans on the same day. The churn cells then cost 32 to 40 % less
  (`publish-churn-1000`) and 23 to 34 % less (`publish-churn-100000`).
- The statistics read at 4 writers has 60 statement timeouts, as on both sides of step 3.

### Questions for the developer (build, 2026-12-22)

| #   | Question                 | Options                                                                                                                                                                                                                                                                                  | Recommendation (Claude Code)                                                                                                 |
| --- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 7   | The notification channel | (a) Accept that each login can find a channel `consumer_` with a sequence value, and record it in ADR E03. (b) Put a random token in the body of `connection registered`, and take the channel from it; `connections_identify` returns the channel. (c) Send notifications with no body. | (b), as an item of its own. The developer decides at the review before the merge whether it comes before or after the merge. |

**Decision of question 7 (Claude Code, 2026-12-24):** option (b), as a backlog item of its own
(`notification-channel-token`), after the merge. The developer delegated the questions that need
no input: "if there is things you think you can work though without my input? if so then pls
do". The developer did not review this decision. The reasons:

- Option (a) lets a login read the work of another consumer: the payload can have the event
  body, and `LISTEN` needs no privilege.
- Option (c) adds one read for each notification, and the channel still shows when a consumer
  gets work.
- After the merge, because no database is deployed. Until then, the channel is easy to find.

### Result of question 7 (2026-12-25)

Claude Code decided this design and built it. The developer did not review it.

- **Token:** `gen_random_uuid()`, 122 random bits from the strong random source of the server.
  It is a function of PostgreSQL, so Amazon RDS needs no extension.
- **Channel:** `consumer_` and the token, 45 characters. The consumer ID is not in it: a channel
  has at most 63 characters, and an ID of 18 digits or more with the token is longer.
- **Log:** the event `connection registered` keeps the token as `channel_token`. The projection
  makes the channel from it, in `connections.channel`. A replay gives the same row.
- **Reads:** `event_read` and `aggregate_read_events` remove the token with
  `event_body_redacted`. The process ID and the start time stay, because an operator needs them
  to end a connection.
- **Entry point:** `connections_identify` returns the connection ID and the channel. The appends
  call a private procedure, `connections_record`, which is the old body of
  `connections_identify`. So an append does no work for the channel.

Two other designs were not built:

- **A hash in the log.** The server must know the channel to notify, and a replay must give the
  same channel. Thus the channel must come from the log alone. A reader can do the same
  calculation, because the code is public. A secret outside the log breaks the replay (ADR
  B01).
- **No read of `connection registered` events.** An operator needs the event (handbook,
  chapter 5).

**Cost.** A publication reads one row of `connections` for each consumer that it notifies, by
the primary key. pgTAP proves the plan with 20,000 connections. In one QA database, with a host
load of about 8 on 4 CPUs, 40 rounds of 500 calls for one consumer:

| Statement                                         | Median  | Minimum |
| ------------------------------------------------- | ------- | ------- |
| The payload with the old channel                  | 171 µs  | 57 µs   |
| The payload with the lookup of the channel        | 202 µs  | 75 µs   |
| `log_insert_and_queue`, 200 calls, with no commit | 27.4 ms | 12.4 ms |

The lookup added 19 to 31 µs, which was 0.1 to 0.2 % of a publication in this database. This is
an indication, not a benchmark: the host was busy, and no A-B run was made.

**Cost in the full profile (2026-12-25).** The pilot and the reference with the token
(`main-2026-12-25b`) against those before it (`main-2026-12-25`), alone on sds-01, one after the
other. The CPU for each event in the publications with a stable median: 1 to 2 % more at 1 writer
(`publish-single-group`, `publish-history-*`), and 1 % or less at 2 and 4 writers.
`publish-fanout` was 0 to 2 % cheaper, so the difference is near the noise.

**Other places that can show a channel:**

| Place                                                         | Who can read it                                                | State                                         |
| ------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------- |
| `event_read`, `aggregate_read_events`, the portal timeline    | `reader_log`, `reader_aggregate`                               | Closed                                        |
| The lists, the dead letters, the statistics and the structure | the other reader roles                                         | They never had it. pgTAP calls each function. |
| `pg_listening_channels`                                       | only the session itself                                        | Closed by PostgreSQL                          |
| The `LISTEN` text in `pg_stat_activity`                       | the same login, `pg_read_all_stats`, a superuser               | Open. Give each application its own login.    |
| The `LISTEN` text in `pg_stat_statements`                     | the setup administrator, a superuser                           | Open. No client login can call it.            |
| The server log, if it records statements                      | the administrator of the server                                | Open                                          |
| A structure event                                             | `deriver_log`, which has the rights of the log owner (ADR B04) | Open by design                                |
| The error of an index expression                              | `indexer_log` with `reader_log` or `reader_aggregate`          | Accepted (RFC 0031, 2026-12-25)               |

**Proof of the tests.** Each mutation made these checks fail, and was undone:

| Mutation                                                         | What fails                                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `event_body_redacted` keeps the token                            | pgTAP `notification-channel`, 12 and 13                                                         |
| The token is a constant                                          | `notification-channel`, 5                                                                       |
| The projection makes its own token                               | `notification-channel`, 2 and 9 (the replay)                                                    |
| The contract does not require the token                          | `notification-channel`, 6                                                                       |
| A join, not a subquery, in `consumer_queues_notify`              | `notification-channel`, 16: a scan of 20,002 rows                                               |
| `consumers_unregister` notifies on `consumer_` and the ID        | `qa/consumer-unregister.js`                                                                     |
| `consumer_queues_notify` also notifies on `consumer_` and the ID | the SDK scenario "Another login does not find the channel of the consumer with the consumer ID" |

### Proposal (2026-12-12, not agreed)

Steps 1 and 2 do not disqualify option B. They
also show only a small gain in time and in size. The reason for the build is the order: it
does not depend on the clock, also after a clock step or a change to a server with an
earlier clock.

1. Build option B: `event_id` is a `BIGINT` from a sequence with a cache of 1, made after
   the lock, and `recorded_at` comes from `clock_timestamp()` at the same place.
2. No index on `recorded_at`. A time range uses the first number of the time, which
   replaces `event_id_lower_bound`.
3. The roots page reads the created time from the log row of the first event. Its cost of
   7 to 10 % is accepted.
4. Option C is not built.
5. Step 3 runs as a gate on the build branch, before the merge. The gate also measures
   `statistics_read_assignment` of the real routine at 1 million events, option B against
   now, with the limit of 2.

There are no migrations during development (ADR A03), so the build changes `sql/` and
`lineage/` in place, and a new database starts from them. ADR B02, SOP 0002 and RFC 0055
change with it.
