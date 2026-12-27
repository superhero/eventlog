# SOP 0006: Running a benchmark

Serves: ADR A03, A06, A09

## Intent

Performance claims rest on measurements that can be repeated and trusted. A result that
fails the validity checks is not evidence. A run on reserved CPUs also follows SOP 0019: the
host procedure, the evidence and the environment rules.

## Scenarios

Each benchmark measures an isolated scenario in the current code (issue #8).

- **Measure the behavior under test** in the current repository and environment.
- **Build a controlled reference.** To compare alternatives, make the reference in the
  benchmark code, for example a copy of the current routine with one change. Change only the
  behavior under test. Keep the other code, the schema, the workload and the environment the
  same. An older version is not a valid reference only because it is older.
- **Do not read code from an earlier Git commit** (`git show <commit>:...`), and do not build
  an old implementation again only to repeat an old comparison. When no isolated question
  stays, retire the comparison.
- **Old results stay as records** in their RFCs. They are not current measurements. A
  regression screen against an earlier report (`make bench-compare`) is not an isolated
  experiment.

Each report, or the RFC that records it, gives the data to run the scenario again:

- the exact command, with each option;
- the commit of the source;
- the versions of PostgreSQL, plv8 and the dependencies (the image);
- the configuration: the settings and the limits of the database;
- the workload, the seed data and the random seeds;
- the host, the CPU list, the quota, the memory and the other conditions (the `environment`
  block, RFC 0061);
- the order of the designs, the warm-up rounds and the reset between rounds;
- the raw results, their spread, and the validity checks with their limits.

## Steps

1. **Prepare.** `make images` if the images are missing or the Dockerfile changed.
   Benchmarks run in disposable databases; never reset the development database for them.
   Each seed is built once for each structure (`sql/`, `lineage/`, `migrations/`, `src/plv8/`,
   the Dockerfile, `build.js`, `package-lock.json`, listed in `qa/capacity.js`) and each
   `BENCH_CACHE`, and kept as a template database in a Docker volume. Each measurement runs
   on a new copy of the template. When the comparison is done, `make bench-clean` deletes
   the volumes of the other structures. `ALL=1` also deletes the current one.
2. **Smoke it.** `make bench` proves the workloads run without errors.
3. **Measure.** `make bench PROFILE=capacity OUTPUT=.agents/benchmarks/capacity/<name>.json`.
   For a change to the queue, also run `PROFILE=history`. It seeds the same synthetic queue
   history for every design, from 1,000 to 10,000,000 rows. Make the data larger when a
   design must hold for longer use. Keep a smaller size when its result is also important.
   To compare designs quickly, add `ONLY=<workload>,<workload>`. Run the same selection for
   each design, and the full profile before the result is final.
4. **Compare fairly.** `make bench-latency [OUTPUT=<file>] [BASELINE=<file>] [CLASS=reference]`
   (`@qa:latency`) runs the paired-window comparison of `tests/event-latency.feature` and
   the engine comparison of `tests/schema-validation-latency.feature`. It takes about 12
   minutes. Its report goes to `.agents/benchmarks/latency/` by default. `BASELINE` is an
   earlier report, read only, for the historical Ajv results. `make bench` (`@qa:capacity`)
   flags a window when the load generator uses 90 % of its CPU quota or more, when a
   percentile has too few samples (p95 under 200, p99 under 1000), and, with a CPU quota,
   when the database uses 95 % of it. Step 6 gives the metrics that each flag makes not
   valid. Its writers use the timeouts below. `CPUSET`,
   `CGROUP_PARENT`, `CPU` and `MEMORY` set the database container of `make bench` and
   `make bench-latency`, as in `make bench-micro`. Each run with `CPUSET` must use the `host`
   collector for each record and each read at the edge of a measured span (SOP 0019,
   RFC 0072). `make bench-micro` (`@qa:microbench`) has
   the control rule in step 6. The latency comparison uses, for
   each workload and concurrency level:
   - an uncached baseline measured the same way as the implementation under test;
   - four pairs, alternating which side goes first, one three-second window per side;
   - warm-up and validator priming completed before timing;
   - equivalent table contents and statistics before each window, and the benchmark
     database reset between scenarios;
   - writers with `statement_timeout` one second and `lock_timeout` 750 ms; one extra second
     for pending calls after a window; five seconds per preparation step, ninety seconds
     per comparison, twelve minutes for the whole latency feature. Exceeding a deadline
     fails the run.
5. **Check validity before reading results.** A latency comparison counts only within
   these limits (provisional, defined in `tests/event-latency.feature`). `make
   bench-latency` checks them, and reports a comparison outside a limit as inconclusive,
   with its reasons:

   | Criterion                                                    | Limit                  |
   | ------------------------------------------------------------ | ---------------------- |
   | Paired ratio spread (max − min) divided by the median ratio  | 20 %                   |
   | Completed in-window calls per latency percentile             | at least 1000          |
   | p95 client delay before submitting the next call             | 1 ms                   |
   | CPU of the busiest load-generator worker                     | below 90 % of one core |
   | Actual lock hold versus its target, and between paired holds | 10 ms                  |

   A comparison is also inconclusive when a slow disk explains a long event in one of
   its windows (RFC 0061, T4). Then read the class of the report (`trust`, SOP 0019, "The class of
   a latency result"):

   - `reference`: the latency and the throughput of each conclusive comparison are valid.
   - `upper bound`: the latency is an upper bound, and the throughput is a lower bound. Only the
     paired ratios of a conclusive comparison are usable, because the two sides ran in turn on
     the same host.
   - `none`: the run did not complete. It proves nothing.

   A comparison of two latency runs (`BASELINE`) is a proof only when the two have the class
   `reference`. Otherwise the run prints "not a proof". `CLASS=reference` asks for a reference: the
   run refuses its start when the host is not alone, and fails when its evidence gives another
   class.

   Too few samples only marks that percentile insufficient. Exceeding a client limit makes
   the comparison inconclusive, because the client may have limited throughput. Change a
   limit in the feature, and here, before a run; never after one to accept it.
6. **Read where the time went.** Each measurement lists the statements that took its
   server time (ADR A06). Nested statements' times are included in their callers'.
   `database_cpu_usec_per_event` is the database CPU time for each committed event.
   Pick the runs from the kind of change (ADR A09):

   | Change                                         | Runs                                                                |
   | ---------------------------------------------- | ------------------------------------------------------------------- |
   | Write-path cost: an index, a trigger, a check  | `make bench-micro`                                                  |
   | Validation design: the cache, the engine       | `make bench-micro`, then `make bench-latency`                       |
   | Read plans: which index, buffers, rows removed | `make bench PLANS_ONLY=1`                                           |
   | An index                                       | both of the above                                                   |
   | Concurrency: locks, assignment, timeouts       | `make bench PROFILE=capacity`, A and B                              |
   | Pacing: the window and the delivery under load | `make bench PROFILE=capacity JOBS=1 ONLY=publish-paced`             |
   | Before a merge                                 | `make bench` (smoke), then `PROFILE=quick` and `make bench-compare` |
   | Nightly or weekly, and a release               | `make bench PROFILE=capacity`: every cell three times               |

   - `make bench PROFILE=quick OUTPUT=<file>` runs the capacity workloads below 10,000,000
     rows once each, with 1 and 4 writers: about 10 minutes, 15 when the structure changed
     and the seeds are built again. It finds errors and large regressions, not small ones.
   - `make bench-compare REFERENCE=<last full run of main> REPORT=<file>` judges the quick
     run against the full run, cell by cell: the rate, the database CPU per event, errors,
     the index and buffers of each list read, and each recovery. A cell is flagged above
     the margin, 25 % by default. It also shows the p95 and the p99, with no verdict. It
     exits 1 when a cell is flagged, a judged metric is not valid, or a run is not complete.
   - A flag of a measurement makes metrics of its cell not valid (`flagRules` in
     `qa/capacity-core.js`). One sample with the flag is sufficient, in the reference or in
     a report. A measurement with no flags is valid.

     | Flag                                                      | Not valid                     | Cause                                                             |
     | --------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------- |
     | `generator_limited`, `generator_allocation_limited`       | rate, CPU per event, p95, p99 | The load generator set the limit of the window, not the database. |
     | `explain_pass`                                            | rate, CPU per event, p95, p99 | The plans of an explain pass cost time.                           |
     | `pacer_not_running`                                       | rate, CPU per event, p95, p99 | No pacer job assigned the paced work.                             |
     | `database_resource_counters_unavailable`                  | CPU per event, p95, p99       | The CPU time has no value, and the use of the quota is not known. |
     | `cpu_quota_saturated`                                     | p95, p99                      | The latency shows the throttling of the container.                |
     | `insufficient_p95_samples`                                | p95                           | The window has fewer than 200 samples.                            |
     | `insufficient_p99_samples`                                | p99                           | The window has fewer than 1000 samples.                           |
     | `pace_window_exceeded`, `pace_delivered_below_90_percent` | none                          | A result of the paced workload, not a limit of the measurement.   |
     | A flag with no rule                                       | rate, CPU per event, p95, p99 | No decision exists for the flag.                                  |

     Errors, the plans and the buffers of a list read, and a recovery stay valid.
   - A metric that is not valid gets no verdict. It is not a regression, and its cell is not
     clean. `bench-compare` prints the cell with `NOT VALID:`, the reasons and the metrics.
     It judges the rate and the CPU per event, so it exits 1 when one of them is not valid.
     It only shows the p95 and the p99, so they do not change the status.
   - A rerun in the same comparison does not make a metric valid, so that comparison keeps
     its status 1. Remove the cause and run the workloads again, with the `ONLY=` list that
     `bench-compare` prints. Then compare the new report alone: that comparison gives the
     verdict of the cell. A flag in the reference needs a new reference. Never remove a flag
     or change a rule after a run to accept its result.
   - The reports must have the same conditions (`conditionFields` in `qa/capacity-core.js`,
     issue #14): the quota, the memory, the swap, the PIDs, the logical CPUs and the cores,
     the CPU model, the PostgreSQL and plv8 versions, the settings, the window, `JOBS`,
     `PROBE`, `AUTOANALYZE_OFFSET_MS`, `EXPLAIN`, `RANDOM_PAGE_COST`, the seed version, the
     collector, the isolation label and the CPU quota of the load generator. The profile, the
     repetitions, the writers and `ONLY` can differ. A condition that differs or is not known
     makes the comparison inconclusive, with no verdict, and it exits 1. A report of format 1
     records no conditions, so it is not a reference. The reference is the newest full run of
     main in format 2 (since 2026-12-23, `main-2026-12-23.json`, RFC 0061, class A).
   - `MODE=profile VARY=<field>[,<field>]` compares two profiles, for example
     `VARY=memory_bytes`. Only the named conditions can differ. It prints each cell with
     its error count, and gives no regression verdict. It flags only errors and a failed
     recovery, and exits 1 when a cell has one. It also prints `NOT VALID:` for a cell,
     which does not change its status.

   - A flag is not yet a regression. About one sample in twenty is more than 20 % off its
     cell's median, so two or three flags are expected in each quick run. Rerun only the
     flagged workloads once, with the `make bench ... ONLY=<flagged>` line that
     `bench-compare` prints, then compare again with `REPORT=<file>,<rerun file>`. A cell
     is a regression only when both samples are past the margin; errors and a failed
     recovery count from either sample.
   - A cell still flagged gets an A/B with `PROFILE=capacity ONLY=<workloads>`, which
     gives the spread of three repetitions. Read it as the other runs in this step. Never
     raise the margin to pass a run.
   - Keep each full run of main as `.agents/benchmarks/capacity/main-<date>.json`; the
     newest is the reference until the next full run. The RFC of a full run gives its class
     (RFC 0061, R5): class A, alone, or class B, with neighbors. `make bench-compare` cannot
     read the class. Against class B, the rate is a lower bound, the CPU for each event, the
     p95 and the p99 are upper bounds, and a clean comparison is no proof.

   - `make bench-micro` runs the designs in one session, alternating in short rounds after
     warm-up rounds. Add the step to `qa/microbench.js` if it is not there, with a name in
     its step list. `STEP=<name>[,<name>]` runs only those steps; all steps take about 8.2
     hours on reserved CPUs (`CPUSET=4,12`, no quota), each step alone (RFC 0070, measured
     2026-12-22, the time of the adapter run). Runtime of each step alone, in minutes:
     `validation` 0.6, `closed-check` 1.4, `group-indexes` 11.5, `live-waiting` 3.1,
     `pace-window` 6, `batch` 21, `recovery-notify` 0.8, `recovery` 21, `idempotent` 3.7,
     `registration` 2.6, `roots` 31, `aggregates` 6.7, `watcher` 3.6, `idempotent-lookup` 29,
     `watcher-idle` 20, `schedule-skip` 4.6, `watcher-lock` 2.6, `watcher-xact` 0.8,
     `watcher-loop` 101, `watcher-setting` 2.4, `setting-read` 5.4, `setting-cache` 4.1,
     `job-interval` 14, `setting-retry` 1.6, `attempt-checkpoint` 9.2, `dead-letter-sort` 57
     with `SIZES=1` and 129 with `SIZES=10`. `backpressure-limits` has no such time yet
     (RFC 0069). The times of `aggregates` and `attempt-checkpoint` are from before their changes of
     2026-12-26 (RFC 0071): about 12 minutes is expected for `aggregates`.
     `SIZES=<n>[,<n>]` sets the numbers of consumers of `watcher-loop` (default `100,1000`).
     Each is an integer from 1 to 1000, and they run in ascending order.
     `SIZES=0` runs only its crash delay. For `dead-letter-sort`, `SIZES` sets the log sizes
     in millions of events (default `1,10`), each an integer from 1 to 10. `CPU=<n>` sets
     the CPU quota of the database (default 0.5). A quota pauses the database in each
     period of 100 ms, so a round must last many periods (RFC 0053, RFC 0061).
     `CPUSET=<list>` gives the database those CPUs and no quota, and
     `CGROUP_PARENT=<slice>` puts its container in that systemd slice. The run fails when
     the CPU list in effect is different (RFC 0061). `MEMORY=<GiB>` sets the memory limit
     (default 1). The report gives the memory facts of the run as changes, and a new OOM kill
     fails it; limit events alone do not (issue #16). Use `MEMORY=4` with a step that builds
     more data than 1 GiB (`aggregates`, `roots`) for a decision from its build time, or from the
     ratio of a design with a large projection. The build is 26 to 29 % faster than with 1 GiB
     (RFC 0071, set L). With a quota other than 0.5,
     `pace-window` runs its designs in a balanced order (RFC 0035, B1). Run a step
     for a decision with no other run on a CPU of the run (SOP 0019, "Runs at the same
     time"). It is enough only when its seed holds what
     the step reads. For example, a step that searches the queue history needs that history
     in the seed (RFC 0029). It cannot show contention between writers (RFC 0031).
   - `due-drain` and `due-drain-pacer` run only when `STEP` names them. On reserved CPUs
     with no CPU quota (RFC 0061), the whole table of each takes about 70 minutes (RFC
     0035, 2026-12-12). At 0.5 CPU, `due-drain` needs about 5 to 6 hours (an estimate: no
     such run ended). They measure the drain of a due backlog (RFC 0035, "Drain of a due
     backlog"). Run the table in parts with `CELLS=<D>x<k>[,...]`. Such a cell keeps the
     repeats and the cap of its table. A cell that is not in the table runs once, with a cap
     of 30 minutes.
     `BUDGET=<minutes>` stops the cells when the time is used up. Then the step runs the
     drift check and writes the report. After each repeat, the output file has the report
     so far, with `status: "partial"`. `due-drain` has its own validity checks: a noise
     control of the cell 1000x10 as reference and control (median ratio from 0.98 to
     1.02), a drift check of the same cell after the cells, and the spread of the repeats
     of a cell.
   - `due-read` runs only when `STEP` names it. It needs about 40 minutes on reserved CPUs.
     It compares the due read before RFC 0062 (`old`) with the read in the order of the due
     times (`new`), in the drain of `due-drain`. It has the cells, the validity checks and
     the limits of RFC 0062, "Benchmark". `CELLS` and `BUDGET` work as for `due-drain`.
   - `due-read-vacuum` is `due-read` with autovacuum on for `consumer_queues` (RFC 0062,
     diagnostic). It runs only when `STEP` names it. Do not run it in one `STEP` with
     `due-read`.
   - `instrument-idle` and `instrument-busy` run only when `STEP` names them, with `CPUSET`
     and the host files of the container. They measure the cost of each read of the counters
     (RFC 0072): rows of the states `none`, `control`, `host`, `sql`, `exec` and `span` in a
     balanced order, with the watcher and each job paused. `BUDGET=<minutes>` stops the step
     after the row in progress. `SIZES=<rows>` runs a pilot of quiet rows only: one multiple of
     6, so each state has each position in a row. `NEIGHBOR=<list>` adds the synthetic neighbor
     of the pilot on other CPUs. The rules, the limit and the outcomes are in RFC 0072.
   - `plv8-threads` runs only when `STEP` names it, with `MAX_CONNECTIONS=130` or more. It
     counts the tasks and reads the memory of each server process before and after one call,
     at 1, 10 and 100 connections (RFC 0068). It gives counts and sizes, not times, so it needs
     no CPU list. Its rules are in RFC 0068.
   - `plv8-memory` runs only when `STEP` names it. It reads `RssAnon` of the server process of a
     writer and a consumer session through the SDK, against the plv8 calls of each operation, with
     controls. It also measures the options that limit the growth. `SIZES` gives the operations
     of each session in thousands (default 200). `SESSIONS` runs only the named
     sessions. It gives sizes and ratios, so it needs no CPU list. Its rules are in RFC 0072,
     "Memory of a real session".
   - `backpressure-cost` runs only when `STEP` names it. It compares the designs of the
     backpressure limits, and removes one part of their cost at a time. `SIZES` gives the number of
     ongoing events (default 100). Its rules are in RFC 0069, "Cost of the limits".
   - `idle-commit` and `idle-commit-4` run only when `STEP` names them, with `CPUSET`. They
     are the one-time probes of item 17 (RFC 0061): the first commit after an idle span of
     250 ms, and 4 writers after a held lock of 250 ms, each against the tenth commit of a
     steady sequence. Each takes about 1 minute on reserved CPUs. Their rules are in RFC 0061.
   - `pace-read` runs only when `STEP` names it. It compares the read of the peak of each pace
     with the earlier read of the queue rows and with `statistics_read_events`, on a log of `SIZES`
     million events (one integer from 1 to 10, default 10). Its rules are in RFC 0069.
   - `dead-letter-history` runs only when `STEP` names it, and alone. It compares the built read of
     the dead letters with two indexes and a merge of the groups, for one list of all groups. `SIZES`
     is one integer from 1 to 10 (default 10). The report judges its cells (`valid`), its limits
     (`verdicts`) and its gate (`gate`). Its rules and its commands are in RFC 0053, "Benchmark plan
     of stage 1". It takes 57 minutes with `SIZES=1`, and 69 to 77 with `SIZES=10`.
   - `handled-index-cost` runs only when `STEP` names it. It compares the lifecycle of a queued event
     with no index and with each index for the handled dead letters of all groups. The report judges
     each ending of the event (`valid`, `fit`). Its rules are in RFC 0053, S10. It takes about 25
     minutes (an estimate).
   - `idempotent-probe-plan` runs only when `STEP` names it. It compares the plan cache modes of the
     idempotent probe, with one transaction for each call, with and without a large root in another
     aggregate. `SIZES` gives the numbers of other aggregates after 0 (default `100,500,1000`), and
     `SIZES=0` runs only the cells with no other aggregates. Its rules are in RFC 0057, "Method for
     the custom plans of the probe".
   - In a plv8 body of a step, prepare each statement before the first call of a plv8
     `SECURITY DEFINER` routine, such as `connections_record`. A prepare after it stops the
     server process (RFC 0059).
   - A step that seeds new rows for each round must give each round the same rows and the
     same statistics in every table that the timed code reads, the small tables too.
     Autovacuum changes statistics during a run, and a new session then plans differently
     (RFC 0035, method change 12). Analyze these tables in the seed, remove the rows of the
     round after it, and turn autovacuum off on them for an isolated measurement.
   - A step that updates the same row many times must pause the connection watcher and the other
     jobs. The sleep of a job that loops holds a snapshot, so PostgreSQL cannot remove the dead
     versions of the row, and the work of an operation changes from round to round (RFC 0070,
     "Change of the method of pace-window").
   - A step that inserts into, confirms or finalizes the queue leaves dead entries in its partial
     indexes, and each operation reads more blocks until a vacuum. Turn autovacuum off, and vacuum the
     queue before each round (RFC 0071, "Cell S").
   - Give a step sufficient rounds to judge its control: the 95 % interval of the control's median
     (`medianInterval` in `qa/pace-window.js`) must not be wider than its range. With 40 rounds of
     0.3 s, it was 2 times as wide (RFC 0071, "Why the batch control of L fails").
   - When each design inserts into its own group, add one group that sorts after all others and
     has no operations. The last group of an index gets cheaper inserts, so its design has an
     advantage (RFC 0070, "Result of the first run, and a second cause").
   - Give every new microbenchmark comparison a control design: the same setup, such as the
     same DDL before each round, with no change. The run is valid only when the control's
     median ratio is from 0.98 to 1.02 (RFC 0033). No script checks this: read the control's
     ratio in the report yourself. Run the designs of a new step in a balanced order
     (`balanced` in `qa/microbench.js`). In a cycle, the control always runs after the same
     design, and its time includes the cleanup of that design (RFC 0057, run d). Only the
     `group-indexes`, `live-waiting`, `pace-window`, `batch`, `recovery-notify`, `recovery`,
     `idempotent`, `watcher`, `idempotent-lookup`, `watcher-idle`, `schedule-skip`,
     `watcher-lock`, `watcher-xact`, `watcher-loop`, `watcher-setting`, `setting-read`,
     `setting-cache`, `setting-retry`, `job-interval`, `registration`, `roots`, `aggregates`,
     `attempt-checkpoint`, `dead-letter-sort`, `dead-letter-history`, `handled-index-cost`,
     `backpressure-limits`,
     `backpressure-cost` and `idempotent-probe-plan` steps have a control. The range of the
     `registration` control is 0.95 to 1.05, because of catalog churn and few operations per round
     (RFC 0038, "Registration cost"). Three steps
     measure a CPU share of one core, not a ratio. In `watcher-loop`, the run is valid when the
     control's median share is from -0.10 % to +0.10 % of one core (RFC 0057, run e).
     `job-interval` uses the same rule, with the share less the paused share of its row (RFC
     0058). In `watcher-idle`, the interval part has no control: a share is valid when its p25
     is above zero. Its scan part uses the ratio range above (RFC 0057, run d). The older steps
     (`validation`, `closed-check`) have none: give one a control before you use it to decide.
     An absolute share of `watcher-idle`, `job-interval` or `watcher-loop` from before
     `feef42e` does not compare with a later one: before it, the meter read the CPU time with
     `exec`, after it with the `host` collector (RFC 0072, "Change of the edge reads").
     Before you use a net share of `job-interval`, read `job_interval.levels` in the report. When
     `fixed_skip` has two levels, the net share is not one value (RFC 0072, "Levels of
     job-interval").
   - Do not compare plan buffers between a `STEP` run and a full run: the earlier steps
     change the tables that a later step reads.
   - `PLANS_ONLY=1` seeds each read workload, then records the plan of each filter, with
     untimed reads first, and no write load. Plans and buffers do not depend on the load,
     because each run reads a fresh copy of a frozen template. Use it to compare sizes,
     value distributions and settings such as `random_page_cost`.
   - `JOBS=1` runs the pg_cron jobs, such as the pacer, in each run database. Each
     measurement then restarts the server twice. `publish-paced` runs only when `ONLY`
     names it, and only with `JOBS=1`. It waits for a pacer run with enough time left, up
     to about a minute for each window. For each paced group it reports the largest number
     of assignments in any window of the pace, and the fraction of the pace delivered, and
     flags a window above the pace (RFC 0035).
   - A workload with a pace or a lifecycle also has `lifecycle`: one report for each consumer
     group, from the coordination events in the log (RFC 0069, issue #24). It gives the
     count, the rate and the peak of the assignments, the confirmations (the ACK of the
     issue) and the finalizations, in windows `[t, t + seconds)` of the pace, or of 1 s with
     no pace. The period is the measurement window, the same for the three stages. The time
     of a stage is `recorded_at` of its event: the database clock after the group lock, cut to
     the millisecond. It is not the commit time, the arrival of a notification or the start
     of the work. Each assignment starts a delivery attempt. A release, a recovery or a dead
     letter ends it, so no interval pairs two attempts. A delivery attempt is not the attempt
     number of the model, which counts only recoveries. Only an `event finalized` counts as a
     finalization. An unpaired confirmation or finalization counts in its stage, and apart in
     `incomplete.unpaired`. An interval belongs to the period of its later event.
     `spanning_start` counts the intervals whose first event is before the period, and
     `spanning_end` those whose first event is in the period and whose later event is at or
     after its end. `not_confirmed` and `not_finalized` count the attempts that started in
     the period and have no such event in the read. Thus the assignments of the period are
     the samples, less `spanning_start`, plus `spanning_end` and the attempts with no later
     event. The read starts at a server time taken after the warm-up, just before the
     window. The peaks are absolute times in milliseconds. `publish-paced` also stores a
     timeline of the three rolling counts, with each row at its offset from the start of the
     period. Above 5,000 rows, the report stores only their number.
   - The `prefetch-*` workloads run only when `ONLY` names them. They compare the backpressure
     limits of a consumer that processes 4 events at the same time. Each repetition has two
     rounds of all designs, and `prefetch-paced` needs `JOBS=1`. The run prints the ratios, and
     `make bench-compare MODE=prefetch REFERENCE=<first run> REPORT=<next runs>` applies the
     rules of RFC 0069 ("Defaults of the limits") to all runs together. A report that is not
     complete counts for no workload.
     Each cell has `waits`: the time of each call, and the waits of the calls of 100 ms or more. The
     run prints a line `slow calls` only for a cell that has some. RFC 0069 ("Slow calls") tells what
     proves a cause.
   - `RATES` with `PILOT=1` runs the open loop on a profile that has no committed values. Each
     hold only records (`recorded`), so it gives no verdict and no lower bound (RFC 0065, "CPU
     and RAM profiles").
   - Each capacity measurement also has `diagnostics`: the scans, the autovacuum analyses
     and the size estimates of the queue tables across the window, the commits in each
     second, and each queue statement. `EXPLAIN=1` adds the plan shapes of 1 statement in
     20, and its rates do not count. `PROBE=<name>` forces one mode, to prove a cause:
     `no-autovacuum`, `analyze-at-1s`, `force-generic-plan` or `force-custom-plan`.
     `AUTOANALYZE_OFFSET_MS=<n>`, only with `PROBE=no-autovacuum`, analyzes the queue one
     time, n ms after the start of each window (1 to less than the window). A
     cell that switches between two costs needs these, not more repetitions (RFC 0036,
     OL3). `WRITERS` and `REPETITIONS` replace the counts of the profile.
   - Record an error margin with each comparison. Plans, buffers and rows removed repeat
     exactly on one seed, so their margin is 0. They do not repeat between two seeds that
     were each analyzed. For times and CPU, use the spread of the repetitions
     in the run, and the known spread between runs on this machine: about 10 % for CPU per
     event in the capacity run, and the p25–p75 of the microbenchmark ratios.
   - A difference inside the margin means that both designs are equally fit, or equally
     unfit. Judge them on other grounds, such as plans and buffers.
   - Run A and B again only when a decision depends on a difference near the margin.
     Other sessions load the machine, so a single capacity run can show false timeouts.
     At 0.5 CPU, a window flagged `cpu_quota_saturated` shows throttling in its p95.
7. **Report it** in an RFC, with the isolated and the overall result (ADR A09). Judge
   the change first on the isolated result. For the overall result, report successful
   throughput, latency percentiles, sample counts, paired ratios and their spread, with
   drain completions and failed calls reported separately. Give the environment of each
   run: the host, the CPU list, the quota, the isolation label, and the `environment` block
   of the report (RFC 0061, SOP 0019). Raw reports stay in `.agents/benchmarks/` during
   development. Record the runtime and the observed use of each resource in the backlog item
   or the RFC, so the next estimate has a measured basis (RFC 0064).
