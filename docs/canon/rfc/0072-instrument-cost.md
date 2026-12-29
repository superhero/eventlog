# RFC 0072: Cost of the benchmark instruments

2026-12-22 · Developer and Claude Code · Outcome: rules set before the first run. Stage 1 done.
The idle pilot done (2026-12-23). The busy pilot failed on a harness defect, the defect is
fixed, and the busy pilot done after the fix. The measured runs done. The collector is `host`,
and the busy cell confirmed it on 2026-12-26. Stage 4 done: the SOPs name `host`, each edge read uses
it, and the check run has a valid control (2026-12-23)

## Job

Backlog item `instrument-cost`, [issue #27](https://github.com/superhero/eventlog/issues/27).
The harness reads the cgroup counters of the database on the host (`host`), in the database
(`sql`) or in the container (`exec`) (issue #17). No run measured what each read costs. Each
run must use the least intrusive evidence that is sufficient. The item also gives the
registration step the checks of the other steps, and adds the frequency, the thermal counters
and the other work on the run cores to the record (RFC 0061, "Not measured").

## Decisions of the developer

- **Runs at the same time.** The statement of the developer, 2026-12-22: "but you can run
  some of these in paralllel no? I mean what's the point with running them in isolation if we
  can't rely on simultanious tests taking place at the same time?" So the runs of this item
  can run while other runs use other CPUs of sds-01. Each run records its neighbors.
- **Accepted on 2026-12-22:** the materiality limit of 1,000 µs for each read, the pairs
  below, the adapter change for parallel runs in a separate work (not in this item), the pilot
  with sds-01 alone when the queue allows it, and the gate counterexample as the only run on
  the workstation.
- **Decisions with no gate.** The statement of the developer, 2026-12-23: "if you have failed
  in your process and see how to resolve it best, then we should ofc move forward and do that,
  right?" The coordinator of the session made the decision of "Decision on the collector"
  under this statement, in place of the stop of rule 8 and pilot rule 4.

## Facts that set the method

- **Hardware of sds-01:** the L3 cache (16 MB) is shared by the CPUs `0-15`, and
  `/sys/fs/resctrl` does not exist. Docker has one NVMe disk. Kernel 6.18, `intel_pstate`
  active. No pair of CPUs has its own cache.
- **Counters with no `perf`** (read on the host):
  - `cpu<n>/acpi_cppc/feedback_ctrs` has two cumulative counters, `ref` and `del`.
    `nominal_freq` is 0, so the record uses `cpufreq/base_frequency` (3,600,000 kHz). The
    mean frequency of the busy time of a span is `base_frequency * Δdel / Δref`. A span of
    1 s on CPU 1 gave 4.70 GHz.
  - `cpu<n>/thermal_throttle/*_count` and `*_total_time_ms` are cumulative.
  - `/sys/fs/cgroup/bench.slice/cpu.stat` gives `usage_usec` of all benchmark containers.
  - `highest_perf` of CPU 1 is 49. It can differ between cores, so microseconds and shares do
    not compare between pairs.
  - 200 reads of `feedback_ctrs` of CPU 1 from CPU 2 added 13 to the `CAL` count of CPU 1.
    One read can interrupt a busy CPU. So the harness reads `feedback_ctrs` only for the CPUs
    of the run and their siblings.
- **Registration in a full run:** the main container ran during the step, with the label and
  the same CPU list. The step had no preflight, no gate and no environment record.

## Pairs

- All runs of this item use `7,15`, after item `memory-calibration` (RFC 0071) has finished
  its runs on that pair. The synthetic neighbor of the pilot uses `6,14`, after item
  `idempotent-probe-custom-plans`.
- `4,12` is the pair of each earlier record. The choice of a pair only prevents a collision:
  no pair has its own cache.
- The record adds `highest_perf` and `base_frequency` of the run CPUs, and `reference_perf`
  and `nominal_perf` in each span record. `base_frequency` is the frequency of
  `nominal_perf`, so the mean frequency is `null` when the two levels differ.
- The preflight of the harness fails when a labeled container can use a CPU of the run or a
  sibling. The end checks fail the run when another labeled container, in the slice or not,
  can use a CPU of the run or a sibling at the end.

### Revision of the pair (2026-12-22, before the first run)

The coordinator of the session gave the pair on 2026-12-22: `7,15` is in use by item
`memory-calibration`, and `4,12` is free after the full micro run (RFC 0070). So:

- All runs of this item use `4,12` in place of `7,15`. Each `7,15` in this RFC, also in
  "Commands" (`R` is `--cpuset 4,12 --cgroup-parent bench.slice --max-load 12`), now reads
  `4,12`. The neighbor of the pilot and the other run of the two-run smoke stay on `6,14`.
- **Gate samples:** the rule "Gate of the pair" asks for samples of a new pair. `GATE_LIMIT`
  is from the samples of `cpu4` and `cpu12` with the reservation (RFC 0061, "Gate pilot"), so
  `4,12` needs no new samples, and the limit stays 5 %.
- The other rules do not change.

## What a neighbor can do to the paired difference

A neighbor is another benchmark run on other CPUs of sds-01. The paired difference is a state
less `none`, in one row.

| Shared part                       | Effect on a window                                         | Effect on the paired difference                                             | Record that shows it                                  |
| --------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------- |
| L3 cache, memory bandwidth        | The busy work is slower. The idle cell does little work.   | None while the neighbor is steady in the row. More spread when it changes.  | No counter. The time of `none`, and the control.      |
| Turbo and package heat            | A busy neighbor core lowers the frequency of the run core. | The same.                                                                   | Mean frequency and thermal counts of each window.     |
| Disk                              | Commit waits.                                              | None by design: the busy work does not write, and the idle jobs are paused. | I/O stall of the database in each window.             |
| Docker daemon (on `0-3,8-11`)     | An `exec` read is slower and less regular.                 | It changes the duration of `exec`, not its CPU time in the database.        | `read_ms` of each read, and the reads in each window. |
| Runner CPUs (`0-3,8-11`, quota 2) | The reads of the runner are late.                          | Fewer reads in a window. The cost is for each read done.                    | The reads done, and the runner counters.              |
| Kernel work for a neighbor        | Short work on the run cores at a container start or stop.  | Spread.                                                                     | Other work on the run cores (computed difference).    |

## Cells, states and measures

Two steps that run only when `STEP` names them: `instrument-idle` and `instrument-busy`. The
default steps of RFC 0070 stay. Each step is one cell and one adapter run.

- **States**, in the order of `balanced`: `none`, `control`, `host`, `sql`, `exec`, `span`.
  - `control` is `none` a second time.
  - `host`, `sql`, `exec`: K reads of the full record of `counterReader`, with that collector
    forced, at equal intervals in the window. `sql` uses a second session that stays open in
    each state.
  - `span`: K reads of the span counters of the run CPUs.
- **Meter, the same in each state:** one `host` read and one span read at each edge of each
  window. Without the host files, the step stops with a message.
- **`instrument-idle`:** the watcher and each job paused, as the paused state of
  `job-interval`. Window 20 s. K = 20, one read each second. 1 warm-up row and 12 rows.
  Measure: `usage_usec` of the database in the window.
- **`instrument-busy`:** one call of a plv8 function that calls `contract_validate` n times
  with the cached validator on one body (the work of `validation`, with no write). The lowest
  of 3 warm-up calls sets n for a window of 4 s. K = 20, one read each 200 ms while the call
  runs. 1 warm-up row and 30 rows. Measures: the time of the call on the database clock, and
  `usage_usec`. Each row uses a new session for the busy call, with one call that is not
  timed before its first window. The function does the CALLs in chunks of 10,000 (see "Cause
  of the OOM kill").
- **Paired difference of a row:** the measure of the state less the measure of `none`,
  divided by the reads done (K for `control`). Units: microseconds of database CPU for each
  read (both cells), and microseconds of work time for each read (busy cell).
- **Why K reads in a window:** 2 edge reads in a round of 1 s are below the noise of a row.
  The cost is judged at the real rate: 2 reads for each span.
- **Neighbor record of each window**, from the reads at its two edges: the CPU time of the
  other benchmark containers (`usage_usec` of the slice less that of the database), the mean
  frequency and the thermal counts of the run CPUs, the other work on the run cores, the I/O
  stall of the database, and the reads done with their `read_ms`.

## Limit and outcomes

**Materiality limit: 1,000 µs for each read** (accepted, 2026-12-22).

- The reads of one span can use one tenth of the half-width of its control band (SOP 0006).
- A share span: 20 s, band ±0.10 % of one core. 0.01 % of 20 s is 2,000 µs of CPU.
- A timed span: a round of 1 s (the shortest, RFC 0061), band ±2 %. 0.2 % of 1 s is
  2,000 µs.
- A span has 2 edge reads, so the limit is 1,000 µs for each read, in both units.

The rules:

1. **Control band:** the p25 and the p75 of the control difference are from -500 to +500 µs
   for each read. Then the control of the cell is valid.
2. **Outcome of a state in a cell with a valid control:** `below` when its p75 is below
   1,000 µs, `above` when its p25 is above 1,000 µs, and `inconclusive` otherwise. In a cell
   with no valid control, each state is `inconclusive`.
3. **Changed row:** the range (largest less smallest) across the windows of one row, of the
   neighbor share or of the mean frequency, is at or above its threshold. The neighbor share
   is the CPU time of the neighbors in a window over the length of the window, as a share of
   one core, so windows of different lengths compare. The mean frequency is in kHz. The pilot
   sets the two thresholds.
4. **Problem, the run fails:** at the start or the end, another labeled container can use a
   CPU of the run or a sibling.
5. **Disturbed cell:** its control is not valid, and a quarter or more of its measured rows
   are changed rows. A disturbed cell does not count. Run it again one time. If it is
   disturbed again, run it one time with no other labeled container on sds-01. Record each
   report. After that, the cell is `inconclusive`.
6. **Not valid with fewer changed rows:** find the cause. Do not run again to get a valid
   control.
7. **The collector that the SOP names:** the first collector in the order `host`, `sql`,
   `exec` that is `below` in both cells and both units. The order of SOP 0019 decides between
   two collectors that are `below`, not the median. `inconclusive` counts as `above` here.
8. **No collector is `below`:** set `Stopped`. The developer decides. `Done when` does not
   change.
9. Never remove a row. Never change a band or a threshold after a run. A row with no read in
   a window keeps the difference `null`, and the report counts it. A state with such a row is
   `inconclusive`, and a control with such a row is not valid.
10. **Percentiles:** the p25, the median and the p75 of n values are the sorted values at the
    index `floor(0.25 * (n - 1))`, `floor(0.5 * (n - 1))` and `floor(0.75 * (n - 1))`, from
    0, as `at` in `qa/microbench.js`. With 12 rows the p75 is the 9th value, and with 30
    rows the 22nd value.
11. **`span`:** if `span` is not `below` in a cell and a unit, the span counters stay only in
    the start and the end record of each run (`hostCounters(limits, { span: false })` for each
    other record), and the RFC records that the windows have no frequency there.
12. **The named collector with `CPUSET`:** stage 4 decides how a run uses it: each edge read
    and each record of the run uses that collector, and a run that cannot read with it fails
    at its start. The SOPs get that rule in stage 4.

A failure to find a difference is not a proof that the cost is small: an `inconclusive`
state stays `inconclusive`.

## Stages

| Stage | What                                                                                    | Evidence for a collector |
| ----- | --------------------------------------------------------------------------------------- | ------------------------ |
| 1     | Code, the gate counterexample, the smokes on sds-01, and one smoke of two runs at once. | no                       |
| 2     | Pilot with the synthetic neighbor. It sets K, the window and the two thresholds.        | no                       |
| 3     | Measured runs: one of each cell, at the commit of the rules of stage 2.                 | yes                      |
| 4     | The SOPs name the collector, the edge reads change, one check run, and the item closes. | no                       |

- `perf stat` is not a stage. It needs an install and the approval of the developer.
- **First check of stage 1:** the span counters are not `null` in the runner. If they are
  `null` with the mount of the CPU files, stop and find the cause. This is not an install.
- **Check of the first smoke:** `core_throttle_count` and `core_throttle_ms` are the sum over
  the run CPUs and their siblings. If two threads of one core give the same core count, the
  sum counts each event two times. Compare the counts of `7` and `15` in the first smoke, and
  record the result here before a run uses the throttle counts.
- **Check of the smoke of two runs at once:** the receipts must show that the run on `7,15`
  started after the database on `6,14` started and ended before it stopped, and the neighbor
  record of the run on `7,15` must show the CPU time of the run on `6,14`. If the two runs do
  not overlap, the smoke does not count: run it again.

### Pilot (stage 2)

`--neighbor 6,14`. Run it only with no other labeled container on sds-01.

- The harness starts a second database container on `6,14` in the slice, with the label and
  the limits. Its load: 2 sessions that scan a table of 256 MB in a loop (CPU, cache,
  memory), 1 session that commits one row in a loop (disk), and one `exec` of `true` each
  100 ms (Docker daemon).
- Three modes: `quiet` (load off), `steady` (load on in the whole row), `on-control` (load on
  only in the `control` window). Each mode has whole balanced sets of 6 rows: 1 set in the
  idle cell (18 rows), 2 sets in the busy cell (36 rows).
- The report gives each difference for each mode apart.

Rules of the pilot:

1. A threshold is two times the largest range of the `quiet` and `steady` rows. For the
   neighbor share it is at least 0.05 of one core (`GATE_LIMIT`). The threshold must be
   below the smallest range of the `on-control` rows. A quantity that cannot meet this rule is
   not used. If no quantity meets the rule, stop and find the cause.
2. `on-control` is the counterexample (SOP 0021, step 7): each of its rows must be a changed
   row, and no `quiet` or `steady` row. The record says if the control leaves its band in each
   cell. If the control stays in the band, that neighbor does not disturb that cell.
3. If a median of `steady` differs from the median of `quiet` by 500 µs or more in a cell,
   the measured run of that cell runs with no other labeled container on sds-01.
4. If the control of the `quiet` rows is not in its band in the busy cell, use a window of
   8 s with K = 40. More rows do not make a p25 to p75 smaller. If the control is still out,
   stop: the developer decides.

The outcome rule and the changed-row rule are pure functions in `qa/instrument-cost.js`, with
synthetic input on each side of each limit (`qa/instrument-cost.test.js`).

## Rules fixed now, and values set later

- **Fixed now:** the pairs, the states, the meter, the limit, the control band, the three
  outcomes, the changed-row rule, the disturbed rule, the rule for the named collector, and
  the rules of the pilot.
- **Set later, each by its rule above, and committed before the runs that use it:** K, the
  window and the two thresholds (by the pilot, before stage 3), and the gate samples of the
  pair (below).
- **Environment of each report:** no failed status, no problem, `reserved` at the start and the
  end, the CPU list `7,15` in effect, the gate passed, the commit of the rules, a clean tree,
  and the image ID of the receipt.
- **Gate of the pair:** `GATE_LIMIT` is from the CPUs 4 and 12. Take 61 read-only samples of
  `cpu7` and `cpu15` with the reservation and with no labeled container on the pair (state B,
  SOP 0019). Commit them before the first adapter run on the pair. The limit stays 5 % when
  two times the largest share is at most 5 %. If not, stop. State A is not possible while
  other runs use the reservation.
- **Load gate:** `--max-load 12` (the headroom limit of the adapter), because neighbors add to
  the load. The start gate of the harness decides.

## Commands

`R` is `--cpuset 7,15 --cgroup-parent bench.slice --max-load 12`. `M` is
`make bench-micro CPUSET=7,15 CGROUP_PARENT=bench.slice`.

| Stage | Adapter command (`node .agents/qa/swarm.js micro ...`)                                           | `make` command of the same run         |
| ----- | ------------------------------------------------------------------------------------------------ | -------------------------------------- |
| 1     | `registration instrument-registration-<d> R`                                                     | `M STEP=registration`                  |
| 1     | `validation,registration instrument-registration-full-<d> R`                                     | `M STEP=validation,registration`       |
| 1     | `instrument-idle instrument-idle-smoke-<d> R --budget 3`                                         | `M STEP=instrument-idle BUDGET=3`      |
| 1     | `attempt-checkpoint` on `6,14`, and while its database runs, `instrument-busy` on `R --budget 3` | `M STEP=instrument-busy BUDGET=3`      |
| 2     | `instrument-idle instrument-idle-pilot-<d> R --neighbor 6,14`                                    | `M STEP=instrument-idle NEIGHBOR=6,14` |
| 2     | `instrument-busy instrument-busy-pilot-<d> R --neighbor 6,14`                                    | `M STEP=instrument-busy NEIGHBOR=6,14` |
| 3     | `instrument-idle instrument-idle-<d> R`                                                          | `M STEP=instrument-idle`               |
| 3     | `instrument-busy instrument-busy-<d> R`                                                          | `M STEP=instrument-busy`               |
| 4     | `job-interval instrument-job-interval-<d> R`                                                     | `M STEP=job-interval`                  |

The gate counterexample, on the workstation, starts no container. It must give exit code 1
and a failed report with the gate reason:

```sh
taskset -c 0 timeout 600 yes > /dev/null &
make bench-micro STEP=registration CPUSET=0 OUTPUT=.agents/benchmarks/micro/instrument-gate-fail.json
```

## Edge reads (stage 4, after the result)

This is a method change, after the measured runs.

- `containerCpu` in `qa/microbench.js`, the meter of `watcher-idle`, `job-interval`,
  `watcher-loop` and `event-id`, and the two `throttled()` helpers use the reader of the run,
  and thus the collector that the SOP names.
- `qa_micro_pace`: keep its two `pg_read_file` reads if `sql` is `below`, and say so here. If
  not, move them to the client, around the call.
- The paused shares of `watcher-idle`, `job-interval` and `watcher-loop` have 2 `exec` reads
  now. So absolute shares do not cross this change. Net shares and ratios do.
- **Correction (2026-12-23, after the review):** "Net shares and ratios do" is true by design
  only. The check run did not confirm it: its net medians are about two times those of
  RFC 0070 ("Check run"). Item `job-interval-two-levels` holds this.

### Change of the edge reads (stage 4, 2026-12-23)

The collector is `host` ("Decision on the collector"). No edge read keeps `exec` or `sql`:

| Edge read                                                                   | Before                                 | Now                                                      |
| --------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------- |
| `containerCpu`, the meter of `watcher-idle`, `job-interval`, `watcher-loop` | `exec` of `cat cpu.stat`               | the reader of the run (`readCounters`), `usage_usec`     |
| `containerCpu`, the CPU time of `event-id` (`event_id_make_sessions_cpu`)   | `exec` of `cat cpu.stat`               | the same                                                 |
| `throttled()` of `dead-letter-sort` and of `event-id-reads`                 | `sql`, `pg_read_file` on the client    | the reader of the run, `throttled_usec` (`counterDelta`) |
| `qa_micro_pace`                                                             | `sql`, `pg_read_file` in the procedure | the reader of the run, on the client, around the `CALL`  |

- **`qa_micro_pace`:** `sql` is `below` in the idle cell (p75 908 µs), but `inconclusive` in
  the busy cell. So it is not `below` in both cells, and its two `pg_read_file` reads move to
  the client, around the `CALL`. The procedure has no `throttled_periods` and `throttled_us`
  now. The span of the pause count now also has the round trip of the `CALL`.
- **The reader of the run:** with `CPUSET`, `counterReader` gets `collector: 'host'`
  (`runCollector`), in the main run and in the registration step. A run that cannot read the
  host files fails at its start (rule 12). `environmentProblems` also gives a problem for a
  record of another collector with `CPUSET`, so `qa/capacity.js` and `qa/latency.js` fail at
  their start too. Their readers choose the collector. `qa/capacity.js` does not change.
- **With no `CPUSET`:** the reader selects the collector as before: `host` when the files are
  visible, else `sql` on the main session. So a run with no `CPUSET` and no host files now
  reads the meter with `sql`, not `exec`. Such a run is not on reserved CPUs and is not
  evidence for a share (SOP 0019).
- **Rule 11:** the record of each repeat of `due-drain` and `due-read` (`environment_start`,
  `environment_end`) has no span counters now (`hostCounters(limits, { span: false })`). The
  start and the end record, and each restart record in `qa/capacity.js`, keep them. The
  meter of the instrument steps keeps a span read at each window edge: it is the measure of
  the cell, and item `instrument-busy-control` uses the same method.
- **What does not cross this change:** each absolute share of `watcher-idle`, `job-interval` and
  `watcher-loop`, and each CPU time of `event_id_make_sessions_cpu`, from before this change. Each
  paused or idle window of 20 s (55 s in `watcher-loop`) had 2 `exec` reads, about 2 × 18,444 µs of
  database CPU (the idle median), so about 0.18 % of one core. Net shares (a state less `paused`)
  and ratios cross this change, because each state of a run had the same reads.
- **Correction (2026-12-23, after the check run):** the 0.18 % above used the cost of the
  `exec` state of the idle cell, which reads 15 files with `sh`. The meter read only
  `cat cpu.stat`. The check run gives a difference of 0.059 % of one core from RFC 0070, with
  the limits that "Check run" gives.
- **Correction (2026-12-23, after the review):** "Net shares [...] cross this change" is true
  by design only. The check run did not confirm it ("Check run", "Net shares").
- `qa/plv8-threads.js` keeps its `pg_read_file` reads: it reads counts and sizes, not a span.
- **Tests** (`qa/environment.test.js`): a record of `sql` or `exec` with `CPUSET` is a problem,
  at the start and at the end, and not with no `CPUSET`. `runCollector`. `counterDelta`, with
  a value that is not known and a counter that went down.

## Stage 1 record (2026-12-22)

Each run is at commit `c3740f9` from a clean detached worktree with its own `node_modules`,
on `4,12` with `--cgroup-parent bench.slice --max-load 12`, image
`eventlog-qa-postgres:in-fc1d26474a3a9171` (`sha256:1be59b7c…`, not built for the runs). Each
report has no failed status and no problem, `reserved` at the start and the end, the gate
passed with shares of 0 % on `4` and `12`, and an empty `neighbors_end`. Other runs used
`5,13` and `7,15` at the same time.

| Report (`.agents/benchmarks/micro/`)       | Command                                                           | Result                                                                                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `instrument-registration-2026-12-22a`      | `registration`                                                    | `environment` is the block of the step: start, end, memory, span. Control 0.997 (0.95 to 1.05). At the memory limit.                          |
| `instrument-registration-full-2026-12-22a` | `validation,registration`                                         | The main block and `environment.registration`, each with the gate, `reserved` at both ends, start, end, memory and span. Control 1.006.       |
| `instrument-idle-smoke-2026-12-22a`        | `instrument-idle --budget 3`                                      | 2 of 13 rows (budget). The one measured row: `host` 48, `sql` 297, `exec` 19,095, `span` -12 µs of database CPU for each read; control 44.    |
| `instrument-busy-smoke-2026-12-22a`        | `instrument-busy --budget 3`                                      | 7 of 31 rows (budget), n = 248,818. Control not valid: p25 -7,865, p75 +1,468 µs for each read. `exec` p25 to p75 39,411 to 44,144 µs of CPU. |
| `instrument-gate-fail-2026-12-22a`         | `STEP=registration CPUSET=0`, CPU 0 busy with `yes` (workstation) | Exit code 1, status `failed`, the gate reason (CPU 0 100 % busy) as a problem, no container record.                                           |

- **First check of stage 1:** the span counters are not `null` in the runner. Example
  (busy smoke): mean frequency 4.26 GHz, other work 377,387 µs in 192 s, neighbor CPU time
  514.5 s in 192 s (about 2.7 cores of the other runs).
- **Check of the thermal counts:** in the busy smoke, `cpu4` and `cpu12` each gave 1 core
  throttle event, and the sum gave 2. The two threads of one core give the same core count,
  so the sum counts each event two times. The record must give the count of each core once
  before a run uses the throttle counts.
- **Check of the two-run smoke:** the planned run on `6,14` was cancelled, because item
  `bimodal-cells` needed `6,14`. The other run is the live run on `7,15` (container
  `priceless_moser`, a run of item `memory-calibration`, started 19:09:27 UTC), and the run on
  `5,13` (container `upbeat_joliot`, started 18:19:48 UTC). The busy smoke ran from 19:13:27
  to 19:16:46 UTC (receipt `4b936a0d`, report times), and both containers still ran after
  it. So the run on `4,12` was fully in both runs, and its neighbor record shows their CPU
  time.
- **Not judged:** the smokes are not evidence for a collector (stage 1). The busy cell had
  rows of the work time of `none` from 4.38 to 4.70 s for a fixed n, so its spread is much
  larger than the control band. The pilot decides this with its rule 4.

## Pilot record (2026-12-23)

Both runs are at `53077e5` (tag `run/instrument-pilot`), from a clean worktree, on `4,12` with
`--cgroup-parent bench.slice --max-load 12 --neighbor 6,14`, with no other labeled container
on sds-01. `make check` passed at that commit.

### `instrument-idle-pilot-2026-12-23a` (receipt `f7f1913e`)

No problem, `reserved` at the start and the end, the gate passed, 19 of 19 rows (1 warm-up,
6 of each mode), no load error, a scan table of 241 MB.

| Quantity of rule 1             | Largest range, `quiet` and `steady` | Smallest range, `on-control` | Threshold by rule 1                    |
| ------------------------------ | ----------------------------------- | ---------------------------- | -------------------------------------- |
| Neighbor share (of one core)   | 0.0047                              | 1.948                        | 0.05 (the floor; two times is 0.0095)  |
| Mean frequency of the run CPUs | 2,061,785 kHz (`quiet`)             | 2,637,783 kHz                | none: two times is not below 2,637,783 |

- **Rule 2 (counterexample):** each `on-control` row is a changed row, and no `quiet` or
  `steady` row is one. The control stays in its band in each mode (`on-control`: p25 -244,
  p75 -227 µs for each read), so this neighbor does not disturb the idle cell.
- **Rule 3:** the median of `steady` differs from that of `quiet` by 500 µs or more: `sql`
  900 against 202, `exec` 18,387 against 18,913. So the measured run of the idle cell runs
  with no other labeled container on sds-01.
- In an idle window the run CPUs have little busy time, so the mean frequency of that busy
  time spreads by about 2 GHz between windows. That is why the frequency fails rule 1.
- Medians for each read, `quiet` rows (not evidence for a collector, stage 2): `host` -3,
  `sql` 900, `exec` 18,387, `span` -7 µs of database CPU.

### `instrument-busy-pilot-2026-12-23a` (receipt `12800933`): failed

- The first try did not start: the adapter could not inspect a container that was being
  removed after the idle run ("the QA containers are not known"). The second try ran.
- After 14 of 37 rows, the database had 1 OOM kill: the server process of the busy call was
  stopped with signal 9, and the run failed. The report has `status: failed` and keeps the
  environment record, but not the rows.
- **Cause (harness defect):** the session of the busy call grows in each call. The smoke of
  2026-12-22 had 640 MB of anon memory after 7 rows. The pilot reached the limit of 1 GiB
  after 14 rows. The plans that are not freed are not the cause: see "Cause of the OOM kill".
- The thresholds, K and the window of the busy cell wait for a busy pilot that passes. Fix
  the defect first (SOP 0005, "Defects"), then run the busy pilot again with sds-01 alone.

### Cause of the OOM kill (2026-12-23)

Measured on the workstation, in temporary containers of `eventlog-qa-postgres:local` with a
memory limit of 1 GiB and no swap, with the init SQL of the worktree and the contract
`qa-micro`. Each call of the busy function had n = 250,000, as in the smoke (248,818). After
each call, the probe read `RssAnon` of the server process of the session, the `anon` of the
container cgroup, the sum of `pg_backend_memory_contexts`, and `plv8.memory_usage()`.

| Function, one session                | `RssAnon` of the session after the call (MB)                    | Contexts | V8 heap  |
| ------------------------------------ | --------------------------------------------------------------- | -------- | -------- |
| Pilot function (53077e5), 45 calls   | call 1: 31, 2: 323, 14: 336, 15: 431, 27: 517, 39: 609, 45: 621 | 2 to 3   | about 11 |
| The same, each plan freed, 30 calls  | call 2: 323, 15: 431, 27: 516, 30: 536                          | 2.1      | about 11 |
| Chunks of 10,000 (the fix), 32 calls | call 1: 48, 10: 122, 20: 205, 32: 300                           | 2.1      | about 11 |

- **One call holds about 1.2 kB for each execution.** A memory context dump in the first
  call of the pilot function gave `SPI Proc` 293,601,280 bytes (288 MB used). This memory is
  for each execution of a prepared statement with its 4 arguments from plv8 (text, text, text
  and jsonb), not for the CALL of a plv8 procedure. The peak in one call of 100,000
  executions, for each execution: 1,172 bytes for a `SELECT` of the 4 arguments that calls no
  routine, 1,311 bytes for `CALL contract_validate` with the 4 arguments, 157 bytes for a
  `CALL` of an empty plv8 procedure with no argument, and 24 bytes for `SELECT 1`. The memory
  is free again at the end of the call. But `malloc` keeps it in the process: after call 2 the
  session stays at about 323 MB.
- **Each execution also keeps about 32 bytes until the session ends.** The growth is
  about 8 MB for each call of 250,000 in each variant. This memory is in no memory context
  (the sum stays near 2 MB). The V8 heap (`total_heap_size`) stays near 11 MB. Six calls in a
  row give about 48 MB for each row. With the 1.2 kB of one call and the other processes, the
  memory reaches the limit of 1 GiB after about 14 rows.
- **The plans are not the cause.** Each call leaked 6 plan contexts (about 13 kB). But the
  function that frees its plans increased by the same quantity: 536 MB against 537 MB after
  30 calls (a second session of the pilot function).
- **The leak is in plv8.** Loops of 100,000 statements in one function, 12 calls, growth from
  call 2:

  | Loop                                                  | Growth for each statement |
  | ----------------------------------------------------- | ------------------------- |
  | JavaScript only, no SPI                               | 0 bytes                   |
  | Prepared `SELECT 1`, and `SELECT $1::jsonb` with body | 0 bytes                   |
  | plv8 `CALL` of an empty plpgsql procedure             | 0 bytes                   |
  | plv8 `CALL` of an empty plv8 procedure                | 31.5 bytes                |
  | plv8 `CALL contract_validate`                         | 31.5 bytes                |
  | plpgsql `CALL` of the empty plv8 procedure            | 30.4 bytes                |
  | plpgsql `CALL contract_validate`                      | 29.4 bytes                |
  | plv8 3.2.5 (research image), the empty plv8 procedure | 32.5 bytes (plv8 caller)  |

- **Scope (review of 2026-12-23, probes in temporary containers):** the leak is about
  32 bytes for each execution of a statement, for each plv8 routine that the statement calls.
  The routine can be a procedure (`CALL`), a function (`SELECT` or `PERFORM`) or a trigger
  function. From a plpgsql loop of 100,000 statements, less the V8 heap: `CALL` of a plv8
  procedure 32.7 bytes, `PERFORM` of a plv8 function 32.5 bytes, an `INSERT` of one row with
  a plv8 trigger 32.4 bytes. One `INSERT` of 100,000 rows with the plv8 trigger adds nothing.
  The same plpgsql routines add nothing. An append by `log_insert_with_retry` calls 2 plv8
  routines, and keeps 64.6 bytes.
- **What frees it:** `SELECT plv8_reset ()` after each statement stops the growth (the
  session stayed at 6 MB). So the memory is free for reuse. `DISCARD ALL` does not stop it.
  `plv8_reset ()` also clears the caches of plv8 in the session (the validators and the
  connection ID).
- **Correction (2026-12-26):** this applies only to a reset by the user that runs the routines. The
  routines of the product run as `owner_log`, so a reset by a login frees nothing ("Memory of a
  real session").

**Fix (SOP 0005, "Defects", item 1), in `qa/instrument-steps.js`:**

- **A new session for each row.** The end of the session frees the 32 bytes of each
  execution. `plv8_reset ()` can also free them, but it clears the validator cache, which is
  part of the measured work. The six windows of a row use one session, so the paired
  difference of a row keeps its method. A session for each call adds a cold session to each
  window. The main session only sets n.
- **One call that is not timed** in each new session, before the first window. In a new
  session, the first call of 1,000 took 64 to 85 ms, and the next calls took 42 to 66 ms. So
  a cold session costs more than the control band. The row records the time of this call as
  `session_warmup_us`. This is a change of the method of the busy cell, before the first busy
  pilot that passes.
- **Chunks of 10,000.** `qa_micro_instrument_busy` calls `qa_micro_instrument_chunk`. This
  function does at most 10,000 executions, and frees their 1.2 kB when it returns. One call of
  250,000 then holds about 50 MB, not about 310 MB. With the window of 8 s of pilot rule 4,
  n is about 500,000, and one call with no chunks holds about 580 MB. The chunks keep that
  call below the limit. They add one `SELECT` for each 10,000 executions to the work. They do
  not stop the growth of a session.
- **Plans freed:** each function frees its prepared plans.
- **Record:** each window has `anon_bytes`, the anon memory of the database at its end. The
  cell has `memory`: the largest `anon_bytes` of each row, and the growth from the first row to
  the largest later row. `grows` is true above 64 MiB (`memoryGrowth` in
  `qa/instrument-cost.js`, with a test on each side of the limit). With one session for the
  cell, the growth is about 48 MB for each row, so `grows` is true from row 3. When `grows` is
  true, the report has a problem, and the run fails.

**Check of the fix (workstation, 250,000, the function text of the worktree):** 6 rows, each
with a new session, one call that is not timed and 6 timed calls. The anon of the container
after the 6 timed calls of each row: 110, 111, 111, 111, 108 and 111 MB. In each row, the
session increased from 54 MB to 96 MB. With one session, the chunked function increased from
48 MB to 300 MB in 32 calls (the table above). `make format`, `make lint` and `make check`
pass.

**Correction (2026-12-23, after the review):** the first text of this section and the commit
of the fix (`e4397e9`) said that each CALL of a plv8 procedure holds the 1.2 kB, and that only
the end of the server process frees the 30 bytes. The two statements are not correct. The
items above give the measured scope.

**Risk outside this item:** each long session that executes statements that call plv8
routines increases by about 32 bytes for each routine of each statement, also in production
(for example, a pooled session that appends events). This item does not fix it. The developer
added a backlog item for it (SOP 0005, "Defects", item 3).

### Busy smoke and pilot after the fix (2026-12-23)

Both runs are at `9536df1` (tag `run/instrument-busy-pilot`, on main `716f2e8`, with the same
`qa/`, `sql/` and `lineage/` trees), from a clean worktree, on `4,12`
with `--cgroup-parent bench.slice --max-load 12`, with no other labeled container on sds-01,
image `eventlog-qa-postgres:in-fc1d26474a3a9171` (`sha256:1be59b7c…`, not built for the runs).
Each report has no problem, `reserved` at the start and the end, the gate passed, an empty
`neighbors_end` and no OOM kill.

**Smoke, `instrument-busy-smoke-2026-12-23b` (receipt `4503fbcd`), `--budget 3`:** 7 of 31
rows, n = 243,220.

- `memory.row_peaks` has a value for each row: 127, 127, 129, 127, 127, 127 and 127 MiB. The
  growth is 2.3 MiB, and `grows` is false. In each row, the anon memory increases from about
  81 MiB to 127 MiB and decreases at the next row.
- `session_warmup_us` has a value for each row: 3,741,122 to 3,805,523 µs.

**Pilot, `instrument-busy-pilot-2026-12-23b` (receipt `a1f4cf41`), `--neighbor 6,14`:** 37 of
37 rows (1 warm-up, 12 of each mode), n = 241,604, no load error, a scan table of 241 MB.
`memory.row_peaks` is 128 MiB in each row (growth 0.7 MiB). The work time of `none` is 3.67 to
4.07 s. A window has 18 to 20 reads of K = 20: the call ends before the last reads.

| Quantity of rule 1             | Largest range, `quiet` and `steady` | Smallest range, `on-control` | Threshold by rule 1                 |
| ------------------------------ | ----------------------------------- | ---------------------------- | ----------------------------------- |
| Neighbor share (of one core)   | 0.0450 (`quiet`)                    | 1.940                        | 0.09 (two times 0.0450)             |
| Mean frequency of the run CPUs | 208,470 kHz (`steady`)              | 93,794 kHz                   | none: two times is not below 93,794 |

- **Rule 2 (counterexample):** with the threshold 0.09, each `on-control` row is a changed
  row, and no `quiet` or `steady` row is one. The control leaves its band in `on-control` (CPU:
  p25 7,105, p75 9,489 µs for each read), so this neighbor disturbs the busy cell.
- **Rule 3:** the median of `steady` differs from that of `quiet` by 500 µs or more in the CPU
  unit: `host` 256 against -307, `sql` 1,001 against 312, `span` 1,750 against 132. So the
  measured run of the busy cell runs with no other labeled container on sds-01.
- **Rule 4:** the control of the `quiet` rows is not in its band: CPU p25 -1,474, p75 1,373 µs
  for each read. Work: p25 -1,287, p75 1,253 µs. So the busy cell uses a window of 8 s with
  K = 40. If the control of the measured busy run is still not in its band, stop: the
  developer decides.
- Medians for each read, `quiet` rows, CPU unit (not evidence for a collector, stage 2):
  `host` -307, `sql` 312, `exec` 38,694, `span` 132 µs.

### Rules of stage 2 (2026-12-23)

Committed before the measured runs, by the pilot rules, in `CELLS` and `THRESHOLDS` of
`qa/instrument-steps.js`:

| Cell   | Window | K   | Rows   | Neighbor share threshold | Mean frequency threshold |
| ------ | ------ | --- | ------ | ------------------------ | ------------------------ |
| `idle` | 20 s   | 20  | 1 + 12 | 0.05 (the floor)         | none                     |
| `busy` | 8 s    | 40  | 1 + 30 | 0.09                     | none                     |

- The mean frequency fails pilot rule 1 in both cells, so a changed row uses only the
  neighbor share.
- Both measured runs run with no other labeled container on sds-01 (pilot rule 3).

### Measured runs (stage 3, 2026-12-23)

Both runs are at `e4bc230` (tag `run/instrument-measured`, the commit of the rules of stage 2,
on main `7ac97fb`, with the same `qa/`, `sql/` and `lineage/` trees),
from a clean worktree, on `4,12` with `--cgroup-parent bench.slice --max-load 12`, with no
other labeled container on sds-01, image `eventlog-qa-postgres:in-fc1d26474a3a9171`. Each
report has no problem, `reserved` at the start and the end, the gate passed, an empty
`neighbors_end`, no OOM kill and `memory.grows` false. `make lint` and `make check` passed at
that commit.

**`instrument-idle-2026-12-23a` (receipt `a356c06c`):** 13 of 13 rows, no changed row
(threshold 0.05). Control: p25 -45, median -12, p75 8 µs for each read, so it is valid.

| State  | p25    | Median | p75    | Outcome |
| ------ | ------ | ------ | ------ | ------- |
| `host` | -49    | -4     | 26     | `below` |
| `sql`  | 242    | 689    | 908    | `below` |
| `exec` | 18,372 | 18,444 | 19,388 | `above` |
| `span` | -38    | -7     | 7      | `below` |

Microseconds of database CPU for each read.

**`instrument-busy-2026-12-23a` (receipt `10c5f9dd`):** 31 of 31 rows, n = 478,985, a window
of 8 s with K = 40 (36 to 40 reads done), no changed row (threshold 0.09). `memory.row_peaks`
is 192 MiB in each row. The control is not in its band in either unit: CPU p25 -876, p75
602 µs. Work: p25 -941, p75 601 µs for each read. So each state is `inconclusive` (rule 2).

| State  | CPU p25 | CPU median | CPU p75 | Work p25 | Work median | Work p75 |
| ------ | ------- | ---------- | ------- | -------- | ----------- | -------- |
| `host` | -956    | -168       | 868     | -866     | -194        | 821      |
| `sql`  | -333    | 542        | 1,291   | -590     | 263         | 1,009    |
| `exec` | 38,087  | 39,206     | 39,822  | 12,803   | 13,720      | 14,159   |
| `span` | -813    | -56        | 458     | -723     | -91         | 363      |

- **Pilot rule 4:** the control of the busy cell is still not in its band with a window of 8 s
  and K = 40. So each state of the busy cell is `inconclusive` (rule 2). Pilot rule 4 then
  says: stop, the developer decides. The coordinator decided under the statement of the
  developer of 2026-12-23 ("Decisions of the developer"), and the cell does not run again now
  (see "Decision on the collector"). The quiet control of the pilot
  (4 s) was p25 -1,474, p75 1,373 µs. At 8 s it is p25 -876, p75 602 µs.
- **Rule 6:** no row is a changed row, so the cell is not disturbed. The cause is the spread of
  the busy work itself: the work time of `none` is 7.33 to 7.48 s for a fixed n. The run is not
  run again to get a valid control.
- **Rules 7 and 8:** no collector is `below` in both cells. "Decision on the collector" gives
  the decision after this result.
- **Rule 11:** `span` is `below` in the idle cell, and `inconclusive` in the busy cell. So by
  rule 11, the span counters stay only in the start and the end record of each run.
- Not judged (control not valid): the busy medians of `exec` (about 39 ms of CPU for each
  read) are far above the limit in both units.

### Decision on the collector (2026-12-23)

The coordinator of the session decided on 2026-12-23, under the statement of the developer of
that day ("Decisions of the developer", "Decisions with no gate"), in place of the stop of
rule 8 and pilot rule 4. The instruction of the coordinator: "do not run the busy cell again
now. [...] decide the collector from the evidence [...] So SOP 0006 and SOP 0019 name host, and
stage 4 changes each edge read that uses exec or sql to host (or the RFC shows its cost is below
the limit). State the limit plainly: the busy cell did not confirm it."

- **The collector is `host`.** The reasons:
  - `host` is `below` in the idle cell: p75 26 µs of database CPU for each read, with a valid
    control.
  - `host` reads only the cgroup files on the host. By design it uses no CPU of the database.
  - `host` is first in the order of SOP 0019.
  - `exec` is `above` in the idle cell (median 18,444 µs for each read).
  - In the busy cell, the p25 of `host` is -956 µs (CPU) and -866 µs (work), not above
    1,000 µs. So the busy numbers do not show `host` above the limit.
- **The limit of this decision:** the busy cell did not confirm it. Its control was not valid,
  so each of its states is `inconclusive`, and rule 7 is not met. A follow-up backlog item asks
  for a busy cell with a control in its band (for example longer windows).
- **Stage 4:** SOP 0006 and SOP 0019 name `host`. Each edge read that uses `exec` or `sql`
  changes to `host`, or this RFC shows that its cost is below the limit.

### Check run (stage 4, 2026-12-23)

`instrument-job-interval-2026-12-23a` (receipt `0122c8c5`) is at `feef42e` (tag
`run/instrument-job-interval`, the commit of the change of the edge reads on `main`), from a
clean detached worktree with its own `node_modules`. Command:

```sh
node .agents/qa/swarm.js micro job-interval instrument-job-interval-2026-12-23a \
  --cpuset 4,12 --cgroup-parent bench.slice --max-load 8
```

The coordinator of the session gave `--max-load 8`, not the 12 of `R`: no other item ran on
sds-01.

- **Environment:** no problem, `reserved` at the start and the end, the gate passed with
  shares of 0 % on `4` and `12`, an empty `neighbors_end`, no OOM kill, image
  `eventlog-qa-postgres:in-fc1d26474a3a9171` (`sha256:1be59b7c…`, not built for the run). The
  start and the end record have the collector `host`. `environment.span`: 830 s, mean
  frequency 2.17 GHz, no throttle event, other work on the run cores 0.82 s, neighbor CPU 0.
- **Control:** p25 -0.005 %, median 0.000 %, p75 +0.004 % of one core. The band of RFC 0070 is
  -0.10 % to +0.10 %, so the control is valid.

| Share of one core (median, p25 to p75) | RFC 0070, entry 13 (`dcca694`, `exec`) | Check run (`feef42e`, `host`) |
| -------------------------------------- | -------------------------------------- | ----------------------------- |
| `paused` (absolute)                    | 0.099 %                                | 0.040 %                       |
| `control` (net)                        | -0.002 % (-0.003 to 0.011)             | 0.000 % (-0.005 to 0.004)     |
| `alter_job` (net)                      | 0.037 % (0.032 to 0.039)               | 0.077 % (0.049 to 0.084)      |
| `fixed_skip` (net)                     | 0.384 % (0.363 to 0.385)               | 0.798 % (0.392 to 0.883)      |

- **The median paused share is 0.059 % of one core lower** than in RFC 0070. This is a
  difference between two runs, at other commits, on other days and with other neighbors, not
  a measured cost: in the check run itself, `paused` goes from 0.019 % to 0.090 % (row 3),
  and to 0.044 % without row 3. If it came
  only from the 2 `exec` reads of a window of 20 s, each read used about 5.9 ms. The `exec`
  state of the idle cell read 15 files with `sh` in one `exec` (18,444 µs). Absolute shares do
  not compare across the change ("What does not cross this change").
- **Two levels, not explained:** from row 4 to row 8, the absolute share of each state is about two
  times that of rows 1 and 2: `paused` 0.037 % to 0.044 % against 0.019 %, `control` 0.038 % to
  0.044 % against 0.019 % and 0.030 %, `alter_job` 0.120 % to 0.148 % against 0.055 % and 0.068 %,
  `fixed_skip` 0.84 % to 0.95 % against 0.41 % and 0.42 %. Row 3 has `paused` 0.090 %. So the CPU of
  the whole database increases, not only that of the job states. In rows 1 and 2 the net shares are
  near those of RFC 0070 (`alter_job` 0.049 % and 0.036 %, `fixed_skip` 0.392 % and 0.397 %). Each
  state had the same 2 `host` reads, which use no CPU of the database. The meter reads no span
  counters, so the windows have no frequency, and the run cannot show if the frequency changed. The
  check run does not find the cause. Its purpose is the collector and the control.
- **Net shares (correction, 2026-12-23, after the review):** the net medians are about two
  times those of RFC 0070: `alter_job` 0.077 % against 0.037 %, `fixed_skip` 0.798 % against
  0.384 %. The control is valid, because the level changes between rows, not in a row. So a
  valid control does not protect a net share. The largest net row of `fixed_skip` is 0.90 %
  (row 6), near the removal limit of 1 % of RFC 0058 ("Upper limits"). The run of RFC 0070
  had one such row too (`fixed_skip`, row 8, 0.856 % absolute). So "net shares cross this
  change" ("Edge reads", "What does not cross this change") is true by design only. Item
  `job-interval-two-levels` holds the cause.
- **Time:** 14 minutes 3 s from the start to the end of the receipt (RFC 0070: 852 s). Database
  memory peak 120 MiB.

### Levels of job-interval (2026-12-26, before the next run)

Backlog item `job-interval-two-levels`.

**What the rows show.** Three reports on sds-01 have levels, not only the check run. The table
gives the absolute share of `fixed_skip` of each row, in % of one core.

| Report                                | Row 1 to row 8                                 | Largest over smallest |
| ------------------------------------- | ---------------------------------------------- | --------------------- |
| `instrument-job-interval-2026-12-23a` | 0.41, 0.42, 0.42, 0.84, 0.93, 0.95, 0.93, 0.87 | 2.30                  |
| `micro-full-job-interval-2026-12-22a` | 0.50, 0.50, 0.52, 0.48, 0.48, 0.49, 0.46, 0.86 | 1.85                  |
| `isolation-accept-job-interval`       | 1.09, 1.04, 0.99, 0.52, 0.49, 0.97, 1.01, 1.05 | 2.22                  |

So the change of the edge reads is not the cause: two of the reports are from before it. The
level can also change in a row: in row 8 of the second report, only `fixed_skip` is high.

| Possible cause       | Evidence                                                                                                    | Verdict       |
| -------------------- | ----------------------------------------------------------------------------------------------------------- | ------------- |
| Number of job runs   | 20 runs of `fixed_skip` and 2 of `alter_job` in each window of each report                                  | not the cause |
| Benchmark neighbors  | The check run has a neighbor CPU time of 0 from its start to its end                                        | not the cause |
| Thermal throttle     | No throttle event in the check run                                                                          | not the cause |
| Other work, run CPUs | 0.82 s in 830 s, for the whole check run. A window has no record                                            | not known     |
| Frequency            | The mean of the check run is 2.17 GHz, of a range from 0.8 GHz to more than 4.7 GHz. A window has no record | likely        |

**The mechanism is measured on the same host.** In the idle cell, each window of the state `sql`
does the same work: 20 reads, one each second. Its CPU time has two levels too, and the frequency
separates them:

| Report                              | Low level                                  | High level                                |
| ----------------------------------- | ------------------------------------------ | ----------------------------------------- |
| `instrument-idle-2026-12-23a`       | 4 windows, 11 to 12 ms, 2.66 to 3.34 GHz   | 8 windows, 20 to 26 ms, 1.89 to 2.22 GHz  |
| `instrument-idle-pilot-2026-12-23a` | 6 windows, 6.3 to 7.0 ms, 4.67 to 4.69 GHz | 12 windows, 21 to 26 ms, 1.79 to 2.37 GHz |

These runs used the pair `4,12`. In the pilot, the low level is exactly the 6 rows in which the
synthetic neighbor ran in each window, on the other core `6,14`. So work on another core
increases the frequency of the run core, and the same work then uses about a third of the CPU
time. A CPU share of short, rare work is thus a property of the work and of the state of the
package.

- **What this proves:** on sds-01, with no change of the work, the CPU time of short work can
  change by a factor of 2 to 4 with the frequency. The factor of the two levels is in that range.
- **What it cannot prove:** that the frequency changed between the rows of the check run. The CPU
  time also changes more than the frequency does (3.4 against 2.3 in the pilot), so the frequency
  is not the only part. The other parts can be the exit from an idle state, or colder caches.
- **A run with sds-01 alone does not prevent the levels.** The check run was alone. An idle
  package is the slow state.

**The change of the method:**

1. With `CPUSET`, the step reads the span counters at each edge of each window, as the instrument
   steps do. The `span` read is `below` in the idle cell, in which the database is as idle as
   here. This is an exception to rule 11 for this step.
2. The report has for each window (`raw.job_interval.windows`): the share, the mean frequency,
   the CPU time of the neighbors and of the other work, the throttle count, and `cycles_share`.
   The last one is the cycles of the run CPUs over those of one core at the base frequency. It
   does not depend on the frequency, but it has all work on the run CPUs.
3. The report has the levels of each state (`job_interval.levels`, `qa/job-interval.js`), by
   these rules:
   - **Two levels:** the largest share of the 8 windows is 1.5 or more times the smallest.
   - The windows split at the geometric mean of the smallest and the largest share. Each level
     needs 2 windows or more.
   - **The frequency separates the levels:** each window of the low level has a higher mean
     frequency than each window of the high level. By chance, this occurs in at most 1 of 28
     orders.
   - **The cycles have one level:** the largest `cycles_share` is less than 1.5 times the
     smallest.

The windows, the states, the order and the limits (control -0.10 % to +0.10 % of one core,
removal at 1 %) do not change. The rules above do not make a run valid or not valid. They name
the cause.

**Use of a net share:** a run whose `fixed_skip` has two levels gives a net share for a
frequency, not one value. Give its range with the frequency of each level. Do not compare its
median with that of another run.

**Next run, and what each result proves.** `job-interval` on `4,12` with sds-01 alone. Read the
verdict of `fixed_skip`, which has the largest share:

| Verdict                                                                  | Meaning                                                                                                                 |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `one level`                                                              | A run alone can have one level. It does not give the cause of the earlier levels. `Done when` accepts this.             |
| `two levels, the frequency separates them and the cycles have one level` | The cause is the frequency: the work is the same, and only its speed changed.                                           |
| `two levels, the frequency separates them`                               | The levels go with the frequency, but the cycles change too. The state of the package is the cause, not only the clock. |
| `two levels, the frequency does not separate them`                       | The frequency is not the cause. Compare the other work and the neighbors of the windows.                                |
| `two levels, one with too few windows`                                   | One window is different, as in row 8 of RFC 0070. Read its frequency. One more run is necessary.                        |

**Result (2026-12-26): the cause is the CPU frequency.** Report
`micro-job-interval-2026-12-26a`, commit `d767b7a`, receipt `205430b0`, no environment problem.
The verdict of `fixed_skip` is `two levels, the frequency separates them and the cycles have one
level`.

| `fixed_skip`                                | Row 1 | Row 2 | Row 3 | Row 4 | Row 5 | Row 6 | Row 7 | Row 8 |
| ------------------------------------------- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- |
| Share of one core, %                        | 0.38  | 0.86  | 0.89  | 0.84  | 0.86  | 0.89  | 0.62  | 0.42  |
| Mean frequency, GHz                         | 3.41  | 1.83  | 1.74  | 1.81  | 1.75  | 1.78  | 2.95  | 4.04  |
| Cycles, % of one core at the base frequency | 0.74  | 0.67  | 0.68  | 0.67  | 0.66  | 0.65  | 0.73  | 0.74  |

- The largest share is 2.32 times the smallest. The largest number of cycles is 1.14 times the
  smallest. So the work is the same, and its speed is different.
- The neighbors used no CPU time, each window has 20 job runs, and no window has a throttle event.
- **The control is valid:** 0.001 % of one core (-0.10 % to +0.10 %).
- **The net share of `fixed_skip`** has a median of 0.80 % and quartiles of 0.39 % and 0.82 %.
  Each value is below the removal limit of 1 %, so the decision of RFC 0058 does not change.
- **Not proven:** that the frequency is the cause in the three earlier reports, because their
  windows have no frequency. Their levels have the same values, 0.4 to 0.5 % and 0.8 to 1.1 %.
- **`paused` and `control`** also have a ratio above 1.5, and the frequency does not separate them.
  Their shares are below 0.1 %, so a few milliseconds of other work of the database are enough.

### Smokes after the change of the edge reads (2026-12-26)

Each step that item `job-interval-two-levels` lists ran one time on the workstation, with a CPU
quota and no `CPUSET`. The workstation had other load, so the values are not results. Each run
ended with exit code 0 and no environment problem, and its start and end records have the
collector `host`.

| Step               | Options                       | Time   | What it ran                                                            |
| ------------------ | ----------------------------- | ------ | ---------------------------------------------------------------------- |
| `pace-window`      | `CPU=1`                       | 15 min | `qa_micro_pace` of 9 arguments, with the changed method                |
| `job-interval`     | `CPU=0.5`                     | 14 min | the changed step, with no span counters                                |
| `watcher-idle`     | `CPU=0.5`                     | 28 min | the meter with `containerCpu`                                          |
| `watcher-loop`     | `CPU=0.5 SIZES=1`             | 58 min | the same meter, and the crash delay                                    |
| `dead-letter-sort` | `CPU=1 SIZES=1`               | 51 min | the `counterDelta` path, with a number of quota pauses for each design |
| `due-drain`        | `CPU=1 CELLS=100x1 BUDGET=20` | 4 min  | a repeat with its start and end record                                 |
| `due-read`         | `CPU=1 CELLS=100x1 BUDGET=20` | 6 min  | the same                                                               |

- **`BUDGET=1` is too small for the due steps:** the noise control uses all of it, so the report
  has no cell and no record of a repeat. The two steps ran that way first, with no error.
- **Not covered:** the span counters need `CPUSET`, and the start gate refuses a busy host. So no
  local run read them in `job-interval`. The unit tests cover the calculation, and the start and
  end records of the check run give its frequency (2.17 GHz) and neighbor CPU time (0) again. A
  due step with `CPUSET` did not run.

### Control of the busy cell (2026-12-26, before the next run)

Backlog item `instrument-busy-control`. The data are the raw rows of the saved busy reports. No
new run was necessary for this analysis.

**What moves the control.** In `instrument-busy-2026-12-23a` (30 rows, a window of 8 s), the
control difference has a p25 of -35.0 ms and a p75 of 24.1 ms of CPU for each window. The table
uses the four states with no or almost no cost: `none`, `control`, `host` and `span`.

| Possible cause                     | Evidence                                                                                                                                    | Verdict                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Position of the window in its row  | It explains 80 % of the variance in the rows (F = 40.7, 5 and 82 degrees of freedom). The mean of position 2 is -45 ms, of position 6 35 ms | the main cause               |
| CPU frequency                      | The windows differ by 0.08 % (standard deviation), and it explains 8 % of the variance. In cycles, the control is still -954 to 512 µs      | not the cause                |
| Neighbors, thermal throttle        | At most 1 µs of neighbor CPU time in a window, and no throttle event                                                                        | not the cause                |
| Checkpoint, autovacuum, jobs       | The CPU time less the work time is 11 to 12 ms in each state (standard deviation 2.2 to 2.7). The I/O stall of all windows is 3.4 ms        | not the cause                |
| Garbage of the runner              | The runner sends one call for each window, and is on other CPUs. The work time on the database clock moves with the CPU time (r = 0.997)    | not the cause                |
| Session of the row (memory layout) | The row means have a standard deviation of 27 ms, with no trend from row to row. The paired difference of a row removes it                  | not in the paired difference |

- **The position repeats.** The balanced order has 6 rows, so `none` and `control` have only 6
  pairs of positions. In each of the 5 rows with `none` at position 2 and `control` at
  position 4, the control is from 1,037 to 2,783 µs for each read. In each of the 5 rows with
  positions 1 and 2, it is from -1,407 to -876 µs. So the quartiles of the control show the order,
  not only noise. With the mean of each position removed (from the other rows), the control is
  -356 to 268 µs.
- **The mechanism is not proven.** The position is the age of the session: the n-th call of
  the same session. Its memory increases from 127 to 202 MB in a row. A collection of the V8
  heap or the allocator at a fixed call is possible. The pilot has another n and other effects
  of the position (F = 3.1 with 12 quiet rows).
- **It is not the frequency of "Levels of job-interval".** A busy core stays at 4.82 to 4.84 GHz.

**Which window and K are sufficient.** The control has no reads, so its difference for each read
is its difference in a window divided by K. Thus the saved rows give the control of the same
window for each K. For a longer window, the difference is not known. The table gives two models:
it increases with the square root of the window (independent noise), or with the window
(full repetition of the position effects). From 4 s to 8 s, the standard deviation in the rows
went from 20.7 to 32.4 ms, a factor of 1.57, between the two. The last column is the part of
20,000 resamples of 30 rows with a valid control in one unit: the lowest of CPU and work, with
the rows drawn in each order or from all rows.

| Window | K   | One read each | Control, CPU, p25 to p75                        | Valid resamples |
| ------ | --- | ------------- | ----------------------------------------------- | --------------- |
| 8 s    | 40  | 200 ms        | -876 to 602 µs (the measured run)               | 0 %             |
| 16 s   | 80  | 200 ms        | -620 to 426 (square root), -876 to 602 (linear) | 0 %             |
| 32 s   | 160 | 200 ms        | -438 to 301 (square root), -876 to 602 (linear) | 0 to 49 %       |
| 8 s    | 80  | 100 ms        | -438 to 301 µs                                  | 49 %            |
| 8 s    | 125 | 64 ms         | -280 to 193 µs                                  | 98 %            |
| 8 s    | 160 | 50 ms         | -219 to 150 µs (work: -235 to 150)              | 100 %           |

- **A longer window alone is not sufficient.** At one read each 200 ms, K increases with the
  window. So 16 s with K = 80, the earlier next step, stays out of the band, and 32 s with
  K = 160 is at best at its edge.
- **More reads in the same window are sufficient.** The band of ±500 µs for each read and the
  limit do not change. The old run stays `inconclusive`: this is a new setting for a new run.
- **Selected: 8 s with K = 160.** The interval of 50 ms is above the longest `exec` read of the
  saved run (48 ms; the p95 is 41 ms). The control can move two times as much before it leaves
  the band. The window and n stay the same, so the saved rows apply directly.
- **Not selected:** a session for each window (the session means differ by 27 ms, more than the
  15 ms that stay after the position), and a control with the position removed (it changes rule 1).

**What the saved rows cannot show:** if denser reads change the next windows or the cost of one
read. So a pilot of quiet rows comes first. `SIZES=12` gives 2 whole balanced sets: `quietRows` in
`qa/instrument-steps.js` refuses a number that is not a multiple of 6.

**Rules of the two runs** (fixed now; "Limit and outcomes" applies, and no band changes):

1. Both runs are on `4,12`, with sds-01 alone, at the same commit, with a clean tree. Each needs
   exit code 0, no environment problem, `reserved` at the start and the end, all planned rows,
   and `memory.grows` false. A run that fails one of these for a reason of the host does not count:
   run it again one time.
2. **Pilot, control valid in both units** (`summary.all.cpu.control.valid` and
   `summary.all.work.control.valid`): do the measured run. The pilot is not evidence for a
   collector.
3. **Pilot, control not valid:** if the cell is disturbed (rule 5 of "Limit and outcomes"), run the
   pilot again one time. If not, stop, with no measured run: the denser reads then add spread that
   the saved rows do not have. Set `Stopped` in the item. Do not select another K from this pilot.
4. **Measured run, control valid:** the outcomes of `host` in CPU and in work are the result, and
   the item is done. `below` in both units confirms the decision for `host` (rule 7). If not,
   the developer decides (rule 8).
5. **Measured run, control not valid:** rules 5 and 6. Do not run again to get a valid control.
6. **Check of the rate:** the CPU median of `exec` in the measured run is from 35,285 to
   43,127 µs for each read (39,206 µs at one read each 200 ms, ±10 %, the known spread
   between runs in SOP 0006). If not, the cost of a read changes with the rate, and the RFC gives
   the outcomes only for one read each 50 ms. This check does not make the control valid or not
   valid.

**Commands,** in this order (`make bench-micro STEP=instrument-busy CPUSET=4,12
CGROUP_PARENT=bench.slice`, with `SIZES=12` in the pilot):

```sh
node .agents/qa/swarm.js micro instrument-busy instrument-busy-pilot-<date> --sizes 12 \
  --cpuset 4,12 --cgroup-parent bench.slice --max-load 8 --timeout 30
node .agents/qa/swarm.js micro instrument-busy instrument-busy-<date> \
  --cpuset 4,12 --cgroup-parent bench.slice --max-load 8 --timeout 60
```

**Time:** a row took 53 s at K = 40. The `exec` window becomes about 2 s longer, so a row takes
about 55 s: about 13 minutes for the pilot (13 rows) and 30 minutes for the measured run (31 rows).

**Local smoke, no evidence:** `STEP=instrument-busy CPUSET=3 SIZES=6 BUDGET=2` on the workstation
ended with exit code 0 after 3 of 7 rows (the budget). The start gate refuses that busy host, so the
smoke ran in a temporary copy of the tree with the limit of the gate removed. There the `exec` reads
were slower than the interval (51 to 53 reads of 160).

**Result (2026-12-26): the control is valid, and `host` is confirmed.** Commit `71bf054`, sds-01,
label `reserved`, no environment problem, all planned rows, no growth of the memory. The pilot is
`instrument-busy-pilot-2026-12-26` (receipt `bd33ded5`), with a valid control in both units
(CPU -203 to 159, work -187 to 151 µs), so the measured run followed.

Measured run `instrument-busy-2026-12-26`, receipt `7c871e3c`, 30 rows, µs for each read, median
(p25 to p75):

| State     | CPU                       | Work                      | Outcome         |
| --------- | ------------------------- | ------------------------- | --------------- |
| `control` | 78 (-84 to 271)           | 89 (-83 to 232)           | valid           |
| `host`    | 93 (-132 to 199)          | 122 (-102 to 193)         | `below` in both |
| `sql`     | 334 (70 to 574)           | 90 (-160 to 343)          | `below` in both |
| `exec`    | 37,857 (37,712 to 38,048) | 12,383 (12,255 to 12,554) | `above` in both |
| `span`    | 89 (-52 to 271)           | 106 (-50 to 269)          | `below` in both |

- **Decision:** the collector stays `host` (rules 4 and 7). The idle cell and the busy cell agree.
- **Check of the rate:** passes. `exec` is 37,857 µs, inside 35,285 to 43,127 µs.
- The outcome of the run of 2026-12-23 stays `inconclusive`. The mechanism of the position effect
  is not known.

### Record of the item

- **Done when, checked on 2026-12-23:**
  - The paired difference and its spread for each collector in each cell: "Measured runs".
    SOP 0006 and SOP 0019 name `host`.
  - The registration step has the checks of the other steps, alone and in a full run:
    "Stage 1 record".
  - Each edge read uses `host`: "Change of the edge reads", and the check run.
  - The frequency and the thermal counters in the measured span: `environment.span`, from the
    start to the end of each run (rule 11 keeps them out of the other records).
  - The other work on the run cores as a computed difference: `other_work_usec`.
- **Steps that did not run after the change (2026-12-23, after the review):** only
  `job-interval` ran at `feef42e` or later. `make check` does not run `qa/microbench.js`. These
  changed paths did not run: `pace-window` with the `qa_micro_pace` of 9 arguments, the
  `counterDelta` paths of `dead-letter-sort` and `event-id-reads`, the meters of
  `watcher-idle`, `watcher-loop` and `event-id`, and the records with no span counters of
  `due-drain` and `due-read`. A static read found no defect. Item `job-interval-two-levels`
  asks for a smoke of each with `BUDGET` or a small `SIZES` before its next use.
- **The limit on 2026-12-23:** the busy cell did not confirm `host` (its control was not valid).
  The run of 2026-12-26 confirmed it ("Control of the busy cell").
- **Stage 4:** from `83ef8d4` (19:59:50 CET) to `a062608` (20:48:51 CET), with 2 times
  `make lint` and 1 time `make check` (about 25 minutes) and the check run (14 minutes). The
  end of the work after `a062608` is unknown.
- **AI work:** stage 4 about 250k tokens, an estimate of the session (the meter was not read).
  The total of the item is unknown.

## Memory of a real session (backlog item `plv8-procedure-call-memory`)

### Method (2026-12-26, written before the first run)

**Question:** does a real session of a writer and of a consumer, through the SDK, keep about 32
bytes for each plv8 call, and which option keeps the memory of the session below a limit?

**Step:** `make bench-micro STEP=plv8-memory`, only when `STEP` names it. `SIZES=<n>` gives the
operations of each session in thousands (default 200). It gives sizes and ratios, so it needs no
reserved CPUs.

**Measure:** `RssAnon` of `/proc/<pid>/status` of the server process, read by another session
that runs no plv8 code, at 100 equal intervals while the session has no statement in progress.
The plv8 calls of one operation are counted with `pg_stat_xact_user_functions` in a separate
session, so the count adds nothing to the measured session.

**Sessions**, each with a new connection:

| Session                                                      | Routines                                                                               | Expected plv8 calls |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------- |
| `control_read`: `eventRead`                                  | product                                                                                | 0                   |
| `control_append`: `logInsertWithRetry`                       | stand-ins in plpgsql for `connections_record` and `contract_validate`                  | 0                   |
| `writer`: `logInsertWithRetry`                               | product                                                                                | 2                   |
| `writer_sql_connection`: the same                            | the stand-in for `connections_record` only                                             | 1                   |
| `writer_client_reset`: the same                              | product; the login of the writer runs `SELECT plv8_reset ()` each 10,000 operations    | 2                   |
| `writer_owner_reset`: the same                               | product; a `SECURITY DEFINER` routine of the owner runs it at the same interval        | 2                   |
| `consumer`: `startConsumer`, confirm and finalize each event | product, with work that waits                                                          | 6                   |
| `consumer_owner_reset`: the same                             | product, with the reset of the owner                                                   | 6                   |
| `consumer_no_plv8`: the same                                 | the stand-in, and no validation of the coordination events that only the system writes | 0                   |

An operation of a consumer is one event: one confirmation and one finalization.

**Warm-up and slope:** the first 20 % of the samples are the warm-up. The report gives their
growth apart. The slope is the median of the slopes of all pairs of the later samples, in bytes
for each operation, so one step of the V8 heap does not set it. The growth is linear when the
slopes of the two halves of the later samples differ by at most 20 % of the slope.

**Why 200,000 operations and not 1,000,000:** the expected growth of a writer is 12.8 MB, about
100 times the 128 kB step of `malloc`. If a session is not linear, or a control is not valid,
the run is repeated with `SIZES=1000`.

#### Predictions

- **P1:** a writer and a consumer keep 29 to 33 bytes for each plv8 call (the range of the
  probes, rounded). A value outside it is a finding, not an error of the run.
- **P2:** each control has a slope from -4 to 4 bytes for each operation. Otherwise, the run
  proves nothing about plv8.
- **P3:** `plv8_reset ()` by the login of the writer does **not** stop the growth. The source of
  plv8 3.2.4 keeps one isolate for each user ID, and the reset ends only that of the current
  user. The routines run as `owner_log`. The backlog item says that the login can use it: this
  tests that.
- **P4:** the cause, from the same source: each new execution environment makes a persistent
  handle to the context, and the end of the transaction resets only its handle to the receiver.
  A global handle of V8 has 32 bytes.

#### Limit that a selected option must meet

- **L1, memory:** the growth of a session after its warm-up stays at 64 MiB or less for any
  number of operations (the limit of `memoryGrowth` above). For an option with an interval, the
  interval gives the growth, and the memory after a reset must not increase from reset to reset:
  at most 4 MiB between the largest sample of the first half and that of the second half.
- **L2, cost:** at most 5 % more time for a median append, with the cost of the interval divided
  by its operations. The product is measured two times as `product` and `control`, and the
  comparison is valid only when the median of their ratio is from 0.95 to 1.05.
- **L3, correctness:** the connection ID and the consumer stay the same, each event is finalized
  once, and no event is stored with a validator or a connection of a transaction that rolled
  back.

**Probes of L3**, each in a new session, in a server of its own, because a probe can stop the
server:

1. A reset between transactions, on a consumer that is online: the same ID, and no second
   "connection registered".
2. A reset in the transaction that registers the connection, then a rollback, then an append.
3. A reset in the transaction that registers a contract, then a rollback. Another session
   registers another contract with the same key. Then the first session appends a body that only
   the contract of the rollback accepts.
4. A reset in a transaction that already called a plv8 routine, then a commit.
5. Probes 2, 3 and 4 with a guard: the routine resets only when the transaction has no ID
   (`pg_current_xact_id_if_assigned () IS NULL`).

**Costs:** the time of a reset, of the first append after it, and of a new connection with its
first append (20 times each); and the time of an append with each stand-in, in a balanced order.

### Changes after the smoke runs (2026-12-26, before the first measured run)

The smoke runs had `SIZES=2` and gave no slope. They caused these changes. No prediction and no
limit changed.

- **Consumers:** a consumer session does a quarter of the operations, with a quarter of the reset
  interval (2,500 events). An event has 6 plv8 calls and an append has 2, so 50,000 events have
  300,000 plv8 calls, and 200,000 appends have 400,000.
- **Commits:** the logins of the step have `synchronous_commit = OFF`. The flush of the disk is
  not part of the question.
- **The guard of the method is not sufficient:** probe `commit_after_read` stopped the server
  with the guard, because a transaction can call plv8 and have no ID. The probes now also have
  the reset by the login (`client`), a second guard that permits only the first statement of a
  transaction (`first`), and a transaction in one message of the simple protocol (`one_message`).
- **Session lifetime of a consumer:** 10 cycles in which a consumer stops while work waits and
  starts again as a new consumer. The step records the gap, the errors, and that each event is
  finalized and none is a dead letter.

### Consumer above the prediction, and a longer run (2026-12-26, before the longer run)

The first run (`plv8-memory-2026-12-26.json`, commit `eb3c573`) agrees with P1 for the writer:
32.3 bytes for each plv8 call. The consumer does not agree: 45.9 bytes for each call, 275.5 for
each event, against 192 at 32 bytes. Its control without plv8 has 0.2 bytes or less, so the
difference of about 83 bytes comes with the use of plv8. The cause is not known.

A longer run has the sessions `writer`, `consumer` and `consumer_no_plv8`, with `SIZES=1000`:
1,000,000 appends, and 250,000 events. Each sample now also has the committed V8 heap of the
session (`plv8_info ()`). The two possible results are fixed here:

- **Heap:** the growth outside the V8 heap is 29 to 33 bytes for each call. Then the difference
  is the heap, and it has a limit if the heap does not increase in the second half.
- **Not the heap:** the growth outside it is above 33 bytes. Then the consumer keeps memory that
  the probes did not find. Its cause stays open, and the measured value, not 32 bytes, sets each
  limit below.

### Check of the number of calls (2026-12-26, after the longer run, before the check)

The longer run gives "not the heap": 266 bytes for each event outside the V8 heap. The divisor of
6 calls comes from a count of single calls in another session. The step now also counts the plv8
calls of the measured consumer itself, for each routine. If that count gives 29 to 33 bytes for
each call, the divisor was wrong and P1 holds. If it stays at 6, the cause stays open.

### Results (2026-12-26)

The three runs are on the workstation, which had other work (load 10 to 17 on 4 CPUs), with a quota
of 1 CPU and 1 GiB for the database. No run had an environment problem. The reports are in
`.agents/benchmarks/micro/`.

| Report                              | Commit    | Command after `make bench-micro STEP=plv8-memory CPU=1` | Time   |
| ----------------------------------- | --------- | ------------------------------------------------------- | ------ |
| `plv8-memory-2026-12-26.json`       | `eb3c573` | none                                                    | 46 min |
| `plv8-memory-long-2026-12-26.json`  | `8d8de20` | `SIZES=1000 SESSIONS=writer,consumer,consumer_no_plv8`  | 93 min |
| `plv8-memory-calls-2026-12-26.json` | `963eedb` | `SESSIONS=consumer`                                     | 8 min  |

| Session                   | Operations | plv8 calls | Warm-up growth | Slope for each operation | For each call | Largest `RssAnon` |
| ------------------------- | ---------- | ---------- | -------------- | ------------------------ | ------------- | ----------------- |
| `control_read`            | 200,000    | 0          | 0.1 MB         | 0.0 bytes                |               | 4.0 MB            |
| `control_append`          | 200,000    | 0          | 0.2 MB         | 0.0 bytes                |               | 5.9 MB            |
| `writer`                  | 200,000    | 2          | 4.8 MB         | 64.7 bytes               | 32.3 bytes    | 22.5 MB           |
| `writer`, long            | 1,000,000  | 2          | 15.4 MB        | 64.5 bytes               | 32.3 bytes    | 72.8 MB           |
| `writer_sql_connection`   | 200,000    | 1          | 3.6 MB         | 32.2 bytes               | 32.2 bytes    | 16.3 MB           |
| `writer_client_reset`     | 200,000    | 2          | 4.8 MB         | 64.7 bytes               | 32.4 bytes    | 22.5 MB           |
| `writer_owner_reset`      | 200,000    | 2          | 2.5 MB         | 0.1 bytes                | 0.0 bytes     | 10.7 MB           |
| `consumer`                | 50,000     | 6          | 6.2 MB         | 275.5 bytes              | 45.9 bytes    | 25.0 MB           |
| `consumer`, long          | 250,000    | 6          | 19.6 MB        | 263.6 bytes              | 43.9 bytes    | 78.7 MB           |
| `consumer`, calls counted | 50,000     | 6          | 6.3 MB         | 281.4 bytes              | 46.9 bytes    | 25.8 MB           |
| `consumer_owner_reset`    | 50,000     | 6          | 4.4 MB         | -0.9 bytes               | -0.1 bytes    | 14.9 MB           |
| `consumer_no_plv8`        | 50,000     | 0          | 2.8 MB         | 1.1 bytes                |               | 11.6 MB           |
| `consumer_no_plv8`, long  | 250,000    | 0          | 2.8 MB         | 1.4 bytes                |               | 11.8 MB           |

One MB is 1,000 kB of `/proc`. The warm-up growth of the first 20 % also contains the slope: of
the 15.4 MB of the long writer, about 12.6 MB is the slope, so the true warm-up is about 3 MB.

- **P1 holds for the writer** and does not hold for the consumer. The growth of both is linear.
- **P2 holds:** each control is valid. The two controls with no plv8 call had
  a slope of 0.0 bytes. The consumer with no plv8 call had a small positive slope, 1.1 and 1.4 bytes
  for each event. Its behavior over a long time is not known (issue #31).
- **P3 holds:** `plv8_reset ()` by the login of the writer changes nothing. The slope is the same
  as with no reset.
- **P4:** the size, and the reset, agree with the cause in the source. No changed build of plv8
  proves it.
- **Consumer, open:** the growth outside the V8 heap is 266 bytes for each event, 44 for each
  call, so it is "not the heap". The heap stayed at 3.9 MB, then 2.8 MB. The count of the
  measured session is 5.996 calls for each event, so the divisor is right. The growth needs
  plv8 (the control), and the reset of the owner removes it. The cause of the 12 to 15
  bytes above 32 for each call is not known. The three runs gave 264 to 281 bytes for each event.
- **Count of the item:** a finalization has 2 plv8 calls also. The item did not list it.

### Comparison of the options

| Option                                                          | L1, memory                                                       | L2, cost of an append                 | L3, correctness                                                 |
| --------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------- |
| A. Limit of the session lifetime                                | Yes: 64 MiB is 1,040,000 appends, or 238,000 events at 281 bytes | Yes: about 75 ms for each new session | Writer: yes. Consumer: no work is lost, but **its ID changes**  |
| B1. `plv8_reset ()` by the login                                | No: no effect                                                    | Not applicable                        | Yes, because it does nothing                                    |
| B2. `plv8_reset ()` as the owner, each 10,000 appends           | Yes: the memory stays at 10.7 MB                                 | Yes: about 7 ms for each reset        | **No: it can stop the server**                                  |
| C1. `connections_record` in plpgsql, with a lookup in each call | No: half of the growth of a writer                               | No: 1.26 times                        | Not probed                                                      |
| C2. The same, with the ID in the session state of a sequence    | No: half of the growth of a writer                               | Yes: 0.95 times                       | Not probed                                                      |
| C3. C2, and a check in plpgsql for the events of a consumer     | Yes for a consumer (1.4 bytes for each event), no for a writer   | Not measured for a consumer           | Each event finalized once. Changes who validates a system event |

- **The control of the cost** is valid: 0.99 times (p25 to p75: 0.91 to 1.13). The spread is
  large, so a difference below about 10 % is not proven. C2 is "not slower", not "faster". The
  lowest cost with no validation at all is 0.81 times.
- **A, session lifetime:** a new connection takes 11 ms and its first append 63 ms (medians),
  against 1 ms for a normal append. Divided by 1,000,000 appends, this is nothing. For a
  consumer, 10 cycles of a stop and a new start with waiting work had a gap of 135 ms (median).
  All 2,000 events were finalized, with no error and no dead letter. The consumer has a new ID
  after each cycle (ADR B05).
- **B2, reset as the owner:** a reset in a transaction that called a plv8 routine before stops
  the server process with signal 11 at the end of the transaction, and PostgreSQL then ends all
  connections. The source agrees: the reset disposes the isolate, but the transaction callback
  still resets handles in it. The guard on the transaction ID fails when the transaction only
  read. The guard on the first statement fails when the statements are in one message. So a login
  with `EXECUTE` on the routine could stop the database, as in RFC 0059. The wrong validator and
  the wrong connection of L3 were not seen, because the server stopped first.
- **C, no plv8:** a JSON Schema contract needs JavaScript, so an append of a client always has
  one plv8 call. C can remove all growth only from a session that writes only coordination
  events: a consumer. `currval` gives only a value that the session set, and no client has a
  right on the sequence.

### Recommendation

**Option A, a limit on the operations of a session.** It is the only option that meets L1 for the
writer and for the consumer and that cannot stop the server. It does not meet L3 as written for a
consumer: the consumer gets a new ID at each limit. ADR B05 defines a new connection as a new
consumer, and the cycles lost no work, but the developer must accept this. Count operations,
not time: at 100 appends each second a writer reaches 64 MiB in 2.9 hours, and at 1 each second
in 12 days.

- **Writer:** set `maxUses` of the node-postgres pool to 500,000 or less, half of the limit. No
  product change: a line in SOP 0009. A batch is one use but has 2 plv8 calls for each item, so
  divide `maxUses` by the items of a batch (calculated from the routine, not measured).
- **Consumer:** a new option of `startConsumer` that does a normal stop and a new start after a
  number of events, with 125,000 as the default. This is a small change of the SDK. Risk: a stop
  waits for the handlers, so long work makes the gap longer, and the application sees a new
  consumer ID.
- **Not limited:** a client with no pool limit and no SDK. The 32 bytes stay for it, and only the
  record warns.

**Do not use B.** Use C3 for the consumer only if a new consumer ID at an interval is not
acceptable: it replaces a contract check of system events with a plpgsql check, which the
developer must decide. The upstream report (the handle that is not reset, and the stop after
`plv8_reset ()`) can remove the cause, but not before RDS has a version with the fix (ADR A02).

**Not verified:** the cause of the higher value of the consumer; the cost of a confirmation with
C3; L3 of C1 and C2 after a rollback; a session on RDS; a session with batches; and a session of
`publisher_log`.

### Decision (2026-12-26, Claude Code)

**Option A, and a consumer renews only if its application asks for it.** The developer did not
review this, and can change it.

- **Writer:** SOP 0009 has the step for `maxUses`.
- **Consumer:** `startConsumer` has the option `renewAfterEvents`. It has no default, so no
  existing consumer gets a new ID that it does not expect. This differs from the recommendation
  above, which has a default of 125,000. SOP 0010 and `src/sdk/README.md` give that value.
- **L3 for a consumer:** the rule says that the consumer stays the same. A renewal does not meet
  it, because a new connection is a new consumer (ADR B05). The application accepts this when it
  sets the option.
- **Limit of the solution:** a consumer with no renewal, and a client with no limit in its pool,
  still increase. The growth is 64 MiB after about 238,000 events, or 1,040,000 appends.
- **Tests:** five scenarios in `tests/sdk/consumer-helper.feature`, "A renewal after a number of
  events". Three mutations failed them: a wait before each renewal, a count that is one too high,
  and a renewal that does not unregister the consumer or wait for the handlers.
- **Not done:** the report to plv8. It publishes text outside this project, so the developer
  decides it. The stop of the server after `plv8_reset ()` was tested only with 3.2.4.

### Review of the decision (issue #31, 2026-12-28)

The issue asks to open the memory requirement again. Its claims were compared with this record, and
with the sources of plv8 3.2.5 and pg-pool. They are correct:

- **The requirement is not met.** A consumer with no renewal and a client with no limit still grow.
  The item needed a limit for each session, or the acceptance of the developer. Claude Code closed it
  with neither, which was an error.
- **`maxUses` counts the releases of a client, not the appends.** A client that does three appends for
  each checkout grows three times as much before it closes. SOP 0009 is wrong here.
- **P2 is too strong.** Better: all controls passed the tolerance of the comparison. The consumer with
  no plv8 had a small positive slope, and its behavior over a long time is not known.
- **The cause of 32 bytes** is probably a handle for each call that plv8 3.2.5 never resets. The source
  shows it, and no changed build proves it. The next major version resets it, but it is an alpha, and
  RDS does not have it.

**Recommendation:** open the item again, and correct SOP 0009 and P2 before 0.1.0. They are wrong
advice in a released document. Do not wait for a fix of plv8 in 0.1.0: the growth is 64 MiB after
about 238,000 events, and a new connection removes it. Do the long test (does the growth stop?) as
level 3 on the server.

**Decision of the developer (2026-12-28):** 0.1.0 cannot have the growth, also not with the limit in
its documents. Find the cause of each part, also of the growth with no plv8, and a real solution. A
renewal of the connection stays only as a protection.

For the pacer, this is the reason to keep the end of a run after 55 s.

### Plan of the research (2026-12-28, written before the runs)

The rounds follow SOP 0022: each takes the most valuable 20 % of what is left. A finding can add a
test, in the round where it belongs.

| Part                    | Growth now                  | State                                         |
| ----------------------- | --------------------------- | --------------------------------------------- |
| Each new plv8 call      | 32 bytes                    | Very probable: a context handle with no reset |
| The rest of a consumer  | about 70 bytes each event   | Not known                                     |
| A consumer with no plv8 | 1.1 to 1.4 bytes each event | Not known, and it can level off               |

**Round 1, short runs that decide what to build:**

1. plv8 3.2.5 against the same source with the missing reset, in PostgreSQL: an empty procedure, the
   writer and the consumer. It shows what plv8 causes, and what stays after a correction.
2. The steps of a consumer apart, with plv8 and with none: a confirmation with no waiting work, the
   same with an assignment, the same with no notification, and a finalization.
3. For each growth: is it in a memory context of PostgreSQL, in the V8 heap, or in neither? This
   tells which code to read.
4. The parts of the growth that stay with the corrected plv8 or with no plv8 get a solution here.

**plv8 (decision of the developer, 2026-12-28):** when run 1 proves that the missing reset is the
cause, the work on plv8 stops here. The developer gets the evidence, and we discuss a pull request
to the plv8 repository before a publication. The correction is four lines, and 4.0.0-ALPHA has
them already. RDS does not permit our own build (ADR A02), so what 0.1.0 does until a release of
plv8 has the correction is open.

**Level 1:** `make check`, with a count of the plv8 calls (`tests/pgtap/plv8-calls.sql`): 2 for an
append, 4 for a confirmation that gives the next work, and 2 for a finalization. The first plan was
a test of the memory. Its samples move by about 100 kB, so a short test is not reliable, and a
reliable test is too slow for each change. The count is the same in each run, and takes 1.1 to 1.5 s.
It finds a new plv8 call, but not a growth with another cause. That is a question of level 2.

**Level 2:** one run of 1,000,000 events with the selected solution, and one run each for a client
that holds its connection, for batches, for several groups and for a slow handler.

- **The sessions of the step:** each session of `plv8-memory` holds one connection from start to
  end, so `writer` and `consumer` are the client that holds its connection. `writer_batch` appends
  batches of 100. `consumer_groups` is one consumer of 5 groups. `consumer_ongoing` is the slow
  handler: it confirms at once, and has up to 100 events that are confirmed and not finalized.
- **The test of the test:** the new sessions also run with the original plv8, for 200,000
  operations. They must show its growth, or they cannot show that a correction removes it.

**Level 3:** the plateau. One session with no renewal, with checkpoints at 250,000, 500,000,
1,000,000 and 2,000,000 events, then double. It stops when three windows of equal size show no
growth, or when the growth is still linear after the last checkpoint of the time budget. Then the
same in a new session.

- **Machine:** a cluster of Raspberry Pi computers, which the developer offered. ARM can have other
  sizes, so level 3 answers if and where the growth stops. The exact bytes come from x86-64.
- **Start:** the run with no plv8 needs no solution, so it can start before round 1 ends.
- **What the result changes:** at 1.4 bytes, 64 MiB is about 48,000,000 events. A linear growth of
  this size is a finding to explain. It is not a reason to select a different solution for plv8.

### Result: the cause of the plv8 growth (2026-12-28)

**Method:** plv8 3.2.5 and the same source with four more lines, built in the same stage. The two
test images have 1,749 files of PostgreSQL, and only the plv8 library differs. `plv8_xact_cb`
resets the receiver of each execution environment at the end of a transaction, but not its context
handle. The four lines reset it. The source of 4.0.0-ALPHA does the same.

| Session, `STEP=plv8-memory CPU=1` | plv8 3.2.5  | plv8 3.2.5, corrected |
| --------------------------------- | ----------- | --------------------- |
| `control_append`, 200,000 appends | 0.0 bytes   | 0.0 bytes             |
| `writer`, 200,000 appends         | 64.4 bytes  | 0.0 bytes             |
| `consumer`, 50,000 events         | 273.8 bytes | -6.0 bytes            |
| `consumer_no_plv8`, 50,000 events | 3.4 bytes   | 2.2 bytes             |

- **The missing reset is the cause of all measured growth of plv8**, also of the part of the
  consumer above 32 bytes for each call. Why that part is larger than 32 bytes is not known. The
  number of plv8 calls for each event was the same in both runs (5.996), and each event was
  finalized once.
- **With no project code:** 1,200,000 calls of an empty plv8 procedure by `pgbench` took `RssAnon`
  from 10.4 MB (after 5 s) to 43.6 MB. With the correction, it went from 7.4 MB to 5.5 MB. An
  empty plpgsql procedure stayed at 3.5 MB.
- **Compatibility:** the 28 regression tests of plv8 pass with and without the correction.
- **The memory contexts of PostgreSQL were flat** in 80,000 events with each version, so the
  growth was outside them.

**The growth with no plv8 is a different question.** The next section has its answer. It was
positive in each of the four runs of this step (1.1 to 3.4 bytes), but the sum is only about 100 kB
in a short run, and the memory also goes down between two samples. A second test, with no samples in
the measured session, gave -0.6, -0.4, -0.1 and 1.0 bytes in four windows of 40,000 events. The next
runs add the notifications, then remove the samples of this step one by one. Level 3 has the long
run.

### Result: a consumer with no plv8 call does not grow (2026-12-28)

**Method:** the consumer of `consumer_no_plv8` with its confirmations and finalizations, one event
at a time, and with its notifications. Another session read `RssAnon` each 2,000 events, so the
measured session had no samples of its own. Two sessions, each on its own server with 1 CPU and
1 GiB, on x86-64. Each value is the median of 25 samples.

| Events    | Session 1 | Session 2 |
| --------- | --------- | --------- |
| 50,000    | 11,528 kB | 11,524 kB |
| 250,000   | 11,536 kB | 11,528 kB |
| 500,000   | 11,532 kB | 11,540 kB |
| 750,000   | 11,556 kB | 11,536 kB |
| 1,000,000 | 11,556 kB | 11,540 kB |

- **The plateau is about 11.5 MB, and a session is there before 50,000 events.** From 50,000 to
  1,000,000 events the slope is 0.02 to 0.03 bytes for each event, which is about 25 kB for each
  million events. The samples of one window differ by more than that.
- **The correct work:** each session got 1,000,000 notifications and finalized 1,000,000 events.
- **The 1.1 to 3.4 bytes of the short runs are not a growth that continues.** The runs with one
  part of the step at a time (notifications, samples, `track_functions`) showed no part that gives
  a steady growth. What moves the memory by about 100 kB in a short run is not known.
- **Not tested here:** batches, several groups, a slow handler and a client that holds its
  connection. The next section has them. The run stopped at 1,000,000 events, not at 2,000,000,
  because the stop rule of level 3 was met.

### Result: no session grows with the corrected plv8 (level 2, 2026-12-29)

**Method:** `STEP=plv8-memory CPU=1` on 2026-12-28, with the two images of "Result: the cause of
the plv8 growth". Each session holds one connection and has no renewal. The host was shared and
busy, so the times of these runs are not a result. The growth is in bytes for each appended event
(writers) or finalized event (consumers).

| Session            | plv8 3.2.5, 200,000 operations | Corrected, 1,000,000 events | After the warm-up | Between the halves |
| ------------------ | ------------------------------ | --------------------------- | ----------------- | ------------------ |
| `writer`           | 64.4                           | 0.0                         | 44 kB             | 4 kB               |
| `writer_batch`     | 79.8                           | 0.0                         | 0 kB              | 0 kB               |
| `consumer`         | 273.8                          | 0.2                         | 32 kB             | 0 kB               |
| `consumer_groups`  | 276.3                          | 0.2                         | -264 kB           | 0 kB               |
| `consumer_ongoing` | 266.2                          | 0.3                         | 1,572 kB          | -280 kB            |

The values of `writer` and `consumer` with plv8 3.2.5 are from the first result above. 200,000
operations are 50,000 events of a consumer.

- **Level 2 passed.** Each session meets the memory limit L1 with no renewal: at most 64 MiB after
  the warm-up, and at most 4 MiB between the two halves.
- **The test finds the growth.** With plv8 3.2.5, the three new sessions had a linear growth.
- **A batch does not prevent the growth.** Each event of a batch has its two plv8 calls.
- **The work was correct.** Each consumer had 6 plv8 calls for each event in both versions.

**What this does not solve:** the result is for the corrected plv8. With plv8 3.2.5, which is the
version in production, the growth stays.

### Decision: our corrected plv8 (the developer, 2026-12-29)

- **The image has plv8 3.2.4 with the four lines** (`patches/plv8-context-handle.patch`, ADR A02).
  Its transaction callback is the same as in 3.2.5. 3.2.4 stays, so an existing database needs no
  update of its extension.
- **Measured with this image** (`STEP=plv8-memory CPU=1`): a writer kept 0.0 bytes for each of
  200,000 appends. A consumer had no growth in 50,000 events, and its slope was -27.7 bytes.
- **Level 2 with this image passed** (2026-12-30, commit `a6c9a10`, `STEP=plv8-memory SIZES=1000 CPU=1`,
  report `micro/plv8-memory-level2-image-2026-12-29.json`). 1,000,000 operations are 1,000,000 appends
  of a writer and 250,000 events of a consumer. No session had a linear growth:

  | Session            | Bytes for each append or event | After the warm-up | Between the halves |
  | ------------------ | ------------------------------ | ----------------- | ------------------ |
  | `writer`           | 0.0                            | 0 kB              | 0 kB               |
  | `writer_batch`     | 0.0                            | 0 kB              | 0 kB               |
  | `consumer`         | -0.2                           | -180 kB           | 0 kB               |
  | `consumer_groups`  | 0.0                            | -44 kB            | -52 kB             |
  | `consumer_ongoing` | 0.4                            | 484 kB            | 236 kB             |

- **The memory of standard plv8 is not a reason for a design.** We assume that plv8 gets the
  correction. So no renewal of a connection and no end of a run exists only for this. The option
  `renewAfterEvents` of the SDK is removed.
- **RDS:** its support waits for a plv8 with the correction.
- **This replaces** the decision to keep the renewal as a protection, and the reason to end each run
  of the pacer.

### PostgreSQL keeps 16 bytes for each commit in a procedure (Claude Code, 2026-12-29)

A run of the pacer has no end now, so its session was measured. It grew by 31.5 bytes for each run
of a schedule (from 13.6 to 20.0 MB, over 202,000 runs). plv8 is not the cause.

**Cause, proved.** `pgstat_get_transactional_drops` of PostgreSQL allocates a list of the
statistics to drop, also when the list is empty. `RecordTransactionCommit` frees it only when it
has items. An empty allocation still takes 16 bytes. In a normal transaction the memory ends with
the transaction. A `COMMIT` in a procedure allocates it in the memory of the procedure, which
stays until the procedure ends. Each run of a schedule has two such commits, the publication and
the step.

- A loop of `INSERT` and `COMMIT` in a `DO` block, with no extension, keeps 16 bytes for each
  commit in PostgreSQL 16.14, 17.11 and 18.6. A debugger showed the allocation in 18.7. The source
  of the main branch still has it.
- A search found no report of it.

**Correction, proved.** Two times the same word in `src/backend/access/transam/xact.c`:

```diff
- if (ndroppedstats)
+ if (droppedstats)
   pfree(droppedstats);
```

| Pacer, one session  | 12,000 runs | 73,000 runs | Growth for each commit in the loop |
| ------------------- | ----------- | ----------- | ---------------------------------- |
| PostgreSQL 18.6     | 13,584 kB   | 15,476 kB   | 16 bytes                           |
| The same, corrected | 13,192 kB   | 13,196 kB   | 0 bytes                            |

**Effect.** Only a procedure that commits in a long loop is affected: here, the pacer. A writer
and a consumer commit from the client. With 10 paced events each second, it is about 28 MB in a
day. A new run of the pacer frees it.

**Not decided.** The image has the PostgreSQL package of Debian. The correction needs a server
that we build. A build of the PostgreSQL source with the options of the package started only after
two paths were set again (the libraries and the socket), because the package has patches of its
own. So a build for the image must use the source package of Debian. The pacer gets no workaround
(decision of the developer, 2026-12-29).

## Not measured

Written before the runs:

- A read that ends before a span. The busy cell has its reads in the window, which is taken
  as an upper limit.
- Each part of the neighbor load apart.
- The event loop monitor and `pg_stat_statements` (only in `qa/capacity.js`). Correction
  (2026-12-23, after the review): `qa/latency.js` also has an event loop monitor.
- Other pairs than `7,15`.

After the runs:

- The runs used `4,12`, not `7,15` ("Revision of the pair"). No other pair was measured.
- The event loop monitor and `pg_stat_statements` of `qa/capacity.js`, and the event loop
  monitor of `qa/latency.js` (item `capacity-monitor-cost`).
- The cause of the two levels of the check run: the absolute share of each state, `paused`
  and `control` too, and thus the net shares of `alter_job` and `fixed_skip` (item
  `job-interval-two-levels`).
