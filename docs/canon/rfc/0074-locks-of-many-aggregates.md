# RFC 0074: Locks of many aggregates

2026-12-26 · Claude Code, not reviewed by the developer · Outcome: built. Each routine that reads
`aggregates` uses custom plans, so the number of aggregates does not change its locks

## Job

Backlog item `locks-of-many-aggregates`,
[issue #27](https://github.com/superhero/eventlog/issues/27). `aggregates` has one partition for
each aggregate (RFC 0055). A generic plan locks each partition (RFC 0057, "Result for the custom
plans of the probe"). Find each routine with this problem, prove or disprove the failure, and
select a solution.

## Method of the counts

A disposable database on the workstation: PostgreSQL 18.6, the defaults `max_connections` = 100 and
`max_locks_per_transaction` = 64, 4 CPUs, 5 GiB. The aggregates come from real registrations. The
jobs of pg_cron are paused, and their routines are called directly.

- Each routine and each catalog read of the SDK runs 12 times in a new session, each call in its
  own transaction. Before the end of each transaction, the session counts its relation locks in
  `pg_locks`. A lock stays until the end of the transaction, so the count includes the planning.
- Each routine runs with `plan_cache_mode` `auto` (the default), `force_generic_plan` and
  `force_custom_plan`.
- The storm: 100 sessions, all connections of the server, append 12 idempotent events each at the
  same time. Each session has its own aggregate, because the lock of an aggregate puts the appends
  of one aggregate in a sequence.

The load of the host changes the times. It does not change the counts.

## Limits, set before the build and the runs that they judge

The counts and the storm of the present code came first. They show the problem, and judge no
solution. No limit changes after a run.

| ID  | Rule                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | The storm with 1,000 aggregates and the default parameters has no error in 3 of 3 runs, with one transaction for each append, and with all appends of a session in one transaction                |
| L2  | Each routine and each catalog read holds locks on at most 8 relations of the schema `aggregate_partitions` in each of its first 12 calls, with 100, 500 and 1,000 aggregates                      |
| L3  | The results of the routines do not change: the present tests pass                                                                                                                                 |
| C1  | Each probe costs at most 150 µs more than the best design of RFC 0057. This is P7 of that RFC                                                                                                     |
| C2  | An idempotent append that is skipped costs at most 1.05 of the present code where the present code already uses custom plans                                                                      |
| C3  | `aggregate_read_roots` and `aggregate_read_events` cost at most 1 ms more for a default page (25 roots) and for a root of 10 events, and at most 1.10 of the present code for 1,000 rows (median) |

- L1 and L2 are necessary. A solution that fails one of them does not solve the problem.
- C1 and C2 use the run `probe-plan-2026-12-26` on reserved CPUs. Its design `set_only` has the
  cost of a `SET` clause, and the cells with a large root have custom plans. Together they are the
  design "custom plans with a `SET` clause".
- C3 uses the workstation, with the designs in alternating order. It is an indication.

## Result: the locks of the present code

The most relation locks that one call holds, then the locks of the 12th call. The columns give the
aggregates; the database had 20 to 92 partitions more.

| Routine                                                  | 100      | 500       | 1,000        |
| -------------------------------------------------------- | -------- | --------- | ------------ |
| Idempotent append, new root                              | 258, 18  | 1,131, 19 | 2,203, 19    |
| Idempotent append, publish or due publish, skipped       | 254, 15  | 1,126, 16 | 2,198, 16    |
| Idempotent publish, new root                             | 307, 36  | 1,180, 37 | 2,252, 39    |
| Batch append of 20 idempotent events                     | 269, 18  | 1,141, 19 | 2,213, 19    |
| Batch publish of 20 idempotent events                    | 322, 36  | 1,194, 37 | 2,266, 39    |
| `schedules_run` with an idempotent event (the pacer job) | 293, 21  | 1,165, 23 | 2,237, 23    |
| `aggregate_read_roots`, each of its 4 forms              | 274, 12  | 1,146, 12 | 2,218, 12    |
| `aggregate_read_events`                                  | 306, 44  | 1,178, 44 | 2,250, 44    |
| `catalogReadProjections` of the SDK (portal)             | 142, 142 | 578, 578  | 1,114, 1,114 |
| `catalogReadProjection` of `aggregates` (portal)         | 167, 167 | 603, 603  | 1,139, 1,139 |

- **Three routines read `aggregates`:** `aggregate_root_event_id`, `aggregate_read_roots` and
  `aggregate_read_events`. Each other affected routine calls the first one.
- **The peak is the first generic plan,** at the sixth call of a session. To make it, PostgreSQL
  locks each partition and its index. In these runs, the plan cache then went back to custom plans.
- **The generic plan can also stay.** In a shorter first run with 108 partitions, the 12th
  idempotent append held 122 locks. With `force_generic_plan`, each later call held about one lock
  for each partition: 1,120 with 1,000 aggregates.
- **Not affected:** plain append, publish and due publish, and their batches (24 to 119 locks);
  registration of a contract, a subscription, a pace, a limit and a schedule (26 to 69);
  registration, confirmation, finalization and unregistration of a consumer (85 to 129); the
  assignment, the step and the closed-groups scan of the jobs (47 to 113); the queue, structure,
  log and statistics reads, the settings and the profiles (5 to 43). These counts are the same with
  100, 500 and 1,000 aggregates. An insert in `aggregates` locks only the partition of its row.
- No other table has a partition for each aggregate.
- **Not run:** the loops of `connections_watch`, `consumer_queues_pace` and
  `concurrent_indexes_build`. The test called the routines that they call.

## Result: the failure

**The failure is real.** 100 sessions, 12 idempotent appends each, the default parameters:

| Aggregates | Transactions                 | Appends that failed with "out of shared memory" |
| ---------- | ---------------------------- | ----------------------------------------------- |
| 100        | one for each append, 3 runs  | 0 of 1,200                                      |
| 500        | one for each append, 3 runs  | 381 to 471 of 1,200                             |
| 1,000      | one for each append, 3 runs  | 636 to 670 of 1,200                             |
| 1,000      | one for each session, 3 runs | 81 to 82 of 100 transactions                    |

- At 1,000 aggregates, 99 or 100 of the 100 sessions had a failure. A session that fails tries the
  generic plan again in its next call, so it continues to fail while the lock table is full.
- **No failure** for 100 sessions that append to one aggregate (3 runs): the lock of the aggregate
  lets one session at a time read `aggregates`. No failure for plain appends (1 run).
- **The capacity is not 6,400 places.** That calculation is for locks on different objects. Many
  sessions lock the same partitions, and then the lock table held 35,104 locks before the first
  error. That is 16 sessions with 2,258 locks each at 1,000 aggregates, and 38 sessions at 500.
- PostgreSQL 18 keeps up to about 64 locks of a session outside this table (fast path).

## Comparison of the solutions

| Solution                                    | Failure                                            | Cost                                                                | Decision |
| ------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------- | -------- |
| Custom plans for the three routines         | Gone. Constant locks                               | About 35 µs for each probe where the generic plan stayed            | Selected |
| A statement with a literal (dynamic SQL)    | Gone, not run: the plan prunes as a custom plan    | 117 to 295 µs for each probe (RFC 0057), not less than custom plans | Rejected |
| A statement form that a generic plan prunes | Stays: PostgreSQL 18 locks before it prunes        |                                                                     | Rejected |
| `max_locks_per_transaction` = 512           | Gone at 1,000 in 2 of 2 runs. Comes back with more | 25 MB of shared memory, a restart, and the time of the generic plan | Rejected |
| A documented limit of the aggregates        | Stays above the limit                              | A limit of the product: about 150 aggregates (calculated, below)    | Rejected |

- **Memory of `max_locks_per_transaction`,** with 100 connections: 152 MB of shared memory at 64,
  156 at 128, 163 at 256, 177 at 512 and 204 at 1,024. The sessions with 2,258 locks that fit: 16
  at 64, 32 at 128, 67 at 256, and all 95 at 1,024.
- **RDS:** the RDS User Guide lists `max_locks_per_transaction` as a static parameter, so a change
  needs a reboot. The same page tells that the list does not show if a parameter can be changed. It
  is not checked for PostgreSQL 18. The selected solution does not need it.
- **The calculated limit:** 35,000 locks for 100 sessions is 350 for each session, and the first
  generic plan takes two locks for each partition.

## What is built

- `SET plan_cache_mode = force_custom_plan` on the three routines. A client that forces generic
  plans in its session does not change them (ADR C02).
- `aggregate_read_events` reads each event of the log with a lateral read and `LIMIT 1`. The
  setting alone failed C3: 1.93 for a root of 1,000 events. The custom plan knew the size of the
  root, and scanned the log.
- `catalogReadProjections` finds the partitions in `pg_inherits`. `pg_partition_tree` keeps a lock
  on each partition. The result is the same.
- **Tests:**
  - `tests/pgtap/aggregate-locks.sql`: 6 of its 7 tests fail without the settings. The other one is
    the counter-example. Its last test finds a new routine that reads `aggregates` without the
    setting.
  - The probe `aggregate-locks`: 1,000 other aggregates, 99 sessions (each free connection), 12
    idempotent appends each. Without the setting, 677 of 1,188 appends failed.
  - A scenario in `tests/sdk/admin.feature` for the catalog read.
- The step `idempotent-probe-plan` has the design `custom`. Its reference `today` stays the
  function before this RFC, so new runs compare with RFC 0057.

## Verdict

| ID  | Result | Evidence                                                                                                                                                                     |
| --- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Passes | No error in 3 of 3 runs of each form, 1,200 appends each                                                                                                                     |
| L2  | Passes | At most 6 locks in `aggregate_partitions`, with 100, 500 and 1,000 aggregates. The 6 are the registration of a new aggregate. A probe has 2, and the catalog reads have none |
| L3  | Passes | The pgTAP tests and `make check-sdk` pass                                                                                                                                    |
| C1  | Passes | At most 37 µs more for each probe: 60.8 against 28.3 µs for a hit, and 78.3 against 41.8 µs for a miss                                                                       |
| C2  | Passes | 1.004 to 1.014 in the 5 cells that already have custom plans                                                                                                                 |
| C3  | Passes | 25 roots: 0.12 ms more. A root of 10 events: 0.17 ms less. 1,000 roots: 1.01. 1,000 events: 0.96. Workstation, load 9 to 15, controls 0.95 to 1.08, so an indication         |

- **The cost where the generic plan stayed** (no large root, `probe-plan-2026-12-26`, `set_only`
  with a large root against `today` without one): a skipped append takes about 240 µs, not 144,
  with no other aggregates, and about 243, not 166, with 100. With 500, it takes 243, not 264. It
  has two probes. An idempotent append with a new root has one, so it pays about 36 µs
  (calculated). A plain append pays nothing.
- **Why this changes the decision of RFC 0057.** That RFC judged the time, and kept the function
  because no design was faster at each number of aggregates. A slower skipped append is a small
  cost. An append that fails is not.

## Run on reserved CPUs (2026-12-26)

Report `probe-plan-custom-2026-12-26`, commit `8de7803`, receipt `2f199900`, sds-01, label
`reserved`, no environment problem. Each control is valid, and each design gives correct results.
The design `custom` is the function that is built, and `today` is the function before.

| Other aggregates, large root | `today`, skipped append (µs) | `custom` (µs) | Ratio | Locks of a probe, `custom` |
| ---------------------------- | ---------------------------- | ------------- | ----- | -------------------------- |
| 0, no                        | 146                          | 242           | 1.65  | 8                          |
| 0, yes                       | 240                          | 243           | 1.01  | 8                          |
| 100, no                      | 168                          | 243           | 1.44  | 8                          |
| 100, yes                     | 242                          | 243           | 1.01  | 8                          |
| 500, no                      | 264                          | 245           | 0.92  | 8                          |
| 500, yes                     | 241                          | 244           | 1.00  | 8                          |
| 1,000, no                    | 242                          | 247           | 1.00  | 8                          |
| 1,000, yes                   | 242                          | 248           | 1.02  | 8                          |

- **C1 passes:** at most 47 µs more for each probe than the best design (limit 150 µs).
- **C2 passes:** at most 1.02 in the 5 cells in which `today` has custom plans (limit 1.05).
- The first seven calls of a session, in one transaction, also hold 8 locks in each cell. Before,
  they held 2,032 with 1,000 other aggregates.

## Registration in one transaction

A different limit, found here. A batch that registers 450 new aggregates in one transaction passes
with the default parameters, and 500 fail with "out of shared memory". Each new aggregate holds
about 12 locks on 9 new objects until the transaction ends. The plans do not cause it. The handbook
gives the limit, and the backlog item `registration-batch-locks` holds the work.

## Not proven

- Nothing ran on RDS. The routines use only a setting that each user can set.
- More than 1,128 partitions, and more than 100 connections.
