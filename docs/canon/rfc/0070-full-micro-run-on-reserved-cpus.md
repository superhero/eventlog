# RFC 0070: Full micro run on reserved CPUs

2026-12-22 · Claude Code · Outcome: rules set before the first run; the run is in parts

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

Short steps with no record in this repository first, then the long steps: `watcher-loop`
and `event-id-reads` (timeout 150 minutes), `dead-letter-sort --sizes 1`, and
`dead-letter-sort --sizes 10` (timeout 200 minutes). The default timeout fits the other steps.

## Not measured

`registration` starts a second container on the same CPU list, with no checks and no
environment record of its own (SOP 0019). Its result is recorded with that limit.

## Results

Not run yet.
