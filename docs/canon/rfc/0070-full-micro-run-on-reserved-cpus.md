# RFC 0070: Full micro run on reserved CPUs

2026-12-22 · Claude Code · Outcome: done in 7 cycles, in parts; 3 comparisons not valid in 2 runs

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
  - The p25 of the share is above zero: the interval part of `watcher-idle`.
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
  to 40 over the median of rounds 1 to 10. A Q of 1.5 or more is marked "drift".
- **`idempotent`:** R1 of the item `idempotent-hit-ratio`, `idempotent-reserved-2026-12-22a`
  (commit `dcca694`), control 1.011. The report has two states of the probe: a cached plan
  before round 24 and a plan in each call after it (RFC 0057, "Result of the idempotent hit
  ratio"). Q: plain 1.01, control 1.00, the miss on a new root 1.40, the miss on a root of
  15 events 1.39, the hit 11.10 (drift). Only R1 counts for this run: the step now has the
  diagnostics of `4a7384a`, so each later run is a variant.
- **`idempotent-lookup`:** `idempotent-lookup-reserved-2026-12-22b` (commit `4a7384a`, by the
  rule for a harness defect: the run at `dcca694` failed on the anchor of the probe block).
  Each control is 0.985 to 1.004. Q is 0.94 to 1.04 in each design, except the probe alone at
  100 events with a hit: 1.33 (as built) and 1.27 (its control). No drift.

### Cycle 1 (2026-12-22, entries 1 to 14)

Each report is `.agents/benchmarks/micro/micro-full-<step>-2026-12-22a.json`, commit
`dcca694`, tree clean, `reserved` at the start and the end, no environment problem, no OOM
kill. The cycle took 87 minutes of runs. Each control that has a rule is valid.

| Entry | Step                 | Runtime | Control (rule)                              | Main result (median)                                                 | Memory limit      | Q of 1.5 or more                                         |
| ----- | -------------------- | ------- | ------------------------------------------- | -------------------------------------------------------------------- | ----------------- | -------------------------------------------------------- |
| 1     | `validation`         | 35 s    | none: recorded                              | function search over the cache 7.66; body check over append 1.08     | no                | none                                                     |
| 2     | `closed-check`       | 81 s    | none: recorded                              | b over a alone 1.19 to 1.22; with a publication 1.11 to 1.15         | no                | `closed_alone_1.a` 1.53                                  |
| 3     | `live-waiting`       | 187 s   | 1.000 (valid)                               | function over equality 1.00                                          | yes, 498 events   | none                                                     |
| 4     | `watcher`            | 217 s   | 0.989 to 1.009 (valid)                      | lookup over scan 4.68, 13.3 and 17.7 at 10, 100 and 1000 consumers   | no                | `watcher_cleanup` 2.57 and 2.65, `watcher_run_1000` 1.74 |
| 5     | `watcher-xact`       | 50 s    | 0.999 and 1.003 (valid)                     | transaction lock over session lock 0.51 (part), 0.89 (round)         | no                | none                                                     |
| 6     | `watcher-lock`       | 158 s   | 0.999 (valid)                               | blocks over W1 1.06                                                  | no                | none                                                     |
| 7     | `schedule-skip`      | 277 s   | 1.001 and 1.000 (valid)                     | flag over W1 0.85 (hit), 0.78 (miss)                                 | no                | none                                                     |
| 8     | `group-indexes`      | 688 s   | the empty index of `without`: recorded      | all indexes over none 1.02; each group index 0.99 to 1.01            | yes, 6,778 events | none                                                     |
| 9     | `attempt-checkpoint` | 551 s   | 0.995 to 0.997 (valid)                      | append 1.09, project 1.12 over none (item); tax 1.01                 | yes, 2,459 events | none                                                     |
| 10    | `registration`       | 156 s   | 1.021 and 1.013 (valid, 0.95 to 1.05)       | contract 1.63, subscription 115 at 100,000 over 100                  | no record         | none                                                     |
| 11    | `setting-retry`      | 96 s    | 1.000 (valid)                               | lookup over constant 3.69                                            | no                | none                                                     |
| 12    | `watcher-setting`    | 142 s   | 0.998 (valid)                               | setting over constant 1.24                                           | no                | none                                                     |
| 13    | `job-interval`       | 852 s   | share -0.00 % to 0.01 % of one core (valid) | share of one core: paused 0.1 %, `alter_job` 0.0 %, fixed skip 0.4 % | no                | none                                                     |
| 14    | `setting-cache`      | 247 s   | 1.001 (valid)                               | time check 0.30, no check 0.17 of the version check                  | no                | none                                                     |

- `registration` starts its own container, so its report has no environment record (see
  "Not measured").
- Three steps reached the memory limit of 1 GiB. A limit event alone does not fail a run.
- The cycle ended after entry 14 (87 minutes).

### Cycle 2 (2026-12-22, entries 15 to 22)

The same conditions as cycle 1. The cycle took 104 minutes of runs: entry 22 started at
83 minutes, before the budget of the script ended.

| Entry | Step              | Runtime | Control (rule)                                        | Main result (median)                                                        | Memory limit        | Q of 1.5 or more |
| ----- | ----------------- | ------- | ----------------------------------------------------- | --------------------------------------------------------------------------- | ------------------- | ---------------- |
| 15    | `pace-window`     | 354 s   | 1.111 (not valid) at 10; 1.000 and 1.002 at 100, 1000 | index count over row 1.07, 0.84, 0.56; skip count 3.18, 2.47, 1.33          | yes, 7,819 events   | none             |
| 16    | `batch`           | 1,248 s | 0.982 (not valid, append); 0.995 and 1.000 (valid)    | batch over single 0.95 (append), 0.95 (publish); shared checks 1.02         | no                  | none             |
| 17    | `watcher-idle`    | 1,203 s | 1.002 and 1.004 (valid); share p25 above zero (valid) | lookup over scan 3.06 and 12.2; share of one core at 1 s 0.67 % and 1.14 %  | no                  | none             |
| 18    | `setting-read`    | 324 s   | 1.001 and 1.000 (valid)                               | lookup 1.04, cache 1.03, setting 1.01 over constant (append)                | yes, 516 events     | none             |
| 19    | `recovery-notify` | 50 s    | 1.003 (valid)                                         | lookup over lineage 1.39                                                    | no                  | none             |
| 20    | `recovery`        | 1,279 s | 0.995 to 0.999 (valid)                                | recovery over dead letter 1.00, 0.98, 0.97 at 1, 10, 100                    | no                  | none             |
| 21    | `aggregates`      | 399 s   | 1.004 and 1.001 (valid)                               | variant E over none 2.51 (single), 2.25 (batch)                             | yes, 205,984 events | none             |
| 22    | `event-id`        | 1,354 s | 0.999 to 1.000 and 0.986 (valid); 1.024 (not valid)   | `nextval` over `uuidv7` 0.27 (cache 1), 0.15 (cache 32); append BIGINT 1.02 | yes, 351,612 events | none             |

- **Reruns** (rule of "Validity"): `pace-window` for the cells at 10, `batch` for the append,
  and `event-id` for the single append. They go in the next cycles.
- The cycle ended after entry 22.

### Cycle 3 (2026-12-22, entry 23 and two reruns)

The same conditions as cycle 1. The cycle took 65 minutes of runs.

| Entry | Step                 | Runtime | Control (rule)                    | Main result (median)                                                   | Memory limit          | Q of 1.5 or more |
| ----- | -------------------- | ------- | --------------------------------- | ---------------------------------------------------------------------- | --------------------- | ---------------- |
| 23    | `roots`              | 1,885 s | 1.001 and 1.016 (valid)           | append over none: b 2.83, c 3.14, d 5.28; upsert c 1.16, d 2.20 over b | yes, 2,499,246 events | none             |
| 15    | `pace-window`, rerun | 357 s   | 1.198 at 10 (not valid in 2 runs) | at 10: index count over row 1.09, skip count 3.19                      | yes, 7,548 events     | none             |
| 16    | `batch`, rerun       | 1,252 s | 0.995 for the append (valid)      | batch over single 0.97 (append), p25 to p75 0.94 to 1.01               | no                    | none             |

- The rerun of `batch` gives only the append. The rerun of `pace-window` gives no valid
  comparison at 10 rows; the cells at 100 and 1000 keep the values of cycle 2.
- The cycle ended after the rerun of `batch`.

### Cycle 4 (2026-12-22, entry 24 and one rerun)

The same conditions as cycle 1. The cycle took 81 minutes of runs.

| Entry | Step              | Runtime | Control (rule)                                                       | Main result (median)                                                                                           | Memory limit          | Q of 1.5 or more |
| ----- | ----------------- | ------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------- |
| 24    | `event-id-reads`  | 3,553 s | 14 of 16 valid; at 10 million, log growth 1.054 and assignment 0.918 | at 10 million over the UUID key: timeline 1.01 to 1.14, roots page 1.11 to 1.18, event statistics 1.11 to 1.16 | yes, 4,863,114 events | none             |
| 22    | `event-id`, rerun | 1,291 s | 1.032 for the single append (not valid in 2 runs)                    | no valid comparison for the single append                                                                      | yes, 324,078 events   | none             |

- `event-id-reads` runs once more, for the two statistics reads at 10 million events.
- The cycle ended after the rerun of `event-id`.

### Cycle 5 (2026-12-22, entry 25)

The same conditions as cycle 1. The cycle took 101 minutes of runs.

| Entry | Step           | Runtime | Control (rule)                                 | Main result (median)                                                                                          | Memory limit | Q of 1.5 or more |
| ----- | -------------- | ------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------ | ---------------- |
| 25    | `watcher-loop` | 6,052 s | share 0.000 % and -0.001 % of one core (valid) | share of one core at 100 and 1000 consumers: job each second 0.62 % and 0.68 %, loop at 1 s 0.05 % and 0.09 % | no           | none             |

- The cycle ended after entry 25.

### Cycle 6 (2026-12-22, entry 26 and one rerun)

The same conditions as cycle 1. The cycle took 135 minutes of runs: 15 minutes above the
cycle limit of 2 hours, because the rerun of `event-id-reads` took 71 minutes, against
59 minutes in its first run.

| Entry | Step                         | Runtime | Control (rule)                                                   | Main result (median)                                                                               | Memory limit          | Q of 1.5 or more |
| ----- | ---------------------------- | ------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------- | ---------------- |
| 26    | `dead-letter-sort --sizes 1` | 3,443 s | `control_valid` in 8 of 8 cells (valid)                          | upper limit 3.43 ms at 1 million events (two times the longest accepted cell, 1.72 ms)             | yes, 2,775 events     | none             |
| 24    | `event-id-reads`, rerun      | 4,250 s | log growth 0.997 (valid); assignment 0.975 (not valid in 2 runs) | log growth at 10 million over the UUID key: BIGINT 1.04, NUMERIC 1.01, NUMERIC with fractions 0.94 | yes, 5,376,801 events | none             |

- The cycle ended after the rerun of `event-id-reads`.

### Cycle 7 (2026-12-22, entry 27)

The same conditions as cycle 1. The run took 129 minutes (15:17 to 17:26 UTC), alone in its
cycle by the rule of "Order".

| Entry | Step                          | Runtime | Control (rule)                          | Main result (median)                                                                    | Memory limit           | Q of 1.5 or more |
| ----- | ----------------------------- | ------- | --------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------- | ---------------- |
| 27    | `dead-letter-sort --sizes 10` | 7,762 s | `control_valid` in 8 of 8 cells (valid) | upper limit 87.9 ms at 10 million events (two times the longest accepted cell, 44.0 ms) | yes, 11,359,623 events | none             |

- **Neighbors on sds-01 during the run:** another agent ran three short adapter runs of the step
  `validation` on the CPUs `5,13` in `bench.slice` (receipts `26832782`, 16:31:51 to 16:32:09
  UTC; `671b77f5`, 16:46:01 to 16:46:20; `5a4d4fbd`, 16:50:25 to 16:50:44), and one database
  container of its race test, also on `5,13`, for about 2 minutes (no receipt; from the note
  of that agent). The CPUs `4,12` of this run were not shared. The entry is judged by its
  controls, as "Validity" says: each cell is valid. The report has no environment problem.

## Outcome

- **Each of the 27 entries ran** at `dcca694`, plus `idempotent-lookup` at `4a7384a` (the rule
  for a harness defect). Each report has a clean tree, the label `reserved` at the start and
  the end, no environment problem and no OOM kill. The run was in parts, one step for each
  adapter run, so the database state of one full run is not measured.
- **Reruns:** `pace-window`, `batch`, `event-id` and `event-id-reads`, one time each.
- **Not valid in 2 runs** (recorded, no verdict): `pace-window` at 10 rows (1.111 and 1.198),
  the single append of `event-id` (1.024 and 1.032), and the assignment statistics of
  `event-id-reads` at 10 million events (0.918 and 0.975). The batch append of `batch` and the
  log growth read of `event-id-reads` are valid in their reruns.
- **Steps with no control, recorded only:** `validation`, `closed-check` and `group-indexes`.
- **Memory:** 11 steps reached the limit of 1 GiB. A limit event alone does not fail a run.
- **Runtimes:** SOP 0006 gives the runtime of each step alone from these runs.

## Cost

- Process time: 7 cycles of 65 to 135 minutes, about 11.8 hours of runs in all (with the 4
  reruns), and the adapter stage `images` 3 times (about 0.6 minutes each).
- Cycle 6 took 135 minutes, 15 minutes above the cycle limit (see "Cycle 6").
- AI work: unknown; the plan used about 200k tokens with item `idempotent-hit-ratio`.
