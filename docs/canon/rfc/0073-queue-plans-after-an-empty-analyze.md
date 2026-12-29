# RFC 0073: Queue plans after an analyze of an empty queue

2026-12-25 · Claude Code, not reviewed by the developer · Outcome: built and merged. The
benchmark passed each limit that was set before the runs

## Job

Backlog item `queue-plans-after-empty-analyze`,
[issue #27](https://github.com/superhero/eventlog/issues/27). When `consumer_queues` was
analyzed while it was empty, the queue statements read the whole queue until autovacuum
analyzes it again (RFC 0036, "OL3: options for the fix"). With the `NUMERIC` key, each of these
reads costs more (RFC 0056, "Full profile on `main` after the merge").

## Cause

**A correction of RFC 0036.** The old statistics alone do not cause the scans. The cause is a
kept plan. PL/pgSQL can keep a generic plan of a statement after five calls. The plan stays in
the session until a change of the table or an analyze of it. A plan that was made while the
queue had no or few pages is a sequential scan, and it stays a sequential scan while the queue
grows.

Evidence, local, 2026-12-25: a QA database (PostgreSQL 18.6), `consumer_queues` with
`relpages` 0 and `reltuples` 0, autovacuum off for the table, `auto_explain` with nested
statements.

| State                                                                                      | Plans of the publish, confirm and finalize statements |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| One session from the empty queue to 1,000 rows and to 10,000 rows                          | Sequential scans                                      |
| A new session at about 10,000 rows, the same old statistics, custom plans or generic plans | Index scans                                           |

The planner reads the real number of pages, so a new plan is good also with old statistics. The
two exceptions have a join with a set of groups. They scan also with a custom plan: the update
of `event assigned` (lineage 0030) and the attempt numbers (lineage 0057).

**Production.** Autovacuum starts about once a minute, so a session with old plans reads the
whole queue for up to about a minute of growth after each analyze of an empty queue. This is
calculated from the PostgreSQL defaults. It is not measured.

## Statements and plans

**Method.** The test database of "Cause". One session runs each path 8 times on the empty
queue. Then 3 groups get 1,000 or 10,000 rows of history each, with no analyze, and the session
runs each path again: with its kept plans ("auto") and with `plan_cache_mode` at
`force_custom_plan`. Each statement has the same scan type at 1,000 and at 10,000 rows for each
group. "Seq" is a sequential scan. With generic plans only, the counters of the test (see
"Tests") show the same sequential scans as with the kept plans, but not in the publish paths.

| Statement                                         | Lineage                      | Before, kept plan           | Before, custom plan        | After, both                                       |
| ------------------------------------------------- | ---------------------------- | --------------------------- | -------------------------- | ------------------------------------------------- |
| Consumer choice: last assigned, last confirmed    | 0027                         | Seq, 2 times                | `last_assigned/_confirmed` | `last_assigned`, `last_confirmed`, backward       |
| Consumer choice: unconfirmed work                 | 0027                         | Seq                         | `unconfirmed_consumer`     | `unconfirmed_consumer`                            |
| `event assigned`, update                          | 0030                         | Seq                         | Seq                        | Key (0191), then the row by its place             |
| `event confirmed` and `finalized`, read with lock | 0032                         | Seq                         | Key                        | Key                                               |
| `event confirmed` and `finalized`, update         | 0032                         | Seq                         | Key                        | The row by its place                              |
| Released, expired, recovered, dead-lettered       | 0045, 0122, 0178, 0078       | Seq                         | Other indexes              | Key (0191), then the row by its place             |
| Dead letter handled, read and update              | 0146                         | Seq                         | Key                        | Key (0191), then the row by its place             |
| Confirmed work of a consumer, draining mark       | 0020, 0032, 0071, 0078, 0178 | Seq                         | Index of ongoing work      | `ongoing_consumer` (0192)                         |
| Unconfirmed work of a consumer that ends          | 0047                         | Seq                         | `unconfirmed_event`        | `unconfirmed_consumer` (0192)                     |
| Work that a consumer holds, other groups          | 0057                         | Seq, or `last_assigned`     | `last_assigned`            | `ongoing_consumer`, `unconfirmed_consumer` (0192) |
| Attempt numbers of the notification               | 0057                         | Seq                         | Seq                        | Key (0194)                                        |
| Confirmed work of closed connections              | 0073                         | Seq                         | `ongoing_consumer`         | `ongoing_consumer` (0192)                         |
| Unconfirmed work of closed connections            | 0073                         | Seq, or an index            | `unconfirmed_consumer`     | `unconfirmed_consumer` (0193, 0192)               |
| Groups of a notification                          | 0077                         | Seq, 2 times                | Two indexes                | `unconfirmed_event`, 1 read                       |
| Next waiting event, next due event                | 0150, 0189                   | `waiting`; 0189 by its test | `waiting`                  | No change                                         |

`on_event_queued` (0028) only inserts.

**Not changed.** These statements run in sessions that live for about a minute or less, so
they make their plans at the real size of the queue: the step and its list of groups (0118,
0141, called by the pacer job 0142), the list of closed groups (0179, the watcher) and the
index builder (0102). Lineage 0179 also needs a hash join over all connections, so a setting
could harm it. **Changed on 2026-12-29:** a run of the pacer has no end now, so its statements are
corrected ("The pacer").

## Options

| Option                                                                   | Result                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S: only `SET enable_seqscan = OFF` on the functions (option C, RFC 0036) | **Rejected.** On an empty queue, each index that starts with the group has the same cost as the key. The kept plan of a key lookup was `consumer_queues_last_confirmed` with the group only: it removed 5,001 rows. The winner changes with the order of the index IDs: a `REINDEX CONCURRENTLY` of the key gave the key, and one of another index took it away. |
| F: `SET plan_cache_mode = force_custom_plan`                             | **Rejected.** It plans at each call: about 1.0 ms for the consumer choice, which runs in about 0.1 ms. 500 cycles took 5.8 to 7.1 s against 2.5 to 3.0 s (local, 4 pairs). It also keeps the two scans that custom plans have.                                                                                                                                   |
| T: statistics of a full queue, set or restored on the empty queue        | **Rejected.** With 0 pages, the planner still estimates 1 row and uses a sequential scan (tried with 1,000 pages and 100,000 rows). `reltuples` -1 gives the key, but the next analyze sets it to 0.                                                                                                                                                             |
| V: autovacuum settings of the table, or an analyze by a job              | **Rejected.** It makes the time with bad plans shorter, and it does not remove it. An analyze of the empty queue makes the state again.                                                                                                                                                                                                                          |
| P: a tablespace or a session with a high `seq_page_cost`                 | **Rejected.** A table with 0 pages costs 0 at each value (tried with 1,000).                                                                                                                                                                                                                                                                                     |
| R: planner settings on the role or the database                          | **Rejected.** They change the plans of all other statements.                                                                                                                                                                                                                                                                                                     |
| H: `pg_hint_plan`                                                        | **Rejected.** One more extension, and hints in each statement (RFC 0040, ADR A08).                                                                                                                                                                                                                                                                               |
| Q: a statement form that has only one plan, in small functions           | **Selected.** See the decision.                                                                                                                                                                                                                                                                                                                                  |

## Decision

Claude Code made this decision. The developer did not review it.

**Option Q.** The plan must not come from a comparison of estimates:

1. **A read** gives its key as a range and asks for the order of one index, with
   `SET enable_sort = OFF` and `SET enable_incremental_sort = OFF`. This is the method of
   lineage 0150 and 0189. A key lookup compares the pair `(consumer_group_name, event_id)`,
   and only the key has this order.
2. **An update by key** reads the row by its place (`ctid`), which `consumer_queues_locate`
   (0191) finds. `SET enable_seqscan = OFF` is on the projection. The projection of
   `event confirmed` and `event finalized` reads and locks the row in one statement by rule 1,
   and then updates it by its place.
3. **The settings are on small routines**, so they do not apply to the appends, the contract
   check or the client statements. A setting of a function does apply to the functions that it
   calls. The projections call only `consumer_queues_locate`, `consumer_queues_unfinished` and
   text functions, and change `consumers` and `consumer_group_paces` by their keys.

**Reasons.**

- It works with kept plans, new plans, old statistics and new statistics.
- Each setting is a user setting of PostgreSQL. It needs no extension and no superuser, so it
  works on Amazon RDS (ADR A02).
- The project uses the method already.

**Why the place of a row is safe.** `log_insert` takes the lock of each group in the event
before it appends, so no other session changes the rows of that group. Only the owner of the
schema can append without `log_insert`. A row that moves in that case is not found, and the
projection raises its usual error.

**Where two indexes have the order.** `last_assigned` has the same order as
`unconfirmed_consumer` and `ongoing_consumer`. The partial index always costs less, because its
predicate removes the conditions that the other index must check for each row. This is an
estimate of the planner, but it does not depend on the size of the queue. The test covers it.

## Build

| Lineage                                                                | Change                                                                                                                                                               |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0191 `consumer_queues_locate`                                          | New: the place of a row, by its key                                                                                                                                  |
| 0192 `consumer_queues_unfinished`                                      | New: the confirmed or unconfirmed work of consumers in a group. It replaces 5 copies of the draining check, the loop of 0047, one loop of 0073 and the check of 0057 |
| 0193 `consumer_queues_closed_holders`                                  | New: the consumers with unconfirmed work whose connection is closed. It gives null in the usual case, so each assignment has one call that returns one value         |
| 0194 `consumer_queues_attempts`                                        | New: the attempt numbers of an event                                                                                                                                 |
| 0027, 0077                                                             | New statement form, with the settings                                                                                                                                |
| 0020, 0030, 0032, 0045, 0047, 0057, 0071, 0073, 0078, 0122, 0146, 0178 | They use the functions above. No behavior changes                                                                                                                    |
| `qa/microbench.js`, step `recovery-notify`                             | The copy of the attempt lookup calls 0194, as the lineage does                                                                                                       |

**A defect found in the build.** The first form of 0030 had three `IS NULL` conditions. The plan
was a hash join that read all unconfirmed work of all groups from `last_confirmed`. The test had
only finalized rows, so it passed. The test now has 10,000 waiting rows, it failed on that form
(10,262 to 10,343 entries in each assignment), and 0030 now has one `COALESCE (…) IS NULL`,
which no index can use.

## Tests

`tests/pgtap/queue-plans-after-empty-analyze.sql`, scenario in
`tests/event-publishing.feature`. One session makes its plans on the empty queue. Then the queue
gets 30,000 rows of history and 10,000 waiting rows, with no analyze. The session runs 14 paths
with kept, custom and generic plans. The test reads the counters of the transaction, so it tests
the real routines and not a copy of a statement:

- no path has a sequential scan of `consumer_queues`;
- no path reads more than 1,000 index entries (the largest value with the right plans is
  about 300);
- each of the 13 routines keeps its planner settings.

**Mutations.** Each one makes the test fail:

- the old text of each of the 14 changed lineage files, one at a time;
- `enable_sort` removed from 0027, 0032, 0077, 0191, 0192, 0193 and 0194, one at a time;
- `enable_seqscan` removed from 0030, 0032, 0045, 0078, 0122, 0146 and 0178, one at a time;
- `consumer_queues_locate` with two equalities and no order;
- 0030 with the three `IS NULL` conditions.

For 8 of the settings (0045, 0078, 0122, 0146, 0178, 0191, 0192, 0193), only the check of the
settings fails: at this size, the costs alone select the right plan.

## Local timing, an indication only

Workstation, shared, load 12 to 14, 2 CPUs, `synchronous_commit` off. This is not a benchmark
result.

One session, from the empty analyzed queue, publish, confirm and finalize, in ms for each
1,000 cycles (the first column has 980):

| Side   | 1st   | 2nd   | 3rd   | 4th    | 5th    |
| ------ | ----- | ----- | ----- | ------ | ------ |
| Before | 5,686 | 7,349 | 9,367 | 11,210 | 12,968 |
| After  | 4,562 | 4,919 | 5,547 | 4,929  | 5,191  |
| Before | 7,405 | 7,596 | 9,892 | 10,613 | 12,416 |
| After  | 5,473 | 5,796 | 5,751 | 5,944  | 5,804  |

On an analyzed queue with a short history, where the old plans were good, the smallest of 8
rounds of 3,000 calls, in µs, 3 pairs. The build changed 0030 after this, and these calls do not
use it:

| Routine                           | Before           | After            |
| --------------------------------- | ---------------- | ---------------- |
| `consumer_queues_select_consumer` | 33.1, 36.7, 32.4 | 34.7, 34.8, 33.7 |
| `consumer_queues_release_closed`  | 66.8, 54.0, 71.3 | 62.9, 65.0, 64.7 |
| `consumer_queues_assign_waiting`  | 155, 160, 157    | 159, 156, 150    |

## Benchmark: method and limits, set before any run (2026-12-25)

No run exists. The runs are on sds-01 with no other benchmark container (SOP 0019).

**Sides.** A is `c3b3d30`, the commit of `main` before this build. B is the commit of this build
(tag `run/queue-plans-b`). Each side runs from its own clean detached worktree. The two sides
have a different lineage, so each has its own data volume and builds its own seeds.

**State.** `--probe no-autovacuum`, so no window changes its plans in the middle. In the
reference `main-2026-12-25`, an autoanalyze in the window made a cell up to 30 % cheaper.

**Which cells show the effect.** Option A of RFC 0036 gives the seeds of
`publish-single-group`, `publish-fanout` and `publish-patterns-10000` the statistics of a queue
with work, so they cannot show it. The history cells have a full queue. The other cells start
with `reltuples` 0. The values are the CPU for each event of `main-2026-12-25` at 1 writer, in µs,
and the sequential scans of `consumer_queues` in the window.

| Group   | Cells                                                                                                                | Reference                                  |
| ------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Effect  | `publish-patterns-100`, `publish-large-body`, `publish-churn-1000`, `publish-churn-100000`                           | 2670, 2732, 2993, 2978; about 17,000 scans |
| Churn   | `lifecycle-churn-100000`                                                                                             | 2632; 13,700 scans                         |
| Control | `publish-single-group`, `publish-fanout`, `publish-patterns-10000`, `publish-history-1000`, `lifecycle-history-1000` | 1982, 6380, 2003, 1990, 2162; 0 scans      |
| Risk    | `lifecycle-independent`: index plans from option A made it slower (RFC 0036)                                         | Not in the reference                       |
| Host    | `publish-no-subscriptions`                                                                                           | 265; 2 scans                               |

**Runs.** The order is A, B, B, A, so each side has 6 samples for each cell and writer count. The
smokes build the seeds and are not measured.

```sh
git tag run/queue-plans-b <commit of the build>
git worktree add --detach ../eventlog-qp-a c3b3d30
git worktree add --detach ../eventlog-qp-b run/queue-plans-b
# in each worktree: npm ci, then link .agents to the .agents of the main tree
```

```bash
#!/bin/bash
# Use bash: zsh does not split the variables. Run each line in the worktree of its side.
CELLS=publish-no-subscriptions,publish-patterns-100,publish-large-body,publish-churn-1000,publish-churn-100000,lifecycle-churn-100000,publish-single-group,publish-fanout,publish-patterns-10000,publish-history-1000,lifecycle-history-1000,lifecycle-independent
S="node .agents/qa/swarm.js bench"
B="--profile quick --only $CELLS --probe no-autovacuum"
H="--memory 1 --cpuset 4,12 --runner-cpuset 5,13 --cgroup-parent bench.slice --max-load 8 --timeout 40"
$S qp-smoke-a $B --writers 1 --repetitions 1 --explain $H     # in eventlog-qp-a
$S qp-smoke-b $B --writers 1 --repetitions 1 --explain $H     # in eventlog-qp-b
$S qp-a-1     $B --writers 1,4 --repetitions 3 $H             # in eventlog-qp-a
$S qp-b-1     $B --writers 1,4 --repetitions 3 $H             # in eventlog-qp-b
$S qp-b-2     $B --writers 1,4 --repetitions 3 $H             # in eventlog-qp-b
$S qp-a-2     $B --writers 1,4 --repetitions 3 $H             # in eventlog-qp-a
```

**Limits.** The value is the median of the CPU for each event of the 6 samples, for each cell and
writer count. No limit changes after a run.

| ID  | Rule                                                                                                                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | A run is valid when its report is `complete` with no problem, the receipt label is `alone`, the label is `reserved` at the start and the end, and no measurement has `seed_statistics_lost`. Replace a run that is not valid one time. |
| Q2  | State: in each sample of the effect and churn cells, `reltuples` of `consumer_queues` before the window is 0. On side A, each has at least 1,000 sequential scans. If not, the pair does not test the state: stop.                     |
| Q3  | Host: B / A of `publish-no-subscriptions` is from 0.97 to 1.03 at each writer count. If not, repeat the four runs one time.                                                                                                            |
| Q4  | Plans: on side B, each sample of each cell has at most 10 sequential scans of `consumer_queues`, and `plan_shapes` of `qp-smoke-b` has no `Seq Scan on consumer_queues` in a statement of the lineage.                                 |
| Q5  | Effect: B / A is at most 0.95 in each effect cell, at each writer count.                                                                                                                                                               |
| Q6  | No cost: B / A is at most 1.03 in each churn, control and risk cell, at each writer count.                                                                                                                                             |

- **Pass:** Q1 to Q6. Then the backlog item is done.
- **Q4 fails:** the build has a defect. Correct it, and run all again.
- **Q5 fails and Q6 passes:** the plans are right, and the scans were not the cost. Record it. The
  item is done only when Q4 and Q6 pass, because `Done when` asks for the plans and for no
  higher cost.
- **Q6 fails:** the item stays open. Find the statement with `pg_stat_statements` in the two
  reports before a new decision.
- **After a pass,** the capacity reference needs a new pilot and a new run, because the structure
  of the seeds changes (RFC 0061, R2 to R5).

**Estimate (RFC 0064).** 72 measurements in each run. The reference took 43 minutes for 369
measurements, 7 s each, so about 8 to 9 minutes for each run and 35 minutes for the four. The
seeds and the smokes: unknown, because no run gives the time for these cells. AI work: 100k to
200k tokens.

| Resource | Configured limit                         | Expected peak                 | Observed use |
| -------- | ---------------------------------------- | ----------------------------- | ------------ |
| CPU      | database `4,12`, runner `5,13`, no quota | 2 logical CPUs and 1 CPU      | unknown      |
| RAM      | database 1 GiB, runner 2 GiB             | below 1 GiB                   | unknown      |
| Storage  | none                                     | two new volumes: unknown      | unknown      |
| Time     | 40 minutes for each run                  | 9 minutes for each run        | unknown      |
| I/O      | none                                     | one WAL flush for each commit | unknown      |

## Results (2026-12-25)

**Pass: Q1 to Q6.** Two smokes, then A, B, B, A, from 23:01 to 23:36 (local time) on sds-01, with the
commands above. A is `c3b3d30`, and B is `9bbea34` (tag `run/queue-plans-b`). Receipts: `007e9d05`
(`qp-a-1`), `57b9d4f8` (`qp-b-1`), `47815cce` (`qp-b-2`) and `b4e1c869` (`qp-a-2`).

The median CPU for each event, in µs:

| Group   | Cell                       | 1 writer: A / B, ratio | 4 writers: A / B, ratio |
| ------- | -------------------------- | ---------------------- | ----------------------- |
| Effect  | `publish-patterns-100`     | 2691 / 2053, 0.76      | 4522 / 2910, 0.64       |
| Effect  | `publish-large-body`       | 2758 / 2128, 0.77      | 4583 / 2981, 0.65       |
| Effect  | `publish-churn-1000`       | 3020 / 2068, 0.68      | 4890 / 2939, 0.60       |
| Effect  | `publish-churn-100000`     | 3021 / 2336, 0.77      | 4887 / 3233, 0.66       |
| Churn   | `lifecycle-churn-100000`   | 2650 / 2475, 0.93      | 3917 / 3625, 0.93       |
| Control | `publish-single-group`     | 2037 / 2054, 1.01      | 2841 / 2778, 0.98       |
| Control | `publish-fanout`           | 6290 / 6331, 1.01      | 7592 / 7501, 0.99       |
| Control | `publish-patterns-10000`   | 2033 / 2050, 1.01      | 2842 / 2778, 0.98       |
| Control | `publish-history-1000`     | 2045 / 2070, 1.01      | 2831 / 2776, 0.98       |
| Control | `lifecycle-history-1000`   | 2180 / 2201, 1.01      | 3214 / 3169, 0.99       |
| Risk    | `lifecycle-independent`    | 2808 / 2435, 0.87      | 4374 / 3576, 0.82       |
| Host    | `publish-no-subscriptions` | 270 / 272, 1.01        | 396 / 396, 1.00         |

- **Q1:** each run is complete, `alone`, `reserved` at the start and the end, with no problem, no
  lost statistics and no error.
- **Q2:** `reltuples` was 0 before each window of the effect, churn and risk cells. Side A had 13,699
  to 36,261 sequential scans of the queue in each sample of the effect and churn cells.
- **Q3:** 1.008 and 1.001.
- **Q4:** side B had at most 5 sequential scans in a sample, and the plans of `qp-smoke-b` have none
  on `consumer_queues` (`qp-smoke-a` has 48).
- **Q5:** the largest ratio is 0.773.
- **Q6:** the largest ratio is 1.012. At 1 writer, the controls cost about 1 % more, and at 4
  writers 1 to 2 % less.
- **Rate:** the effect cells commit 1.27 to 1.46 times as many events each second.
- **Deviation:** `lifecycle-independent` runs one time in each run, so each side has 2 samples and
  not 6, and each run has 68 measurements and not 72. The samples of a side are within 0.5 %.

**What it means for the `NUMERIC` key (RFC 0056).** The higher cost of the cells with a churned queue
came with these scans. `publish-churn-1000` at 1 writer now takes 2,068 µs, against 2,643 µs with the
`UUID` key and the scans (`main-2026-12-23b`). These are different runs, so this is a fact, not a
verdict.

**Resources.** Each measured run took 7.5 minutes, and each smoke 2 minutes.

## Open

- **`connections` and `consumers`** can have the same kept plans: `consumer_queues_notify` had a
  sequential scan of `connections`. The tables have one row for each connection or consumer, so
  they are smaller. Not measured, and not in this item.
- **`consumer_queues_next_waiting` (0150)** can use two indexes with the same order on an empty
  queue, `waiting` and `unassigned_group`. In each run here it used `waiting`.
- **The pacer** kept its sequential scans for the life of its session. Corrected ("The pacer").

## The pacer (Claude Code, 2026-12-29)

A run of the pacer has no end now (RFC 0035), so its statements can no longer stay unchanged.

**Measured.** Workstation, 1 CPU and 1 GiB, 10 paced groups, autovacuum off for the queue. One session
makes its plans on the analyzed empty queue. Then the queue gets rows, with no analyze. The median of
5 calls, in ms:

| Routine                       | Queue                       | Before, kept plan | Before, new session | After, kept plan | After, new session |
| ----------------------------- | --------------------------- | ----------------- | ------------------- | ---------------- | ------------------ |
| `consumer_queues_step_groups` | 100,000 finalized rows      | 26.8              | 5.3                 | 1.1              | 2.6                |
| `consumer_queues_pace_sleep`  | 100,000 finalized rows      | 270.1             | 5.5                 | 0.6              | 1.6                |
| `consumer_queues_step`        | 100,000 finalized rows      | 10.7              | 8.5                 | 1.8              | 5.6                |
| `consumer_queues_step_groups` | and 100,000 rows, due later | 1150.3            | 62.6                | 0.9              | 1.6                |
| `consumer_queues_pace_sleep`  | and 100,000 rows, due later | 506.9             | 1.7                 | 1.3              | 2.4                |
| `consumer_queues_step`        | and 100,000 rows, due later | 32.5              | 2.5                 | 2.0              | 4.1                |

An idle round calls the first two. A kept plan read the whole queue up to 23 times in a call. After
the change, no call has a sequential scan of the queue. A new session also read all due work of a
group that is not due yet, from an index with the group only.

**Build.** The method of "Decision", rule 1:

- `consumer_queues_step_groups` (0141) and `consumer_queues_pace_sleep` (0204) have the two settings,
  and each read has the order of its index. The first reads the oldest time of a group with the group,
  so it has no second probe.
- `consumer_queues_past_deadline` (0205) is new: the read of the step for the passed deadlines.

**Tests.** `queue-plans-after-empty-analyze.sql` has the three routines as paths, with a paced
group of 10,000 waiting rows and a group of 10,000 rows that are due later.
