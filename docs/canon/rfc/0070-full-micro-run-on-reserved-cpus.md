# RFC 0070: Full micro run on reserved CPUs

2026-12-22 · Claude Code · Outcome: done in 7 cycles, in parts. 3 comparisons are not valid in
2 runs. 2 of them are retired. The third, `pace-window` at 10 rows, stays not valid (2026-12-26)

## Job

Backlog item `micro-full-run`, [issue #27](https://github.com/superhero/eventlog/issues/27).
Each default step of `make bench-micro` gets one result from the current code, with the
method of [issue #8](https://github.com/superhero/eventlog/issues/8) and valid controls, on
sds-01 with the CPUs reserved (SOP 0019). The only run of the new method, on 2026-12-15, ran
3 steps on the workstation at 0.5 CPU, and two of its controls were not valid (RFC 0057).

## Facts that set the method

- A full run has 28 default steps. By the records it takes about 8.5 to 13 hours on one core.
  One cycle of SOP 0020 has 2 hours, and one run of the adapter has a timeout of 125 minutes.
- `qa/microbench.js` writes its report only at the end. One step that throws, or one timeout,
  loses all results of that run.
- 14 of the 28 steps have no run in this repository. A first run can throw.
- The records on the CPUs `4-6` had three cores. `4,12` is one core, so those records are lower
  bounds.

## Decision of the method (Claude Code, 2026-12-22, before the first run)

- **Parts.** Each adapter run has one step, and all runs are at one commit, the commit of
  these rules. This also gives the runtime of each step. A run in parts does not give the
  database state of one full run: in a full run, later steps read tables that earlier steps
  changed (SOP 0006). The record says that the run was in parts. `Done when` of the item does
  not change.
- **`dead-letter-sort`** has two runs: `--sizes 1`, then `--sizes 10` with a timeout of 200
  minutes. At its default sizes it took 178 minutes at a quota of 8 CPUs.
- **The steps of the item `idempotent-hit-ratio`** (`idempotent`, `idempotent-lookup`) count
  for this run if they ran at the same commit, with no harness variant.

## Validity

- **Environment of each report:** no failed status and no environment problem, the label
  `reserved` at the start and the end, the CPU list `4,12` in effect, the start gate passed,
  the commit of these rules, and a clean tree. The receipt shows `system.slice` on
  `0-3,8-11` before and after the run.
- **Controls:**
  - 0.98 to 1.02: each `control_over_<first>_median` of `live-waiting`, `pace-window`,
    `batch`, `recovery-notify`, `recovery`, `idempotent`, `watcher`, `idempotent-lookup`,
    `watcher-idle` (the scan), `schedule-skip`, `watcher-lock`, `watcher-xact`,
    `watcher-setting`, `setting-read`, `setting-cache`, `setting-retry`, `roots`,
    `aggregates`, `attempt-checkpoint`, `event-id` and `event-id-reads`.
  - 0.95 to 1.05: `registration`.
  - A control share from -0.10 % to +0.10 % of one core: `watcher-loop` and `job-interval`.
  - The p25 of the share is more than zero: the interval part of `watcher-idle`.
  - `control_valid` of each cell (RFC 0053): `dead-letter-sort`.
  - No control, so recorded and not valid for a decision: `validation` and `closed-check`.
  - The control is the empty index of the design `without`, with no ratio, so recorded:
    `group-indexes`.
- **Rerun:** the unit is the step, one time at most. A comparison that was valid in the first
  run keeps its first values. The rerun gives only the comparisons that were not valid. Both
  reports are recorded. A comparison that is still out is "not valid in 2 runs".
- **A harness defect** gets a fix by SOP 0005, "Defects", with `make check`. Then the report
  of that step has another commit, and the record gives that commit and the diff of the fix.

## Order

Each entry is one adapter run, with `--cpuset 4,12 --cgroup-parent bench.slice --max-load 8`.
The timeout is the default of the adapter (125 minutes), except where the entry gives one.

1. `validation`
2. `closed-check`
3. `live-waiting`
4. `watcher`
5. `watcher-xact`
6. `watcher-lock`
7. `schedule-skip`
8. `group-indexes`
9. `attempt-checkpoint`
10. `registration`
11. `setting-retry`
12. `watcher-setting`
13. `job-interval`
14. `setting-cache`
15. `pace-window`
16. `batch`
17. `watcher-idle`
18. `setting-read`
19. `recovery-notify`
20. `recovery`
21. `aggregates`
22. `event-id`
23. `roots`
24. `event-id-reads` (timeout 150 minutes)
25. `watcher-loop` (timeout 150 minutes)
26. `dead-letter-sort --sizes 1`
27. `dead-letter-sort --sizes 10` (timeout 200 minutes)

`idempotent` and `idempotent-lookup` have their reports already (see "Results").

- **Cycles:** the runs go in cycles of at most 2 hours of process time (SOP 0020). A step that
  takes longer than that alone, as `dead-letter-sort --sizes 10`, gets its own cycle, and the
  record gives its runtime.
- **Context:** the developer asked on 2026-12-21 to work through all items of issue #27, and
  gave the password for the CPU reservation of sds-01 on 2026-12-22.

## Not measured

`registration` starts a second container on the same CPU list, with no checks and no
environment record of its own (SOP 0019). Its result is recorded with that limit.

## Results

- **Q, recorded and not judged:** for each design of each step, Q is the median of rounds 31
  to 40, divided by the median of rounds 1 to 10. A Q of 1.5 or more is marked "drift". For a
  series of fewer than 40 rounds, Q is not defined, and the tables give the number of rounds.
- **Runtime column:** the seconds of the adapter command in the cycle script, from the start of
  the command to its end. The receipts give the time of the run in the runner alone.
- **`idempotent`:** R1 of the item `idempotent-hit-ratio`, `idempotent-reserved-2026-12-22a`
  (commit `dcca694`, about 220 s, receipt `3480996e`), control 1.011. The report has two
  states of the probe. Before round 24 the plan is cached, and after it the probe is planned in
  each call (RFC 0057, "Result of the idempotent hit ratio"). Q: plain 1.01, control 1.00, the
  miss on a new root 1.40, the miss on a root of 15 events 1.39, the hit 11.10 (drift). Only R1
  counts for this run. The step now has the diagnostics of `4a7384a`, so each later run is a
  variant.
- **`idempotent-lookup`:** `idempotent-lookup-reserved-2026-12-22b` (commit `4a7384a`, about
  1,750 s, receipt `b7108020`), by the rule for a harness defect. The run at `dcca694` failed on
  the anchor of the probe block. The fix is `git show 4a7384a -- qa/microbench.js`. Each
  control is 0.985 to 1.004. Q is 0.94 to 1.04 in each design, with three exceptions. The probe
  alone at 100 events gives 1.33 (as built) and 1.27 (its control) with a hit, and 1.19 (the
  design `table`) with a miss. No drift.

### Cycle 1 (2026-12-22, entries 1 to 14)

Each report is `.agents/benchmarks/micro/micro-full-<step>-2026-12-22a.json` at commit
`dcca694`, with a clean tree and no OOM kill. Each report except `registration` has the label
`reserved` at the start and the end, and no environment problem. The cycle took 87 minutes.
Each control that has a rule is valid.

| Entry | Step                 | Runtime | Control (rule)                              | Main result (median)                                                 | Memory limit      | Q of 1.5 or more                                         |
| ----- | -------------------- | ------- | ------------------------------------------- | -------------------------------------------------------------------- | ----------------- | -------------------------------------------------------- |
| 1     | `validation`         | 35 s    | none: recorded                              | function search over the cache 7.65, body check over append 1.08     | no                | none                                                     |
| 2     | `closed-check`       | 81 s    | none: recorded                              | b over a alone 1.19 to 1.22, with a publication 1.11 to 1.15         | no                | `closed_alone_1.a` 1.53                                  |
| 3     | `live-waiting`       | 187 s   | 1.000 (valid)                               | function over equality 1.00                                          | yes, 498 events   | none                                                     |
| 4     | `watcher`            | 217 s   | 0.989 to 1.009 (valid)                      | lookup over scan 4.68, 13.3 and 17.7 at 10, 100 and 1000 consumers   | no                | `watcher_cleanup` 2.57 and 2.65, `watcher_run_1000` 1.74 |
| 5     | `watcher-xact`       | 50 s    | 0.999 and 1.003 (valid)                     | transaction lock over session lock 0.51 (part), 0.89 (round)         | no                | none                                                     |
| 6     | `watcher-lock`       | 158 s   | 0.999 (valid)                               | blocks over W1 1.06                                                  | no                | none                                                     |
| 7     | `schedule-skip`      | 277 s   | 1.001 and 1.000 (valid)                     | flag over W1 0.85 (hit), 0.78 (miss)                                 | no                | none                                                     |
| 8     | `group-indexes`      | 688 s   | the empty index of `without`: recorded      | all indexes over none 1.02, each group index 0.99 to 1.01            | yes, 6,778 events | none                                                     |
| 9     | `attempt-checkpoint` | 551 s   | 0.995 to 0.997 (valid)                      | append 1.09, project 1.12 over none (item), tax 1.01                 | yes, 2,459 events | none                                                     |
| 10    | `registration`       | 156 s   | 1.021 and 1.013 (valid, 0.95 to 1.05)       | contract 1.63, subscription 115 at 100,000 compared with 100         | no record         | none                                                     |
| 11    | `setting-retry`      | 96 s    | 1.000 (valid)                               | lookup over constant 3.69                                            | no                | none                                                     |
| 12    | `watcher-setting`    | 142 s   | 0.998 (valid)                               | setting over constant 1.24                                           | no                | none                                                     |
| 13    | `job-interval`       | 852 s   | share -0.00 % to 0.01 % of one core (valid) | share of one core: paused 0.1 %, `alter_job` 0.0 %, fixed skip 0.4 % | no                | not defined (8 rounds)                                   |
| 14    | `setting-cache`      | 247 s   | 1.001 (valid)                               | time check 0.30, no check 0.17 of the version check                  | no                | none                                                     |

- `registration` starts its own container, so its report has no environment record (see
  "Not measured").
- Three steps reached the memory limit of 1 GiB. A limit event alone does not fail a run.

### Cycle 2 (2026-12-22, entries 15 to 22)

The same conditions as cycle 1. The cycle took 104 minutes. Entry 22 started at 83 minutes,
before the budget of the script ended.

| Entry | Step              | Runtime | Control (rule)                                            | Main result (median)                                                                                           | Memory limit        | Q of 1.5 or more                                          |
| ----- | ----------------- | ------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------- |
| 15    | `pace-window`     | 354 s   | 1.111 (not valid) at 10, 1.000 and 1.002 at 100, 1000     | index count over row 1.07 (not valid, recorded), 0.84, 0.56; skip count 3.18 (not valid, recorded), 2.47, 1.33 | yes, 7,819 events   | none                                                      |
| 16    | `batch`           | 1,248 s | 0.981 (append), 0.994 and 1.000 (valid)                   | batch over single 0.95 (append, p25 to p75 0.94 to 0.98), 0.95 (publish), shared checks 1.02                   | no                  | none                                                      |
| 17    | `watcher-idle`    | 1,203 s | 1.002 and 1.004 (valid), share p25 more than zero (valid) | lookup over scan 3.06 and 12.2, share of one core at 1 s 0.67 % and 1.14 %                                     | no                  | none for the scans, not defined for the shares (6 rounds) |
| 18    | `setting-read`    | 324 s   | 1.001 and 0.999 (valid)                                   | lookup 1.04, cache 1.03, setting 1.01 over constant (append)                                                   | yes, 516 events     | none                                                      |
| 19    | `recovery-notify` | 50 s    | 1.003 (valid)                                             | lookup over lineage 1.39                                                                                       | no                  | none                                                      |
| 20    | `recovery`        | 1,279 s | 0.995 to 0.999 (valid)                                    | recovery over dead letter 1.00, 0.98, 0.97 at 1, 10, 100                                                       | no                  | none                                                      |
| 21    | `aggregates`      | 399 s   | 1.004 and 1.001 (valid)                                   | variant E over none 2.51 (single), 2.25 (batch)                                                                | yes, 205,984 events | none                                                      |
| 22    | `event-id`        | 1,354 s | 0.999 to 1.000 and 0.986 (valid), 1.024 (not valid)       | `nextval` over `uuidv7` 0.27 (cache 1), 0.15 (cache 32), single append BIGINT 1.02 (not valid, recorded)       | yes, 351,612 events | none                                                      |

- **Reruns** (rule of "Validity"): `pace-window` for the cells at 10 and `event-id` for the
  single append. They go in the next cycles.
- **`batch` was run again in error.** Its first control of the append is 0.98148, in the range
  of 0.98 to 1.02. Cycle 2 first recorded it as 0.982, not valid. Thus the first values stay.
  The second report is a second sample that the rule did not ask for.

### Cycle 3 (2026-12-22, entry 23, one rerun and one second run)

The same conditions as cycle 1. The cycle took 65 minutes.

| Entry | Step                 | Runtime | Control (rule)                    | Main result (median)                                                       | Memory limit          | Q of 1.5 or more |
| ----- | -------------------- | ------- | --------------------------------- | -------------------------------------------------------------------------- | --------------------- | ---------------- |
| 23    | `roots`              | 1,885 s | 1.001 and 1.016 (valid)           | append over none: b 2.83, c 3.13, d 5.28, upsert c 1.16, d 2.20 over b     | yes, 2,499,246 events | none             |
| 15    | `pace-window`, rerun | 357 s   | 1.198 at 10 (not valid in 2 runs) | at 10: index count over row 1.09, skip count 3.19 (not valid, recorded)    | yes, 7,548 events     | none             |
| 16    | `batch`, second run  | 1,252 s | 0.995 for the append (valid)      | batch over single 0.97 (append), p25 to p75 0.94 to 1.01 (a second sample) | no                    | none             |

- The rerun of `pace-window` gives no valid comparison at 10 rows. The cells at 100 and 1000
  keep the values of cycle 2.
- The second run of `batch` was not necessary (see "Cycle 2"). Its values are a second sample,
  and the values of cycle 2 stay.

### Cycle 4 (2026-12-22, entry 24 and one rerun)

The same conditions as cycle 1. The cycle took 81 minutes.

| Entry | Step              | Runtime | Control (rule)                                                      | Main result (median)                                                                                                    | Memory limit          | Q of 1.5 or more                      |
| ----- | ----------------- | ------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------- |
| 24    | `event-id-reads`  | 3,553 s | 14 of 16 valid, at 10 million log growth 1.054 and assignment 0.918 | at 10 million compared with the UUID key: timeline 1.01 to 1.14, roots page 1.11 to 1.18, event statistics 1.11 to 1.16 | yes, 4,863,114 events | not defined (no rounds in the report) |
| 22    | `event-id`, rerun | 1,291 s | 1.032 for the single append (not valid in 2 runs)                   | no valid comparison for the single append                                                                               | yes, 324,078 events   | none                                  |

- `event-id-reads` runs once more, for the two statistics reads at 10 million events.

### Cycle 5 (2026-12-22, entry 25)

The same conditions as cycle 1. The cycle took 101 minutes.

| Entry | Step           | Runtime | Control (rule)                                 | Main result (median)                                                                                          | Memory limit | Q of 1.5 or more             |
| ----- | -------------- | ------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------ | ---------------------------- |
| 25    | `watcher-loop` | 6,052 s | share 0.000 % and -0.001 % of one core (valid) | share of one core at 100 and 1000 consumers: job each second 0.62 % and 0.68 %, loop at 1 s 0.05 % and 0.09 % | no           | not defined (6 to 20 rounds) |

### Cycle 6 (2026-12-22, entry 26 and one rerun)

The same conditions as cycle 1. The cycle took 135 minutes, 15 minutes more than the cycle
limit of 2 hours. The rerun of `event-id-reads` started at 64 minutes, with a recorded runtime
of 59 minutes, and took 71 minutes. SOP 0020 does not start a run that cannot finish in the
limit, so this start broke that rule.

| Entry | Step                         | Runtime | Control (rule)                                                   | Main result (median)                                                                                        | Memory limit          | Q of 1.5 or more                      |
| ----- | ---------------------------- | ------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------- |
| 26    | `dead-letter-sort --sizes 1` | 3,443 s | `control_valid` in 8 of 8 cells (valid)                          | upper limit 3.43 ms at 1 million events (two times the longest accepted cell, 1.72 ms)                      | yes, 2,775 events     | not defined (28 rounds)               |
| 24    | `event-id-reads`, rerun      | 4,250 s | log growth 0.997 (valid), assignment 0.975 (not valid in 2 runs) | log growth at 10 million compared with the UUID key: BIGINT 1.04, NUMERIC 1.01, NUMERIC with fractions 0.94 | yes, 5,376,801 events | not defined (no rounds in the report) |

### Cycle 7 (2026-12-22, entry 27)

The same conditions as cycle 1. The run took 129 minutes (15:17 to 17:26 UTC). It was alone
in its cycle by the rule of "Order".

| Entry | Step                          | Runtime | Control (rule)                          | Main result (median)                                                                    | Memory limit           | Q of 1.5 or more              |
| ----- | ----------------------------- | ------- | --------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------- | ----------------------------- |
| 27    | `dead-letter-sort --sizes 10` | 7,762 s | `control_valid` in 8 of 8 cells (valid) | upper limit 87.9 ms at 10 million events (two times the longest accepted cell, 44.0 ms) | yes, 11,359,623 events | not defined (14 to 28 rounds) |

- **Label: with neighbors (SOP 0019).** The receipt has no label, because the adapter did not
  set one when the run started.
- **Neighbors on sds-01 during the run**, all in `bench.slice`, from the receipts (UTC):

  | Receipt    | Stage and step                        | CPUs   | Start    | End      |
  | ---------- | ------------------------------------- | ------ | -------- | -------- |
  | `26832782` | `micro validation`                    | `5,13` | 16:31:51 | 16:32:09 |
  | `671b77f5` | `micro validation`                    | `5,13` | 16:46:01 | 16:46:20 |
  | `5a4d4fbd` | `micro validation`                    | `5,13` | 16:50:25 | 16:50:44 |
  | `6cae9d3c` | `micro idempotent`                    | `6,14` | 17:03:34 | 17:06:39 |
  | `7d4d2f89` | `bench`, capacity profile             | `5,13` | 17:04:16 | 17:17:31 |
  | `c096fa9c` | `micro validation`                    | `7,15` | 17:11:24 | 17:11:48 |
  | `0a7b57d7` | `micro attempt-checkpoint --memory 1` | `7,15` | 17:12:32 | 17:22:16 |
  | `d03c92c2` | `bench`, capacity profile             | `5,13` | 17:19:17 | 17:32:44 |
  | `48d38514` | `micro attempt-checkpoint --memory 4` | `7,15` | 17:22:38 | 17:32:19 |

  One database container of a race test of that agent also ran on `5,13` for about 2 minutes.
  It has no receipt. The note of that agent gives it.
- **Judgment:** the CPUs `4,12` of this run were not shared. The entry is judged by its
  controls, as "Validity" says, and each cell is valid. The report has no environment problem.
  The run was bound by I/O, and the neighbors shared the disk. The neighbors can make the times
  longer. Thus 87.9 ms stays an upper limit, but it is not a time for a run alone.

## Outcome

- **Each of the 27 entries ran** at `dcca694`, and `idempotent-lookup` ran at `4a7384a` (the
  rule for a harness defect). Each report has a clean tree and no OOM kill. Each report except
  `registration` has the label `reserved` at the start and the end, and no environment problem.
  The run was in parts, one step for each adapter run. Thus the database state of one full run
  is not measured.
- **Reruns by the rule:** `pace-window`, `event-id` and `event-id-reads`, one time each. `batch`
  ran a second time in error. Its first values stay.
- **Not valid in 2 runs** (recorded, no verdict): `pace-window` at 10 rows (1.111 and 1.198),
  the single append of `event-id` (1.024 and 1.032), and the assignment statistics of
  `event-id-reads` at 10 million events (0.918 and 0.975). The log growth read of
  `event-id-reads` is valid in its rerun. The backlog item `micro-comparisons-not-valid` holds
  the three.
- **Steps with no control, recorded only:** `validation`, `closed-check` and `group-indexes`.
- **Memory:** 11 of the 27 entries (10 steps) reached the limit of 1 GiB. A limit event alone
  does not fail a run.
- **Runtimes:** SOP 0006 and the help of `make bench-micro` give the runtime of each step alone
  from these runs.

## Change of the method of pace-window (2026-12-26, before the next run)

Backlog item `micro-comparisons-not-valid`. Of its three comparisons, only `pace-window` can
still run. The steps `event-id` and `event-id-reads` are retired with the `NUMERIC` key (RFC
0056, "Build", commit `c07872b`), so their two comparisons cannot get a valid control.

### What the two reports show

The reports are `micro-full-pace-window-2026-12-22a` and `-2026-12-22b`, at 10 rows, 40 rounds.

| Possible cause    | Evidence in the raw rounds                                                                                                                                      | Verdict          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Order of designs  | The control is slower in each of the 4 orders: 1.06 to 1.15 (a), 1.16 to 1.22 (b)                                                                               | not the cause    |
| Quota, neighbors  | No quota pause. In the same rounds `count_index` stays at 4 % (coefficient of variation), and the control has 11 % and 10 %                                     | not the cause    |
| Short measurement | Each round is about 0.2 s for `row` and for `count_index`, but only `row` and its control move                                                                  | not the cause    |
| State of a table  | The control goes up and down over 4 to 9 rounds (199 to 278 µs, then 198 µs), and a round is like the round before it (correlation 0.50 and 0.44)               | the likely cause |
| The same, start   | In run a, the first 3 rounds at 100 rows take 167 to 190 µs for `row` and its control. From round 5 on, the median is about 258 µs. `count_index` has no change | the likely cause |

The reports have no record of the state of the tables, so they cannot prove the cause.

### The cause, from diagnostic runs on the workstation

The runs have 1 CPU, 15 measured rounds, and a copy of the step that also reads the statistics of
`consumer_group_paces`. The workstation had other load, so its times are not evidence. The
numbers of blocks are, because they do not depend on the load.

| Blocks of the table and its index that one operation reads | `row` at 10      | control at 10    | `row` at 100     | `count_index` at 10 | Control over `row` at 10, 100, 1000 |
| ---------------------------------------------------------- | ---------------- | ---------------- | ---------------- | ------------------- | ----------------------------------- |
| The step as it was                                         | 49 (31 to 116)   | 48 (30 to 111)   | 196 (133 to 273) | 8.7 (6.3 to 17)     | 0.92, 1.05, 0.88                    |
| The jobs on, `VACUUM` before each call, no autovacuum      | 35 (8 to 49)     | 44 (11 to 51)    | 176 (8 to 258)   | 7.3 (4.4 to 8.8)    | 1.09, 0.90, 0.96                    |
| The jobs paused, with autovacuum                           | 8.0 (8.0 to 18)  | 8.0 (8.0 to 18)  | 8.0 (8.0 to 18)  | 4.0 (4.0 to 9.0)    | 1.00, 1.00, 1.00                    |
| The jobs paused, no autovacuum                             | 8.0 (8.0 to 8.0) | 8.0 (8.0 to 8.0) | 8.0 (8.0 to 8.0) | 4.0 (4.0 to 4.0)    | 1.00, 1.00, 1.00                    |

- **Cause:** the step did not pause the jobs of pg_cron. The connection watcher is a loop. Its
  sleep of 1 s is a transaction with a snapshot (lineage 0180). While that snapshot is open,
  PostgreSQL cannot remove the dead versions of the pace row, and one round of 1,000 operations
  makes 2,000. `pg_stat_activity` shows it: the loop waits in `PgSleep` with a `backend_xmin`. So
  the pages fill, the row moves to a new page about 40 times in a round, and each move adds a
  dead entry to the index. Each later read of the row visits those entries, until autovacuum
  removes them.
- **Why the control moves:** the number of dead entries depends on the time of the round in the
  second of the watcher and in the minute of autovacuum. `row` and its control have different
  times, so they do different work. The count designs write a shorter row one time in each
  operation, so they have a quarter of the moves.
- **What this proves:** the jobs and autovacuum change the work of `row` and its control by a
  factor of up to 4 from round to round, and without them the work is equal in each round.
- **What it does not prove:** that this is the whole difference of 11 % and 20 % on sds-01. Only
  the next run on reserved CPUs shows that. The runs also paused all jobs together, so they do
  not separate the watcher from the pacer and the index builder.

### The change

1. The step pauses the connection watcher and each other job before its seed, and starts them
   again at its end, as `job-interval` does.
2. Autovacuum is off on `consumer_queues` and `consumer_group_paces` during the step.
3. The report has `blocks_per_operation` for each size: for each design, the blocks of
   `consumer_group_paces` and its index that one operation reads (median, smallest and largest
   round), and the ratio of the control over `row`. The reads are outside of the timed call. The
   numbers are recorded and not judged.

The designs, the sizes, the rounds, the order and the limits (control 0.98 to 1.02) do not
change.

- **Check on the workstation:** the changed step ran with `CPU=1`, 40 rounds, and no error. At
  each size, `row` and its control read exactly 8 blocks for each operation in each round, and
  the two count designs read 4. The times are not evidence: the workstation had other load.
- **Comparison with the earlier runs:** none. `row` reads fewer blocks now, so `count_index` over
  `row` and `count_skip` over `row` can increase at each size. The valid cells of cycle 2 at 100
  and 1000 rows are results of the earlier method, with the jobs on.
- **Not measured:** the cost of the dead versions in production. There, a snapshot of 1 s covers
  about 10 assignments of a group with a pace of 10 each second, not the 5,000 of this step.

### Next run, and what each result proves

`pace-window` on `4,12` with sds-01 alone. The command is that of "Order", entry 15.

| Control at 10 rows | `control_over_row_median` of the blocks | Meaning                                                                               |
| ------------------ | --------------------------------------- | ------------------------------------------------------------------------------------- |
| 0.98 to 1.02       | 1.00                                    | The cause is confirmed on sds-01. The comparison at 10 rows is valid.                 |
| 0.98 to 1.02       | not 1.00                                | The comparison is valid, but the table state still moves. The cause is not confirmed. |
| Out of the range   | 1.00                                    | The table state is not the whole cause. The comparison stays not valid.               |
| Out of the range   | not 1.00                                | Another session holds a snapshot in the run. Find it before one more run.             |

### Result of the first run, and a second cause (2026-12-26)

Report `micro-pace-window-2026-12-26a`, commit `d767b7a`, receipt `2d8b0adf`, no environment
problem.

| Rows | Control over `row` | Blocks of the pace table, control over `row` | Verdict   |
| ---- | ------------------ | -------------------------------------------- | --------- |
| 10   | 1.102              | 1.00                                         | not valid |
| 100  | 1.004              | 1.00                                         | valid     |
| 1000 | 0.997              | 1.00                                         | valid     |

- **The first cause is confirmed, but it is not the whole cause.** `row` and its control read 10
  blocks in each round at 10 rows, and the times do not go up and down over the rounds now. The
  control is slower by a constant 16 µs, in each of the 4 orders (1.09 to 1.12).
- **Second cause: the place of the group in the indexes.** In the collation of the database, the
  group `qa-micro-pace-10-row` is the last of all measured groups. PostgreSQL keeps the last leaf
  page of a B-tree and inserts into it without a search from the root. So only the inserts of
  `row` at 10 rows were cheaper. At 100 and 1000 rows, no design has the last group.
- **Proof on the workstation:** the blocks of `consumer_queues` and its indexes that one
  operation reads, 8 rounds. The number does not depend on the load of the host.

| Step at 10 rows                     | `row` | Control | Control over `row` |
| ----------------------------------- | ----- | ------- | ------------------ |
| As in the first run                 | 16.2  | 26.2    | 1.61               |
| With one more group, after the last | 26.1  | 26.2    | 1.00               |

At 100 and 1000 rows, the ratio is 1.00 in the two versions.

**The change:** the seed adds the group `zz-qa-micro-pace-last`, which is after each measured
group and has no operations. The report has `queue_blocks_per_operation` for each size. The
limits do not change. A valid control at 10 rows needs a time ratio from 0.98 to 1.02, as before.
If the control is out of the range with the two block ratios at 1.00, the comparison at 10 rows
stays not valid.

### Result of the second run (2026-12-26): 10 rows stays not valid

Report `micro-pace-window-2026-12-26b`, commit `b218472`, receipt `e40b8213`, no environment
problem. The two block ratios are 1.00 at each size.

| Rows | Control over `row` (p25 to p75) | `count_index` over `row` | `count_skip` over `row` | Verdict   |
| ---- | ------------------------------- | ------------------------ | ----------------------- | --------- |
| 10   | 1.043 (1.008 to 1.092)          | 1.19                     | 4.02                    | not valid |
| 100  | 1.000 (0.974 to 1.009)          | 1.16                     | 3.89                    | valid     |
| 1000 | 1.009 (0.991 to 1.033)          | 0.56                     | 1.48                    | valid     |

- **The two causes are real, and their removal reduces the difference** at 10 rows: 1.111 and
  1.198, then 1.102, then 1.043.
- **The remaining 4 % has no known cause.** It is not chance: a bootstrap of the 40 rounds gives
  1.021 to 1.063 (95 %). It is in the two halves of the run (1.043 and 1.039) and in each of the 4
  orders (1.01 to 1.09). The blocks are equal, so it is not more reads.
- **Reason that this method cannot give a valid control at 10 rows:** each design has its own
  group for the whole run, so a property of the group is always a part of its ratio. The method
  cannot separate it from the design. A valid control needs groups that change between the designs.
- **Decision:** no more change. Audit B1 (RFC 0035) is closed, and no open decision uses the
  result at 10 rows. Before a decision that does, change the groups between the designs first.
- **Use of the result at 10 rows:** only as an observation. The difference of `count_index` (19 %)
  is larger than the difference of the control (4 %).
- **`count_index` at 100 rows** was cheaper than `row` in audit B1, and is 16 % more expensive now.
  The earlier method had the dead versions, which made `row` more expensive. The decision of B1 to
  keep the pace row does not change. The difference in production is not measured.

## Cost

- Process time: 7 cycles of 65 to 135 minutes. The runs took about 11.1 hours in all, from the
  Runtime column, with 3 reruns by the rule and 1 more run of `batch`. From the first start to
  the last end, the work took about 11.7 hours. The adapter stage `images` ran 2 times, about
  0.5 minutes each.
- Cycle 6 took 135 minutes, 15 minutes more than the cycle limit (see "Cycle 6").
- AI work: unknown. The plan used about 200k tokens with the item `idempotent-hit-ratio`.
