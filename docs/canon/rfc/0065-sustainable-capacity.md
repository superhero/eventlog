# RFC 0065: Sustainable capacity

2026-12-16 to 2026-12-27 · Developer and Claude Code · Outcome: Accepted as a definition; the
rules of a parallel run and of the steady-state criteria are set before the pilot, the values
come from the pilot at the new seeds, and the measured run held no rate

## Job

[Issue #13](https://github.com/superhero/eventlog/issues/13) asks how to define and measure the
maximum sustainable capacity of the event log. The capacity benchmark measures useful
closed-loop workloads. It does not show the capacity of a host at saturation. The issue gives
no concurrency limit, rate, SLA or duration. [Issue #11](https://github.com/superhero/eventlog/issues/11)
(CPU and RAM profiles) uses this definition. Its follow-up comment adds two points: 4 writers
can be below saturation on a larger profile, and each rate has its own report.

## Findings

From the source of the capacity benchmark (RFC 0027):

1. **Writers.** A run permits 1 to 4 writers (`qa/capacity-core.js`). On a larger host, 4
   writers can be the limit before the database is.
2. **Windows.** A measurement window is 5 s by default and 15 s at most. A run stops at
   7200 s. A 15 s window does not show the effects of a checkpoint, a background job or the
   cache.
3. **Closed loop.** Each writer sends its next operation when the last one completes
   (`qa/capacity.js`). A slow response also slows the arrivals, so the queue delay does not
   show in the latency.
4. **Fixed aggregates.** The writers use four fixed aggregates, one for each writer, or one
   shared aggregate. The fixture has aggregates for 4 writers only. More writers need more
   aggregates, or they add contention that the workload did not ask for.
5. **Rates are separate.** Each measurement reports the committed events per second and the
   notifications in the window. The `lifecycle` workloads also finalize each event. The
   default report scope is "closed-loop producer, assignment and notification capacity; no
   consumer acknowledgment or drain".

These are limits of the scope. They do not show that a result is wrong, or that a host was
below saturation.

## Decision

The developer accepted the direction. This RFC defines the terms. The
steady-state criteria have values since `2fd60c1` (see "Steady-state criteria").

### Four rates

Report each rate alone. One rate is not a measure of the others.

| Rate                | Counts                                                       |
| ------------------- | ------------------------------------------------------------ |
| Append and commit   | Events that the writers append and the database commits.     |
| Publish and assign  | Event publications, and the event assignments to a consumer. |
| Notification        | Notifications that the consumers receive.                    |
| Completed lifecycle | Events that a consumer confirms and finalizes.               |

### Two workloads

- **Closed loop (kept).** For the cost of each operation and the curves of concurrency.
  Permit more than 4 writers. Examine an adaptive sweep of the concurrency. Give each writer
  its own aggregate and group, unless the workload asks for contention.
- **Open loop (new).** The generator schedules arrivals at a fixed rate, independent of the
  responses, with a bounded queue. The record counts the offered, admitted, committed,
  completed, rejected and dropped work, and the errors. The latency starts at the scheduled
  arrival, and also at the send. So a stalled generator does not hide the queue delay.

### Steady-state criteria

A rate is sustainable only when a run holds it and meets all four criteria. Set each value
from a pilot, and commit it before the first measured run that it judges (SOP 0006).

| Criterion      | Measure                                                       | Value                                                    |
| -------------- | ------------------------------------------------------------- | -------------------------------------------------------- |
| Duration       | The time that a run holds the rate, after a warm-up.          | 600 s at the least, after a warm-up of 60 s              |
| Backlog growth | The change of the open work over the held span.               | 0.83 % at most (5 / 600)                                 |
| Latency        | The percentiles from the scheduled arrival.                   | p99 1,000 ms to the commit, 5,000 ms to the finalization |
| Errors         | The rejected, dropped and failed work, as a share of offered. | 0.17 % at most (1 / 600)                                 |

The values and the signal limits are in "Pilot at the new seeds", "Proposed values", and in
`qa/capacity-core.js`. The coordinator of the session set them from the pilot, under the
statement of the developer of 2026-12-23: "if you have failed in your process and see how to
resolve it best, then we should ofc move forward and do that, right?" The developer has not
reviewed the values. Correction (2026-12-23, after the review): an earlier text said that the
developer did not answer within 30 minutes. That text was not correct.

### Rules for a claim

1. **Separate the scenarios.** Report the shared aggregate or group (serial on purpose) apart
   from the independent aggregates and groups (they can scale).
2. **Find the limit.** Sweep the load to find the saturation, then hold the candidate rates.
   Record what limits the run: the database, the generator, the event loop, the connections,
   the PIDs, the network or the storage. Measure the headroom of the generator. Use more
   generator processes if it is the limit.
3. **Lower bound only.** When a run meets the criteria, report the highest held rate as a
   lower bound of the sustainable capacity. When not, report the observed rate and its limit,
   with no claim of capacity. Do not claim a maximum when the run did not reach saturation.
4. **Keep the record.** Raw samples, the spread over repetitions, and the process time of each
   scenario (RFC 0064). The isolation and the resource record come from RFC 0061.

## Parallel runs (2026-12-22)

The developer, 2026-12-22: "but you can run some of these in paralllel no? I mean what's the point
with running them in isolation if we can't rely on simultanious tests taking place at the same
time?"

Outcome: a capacity run can share the host with other runs. Each run gets its own CPUs. A
neighbor can still take shared resources, so each hold records the disturbance (see
"Disturbance rule"). The rules below are set before the pilot.

### CPUs

| Part      | CPUs                | Limits                   |
| --------- | ------------------- | ------------------------ |
| Database  | `4,12` (one core)   | no quota, 1 GiB, no swap |
| Generator | `5,13` (the runner) | 2 GiB                    |
| Others    | `6,14` and `7,15`   | other runs at that time  |

- Each run gets whole pairs. A sibling thread is not a core.
- The lists are options. The caller assigns the pairs. No lock exists: the checks find an
  overlap only when the other container exists.
- The generator and the consumers stay one process. The runner is a container in `bench.slice`
  (RFC 0061).
- A run has its own cache volume (`BENCH_CACHE`), and its own image tag for each set of image
  inputs (`QA_POSTGRES_IMAGE`).

### Shared parts

| Shared part          | Effect on a sustained rate                                             | Shown by                         |
| -------------------- | ---------------------------------------------------------------------- | -------------------------------- |
| Threads of the run   | Kernel work or another task takes CPU time.                            | S1                               |
| L3, memory bandwidth | More CPU time for each event, so a lower limit. Not measurable here.   | S2, S4                           |
| Turbo and heat       | More busy cores give a lower frequency. Heat can throttle.             | S2, S4, records                  |
| Disk                 | Each commit waits for a flush. A neighbor that writes makes it slower. | S3                               |
| Docker daemon        | `docker-proxy` is in the query path. A build of a neighbor writes.     | bridge path, S3                  |
| Cache volume         | Two servers on one data directory.                                     | refusal, own volume              |
| Image tag            | A neighbor at another commit moves `:local`.                           | tag for each set of image inputs |

sds-01 has one L3 of 16 MiB, no RDT, one NVMe disk, and turbo on. `fsync` and
`synchronous_commit` are on.

### Disturbance rule

A hold is `disturbed` when one signal is above its limit. Each measure is the largest value of a
10 s interval in the held span.

| Signal | Measure                                                                                                                                  | Limit                                                                       |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| S1     | For each pair: the busy time (`/proc/stat`) less the CPU time of its container, divided by that CPU time                                 | For each pair: 2 times its largest quiet pilot value, up to a whole percent |
| S2     | A control before and after the hold: database CPU time for each committed event, divided by the reference                                | 1 ± 2 times the largest quiet deviation, up to a whole percent              |
| S3     | Write bytes and write operations of all other cgroups (`io.stat` of `system.slice`, `user.slice`, the other containers of `bench.slice`) | 2 times the largest quiet pilot value                                       |
| S4     | CPU time of each other container of `bench.slice`                                                                                        | 5 % of one CPU (an idle container uses 0.12 %, RFC 0061)                    |

- An interval is quiet when each S4 value is known and below its limit. An interval with no S4
  record, or with a value that is not known, is not quiet. The pilot takes each limit from quiet
  intervals only.
- Each limit has a floor, so quiet zeros do not give a limit of 0: S1 1 %, S2 1 %, S3 4096 bytes
  (one page) and one write operation (Claude Code, 2026-12-22).
- S2 has two possible controls: an open loop at `0.25K` for 30 s, and a closed loop for 15 s that
  keeps the database CPUs busy. A type needs 5 quiet controls. The pilot keeps the type with the
  narrower quiet range (the largest less the smallest ratio). If no type has 5 quiet controls, or
  each range is above 5 %, S2 only records.
- A signal with a limit and a value that is not known is `unknown`. A failed hold with an unknown
  signal is not valid, as a disturbed one. A passed hold stays held.
- A signal with a limit and no value (no interval, or no control) is `unknown`. S3 and S4 are
  not known when the run has no slice, or when the directory of its slice cannot be read. An
  interval with no other container in the slice gives an S4 of 0.
- A run with an S2 limit and no control of the reference type in `CONTROL` stops before the
  database starts.
- S1 has one limit for each CPU pair, because its noise depends on the CPU time of the pair
  (see below). A pair with no known quiet value has no limit, and its S1 only records.
- A run with a criterion value needs `CPUSET` and a generator with the label `reserved`, else it
  stops before the database starts. The run reads the CPU list of the generator again at the
  end. A change is a problem of the run. A pilot only flags each hold (`no_cpuset`,
  `generator_not_reserved`, `generator_list_changed`).
- Records only: the frequency each second, the thermal counters, and the I/O pressure of the
  database.
- S1 and the tick (smoke of 2026-12-23, run `0638f21e`, commit `a86619a`, tag
  `run/cap21-smoke`): one interval of 5 s gave S1 = -0.045 for the database pair `4,12` at 0.37
  CPU, and 0.39 for the generator pair `5,13` at 0.07 CPU. A negative S1 is possible, because
  `/proc/stat` counts the busy time in ticks of 10 ms, by sampling, and `cpu.stat` counts the CPU
  time of the container exactly. The error is relative to the CPU time of the container, so it is
  large on a short interval and on a pair with little CPU time. The pilot uses intervals of 10 s,
  and `sampleTimes` drops a last interval below 1 s. The pilot records the range of S1 in the
  quiet intervals of each pair. Its limit is 2 times the largest quiet value, so it includes this
  noise. If the noise of a pair is so large that the limit is not useful, the pilot record says
  so, and S1 of that pair only records.

| Hold                                 | Result                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Passes, not disturbed                | Held.                                                                                                                                |
| Passes, disturbed                    | Held, with the mark. A neighbor only takes resources, so the lower bound stays true.                                                 |
| Fails, not disturbed                 | Not held. The sweep stops, and the report names the limit.                                                                           |
| Fails, disturbed or a signal unknown | Not valid, no verdict. One rerun of the rate. If the rerun is also not valid, the sweep stops with the limit `not found: disturbed`. |

- Thus the limit of a run needs a quiet span. While a neighbor works, the report gives a lower
  bound only.
- Each hold stays in the report. A rerun does not replace a valid hold. No limit changes after a
  run.

### Open loop and sweep

- Arrival `k` is at `t0 + k / rate`. A tick of 1 ms releases each due arrival with its own
  scheduled time.
- Each writer has its own connection and aggregate. A connection is free at the commit.
- The queue is bounded, first in, first out, by default the arrivals of 1 s. An arrival that finds
  no idle connection and no place in the queue is dropped.
- Counts of the held span, by scheduled time: offered = admitted + dropped. Admitted = committed +
  rejected (SQLSTATE 55P03, 57014) + failed + not sent + in flight.
- The stop ends the arrivals at the end of the held span. The queue and the open operations then
  drain, up to a limit. Each arrival that the drain does not finish fails, so it counts in the
  errors. After the drain, not sent and in flight are 0.
- In a lifecycle workload, a committed event that is not finalized after the drain is failed: it
  counts in the errors (`not_finalized`), not in the committed count. The commit rate still
  counts its commit.
- A hold whose log does not have each committed event one time (`log_count_differs`) is not
  valid, also when its verdict is held.
- The open work: for a lifecycle workload, the commits less the finalizations. For an append
  workload, the admitted arrivals less the arrivals that ended (committed, rejected or failed),
  each at the time that it ended.
- The verdict judges the criteria of the workload: an append workload has no finalization
  criterion. A criterion of the workload with no measure fails.
- The limit of a hold that is not held: `generator` (a generator flag), else `database` (90 % of
  its logical CPUs or more), else `connections or storage` (dropped arrivals: each connection
  was busy and the queue full, for example because each commit waited for a slow flush), else
  `not known` with the failed criteria.
- The generator is the limit when it is `generator_limited`, or `generator_schedule_late`: the
  p99 of the schedule lag is above 2 times the largest quiet pilot value, and at least 2 ms.
- Sweep: the rates in ascending order, each one time. Stop at the first hold that is not held.
  Then the second holds: hold the highest held rate one more time. A second hold that is not
  valid gets one rerun. A second hold that is not held, or not valid two times, moves to the next
  lower held rate. The lower bound is the first rate with a held second hold. With no lower
  bound, the report gives the reason: no held rate, the second hold of each held rate failed, or
  `time`. A hold that cannot end before the deadline does not start, and the limit is then
  `time`.
- Pilot: no criterion has a value, so each rate of `RATES` runs in the given order, repeated
  rates too, with no stop and no second hold.

### Records of a hold

- The path to the database: the runner connects to the bridge address of the database
  container, so `docker-proxy` is not in the query path (`environment.database_path`). When the
  bridge address does not answer, the run uses the published port, and each hold has the flag
  `proxy_in_path`. The closed loop and the open loop use the same path.
- The two log rates (assignments and finalizations) come from a count in SQL for the held span.
  The full lifecycle report reads each coordination row of the hold into the generator: a hold
  of 600 s at 300 events/s has about 600,000 rows. So it runs only when the rows are at most
  `--lifecycle-rows` (default 100,000). The hold records the rows, the time of each read and the
  memory of the generator before and after the full read. An error of a read gives the flag
  `lifecycle_count_failed` or `lifecycle_report_failed`, not a failed run.
- The records of the duration rule: at the start and at the end of the held span, the row of
  `pg_stat_checkpointer`, the vacuum and analyze counts of `log` and `consumer_queues` over all
  their partitions, and the size of the database. The commits and the finalizations of each
  10 s from the start of the warm-up. The pilot uses them to decide the duration rule.

### Rules of the steady-state values

Each value comes from the pilot. The developer decides the values (issue #13), with the pilot
table. With no answer in 30 minutes, the recommendation applies, and this RFC records that. A
commit sets the values before the measured run (SOP 0006).

Note (2026-12-23, after the review): the values of `2fd60c1` did not come from this rule. The
coordinator set the recommendation under the statement of
the developer of 2026-12-23 (see "Steady-state criteria"). The developer has not reviewed the
values.

| Criterion      | Method                                                                                                                                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duration       | Warm-up: 1 time `autovacuum_naptime`. Held span: 2 times `checkpoint_timeout`. The pilot must show 2 checkpoints and 1 autovacuum of `log` in the span, and flat 10 s rates after the warm-up. If not, add one `checkpoint_timeout`.         |
| Backlog growth | The slope of the open work (least squares), divided by the offered rate. Limit: 2 times the largest value of the full pilot holds at `0.5K`. Floor: the finalization limit divided by the held span (5 s / 600 s = 0.83 %).                  |
| Latency        | The p99 from the scheduled arrival: 1,000 ms to the commit (the statement timeout of the writers, SOP 0006), and 5,000 ms to the finalization (the wait limit of the lifecycle workload).                                                    |
| Errors         | (Dropped + rejected + failed) divided by offered. Limit: 2 times the largest share of the full pilot holds at `0.5K`. Floor: the statement timeout divided by the held span (1 s / 600 s = 0.17 %), so one stop of 1 s does not fail a hold. |

- `K` is the knee of the closed loop: the highest committed rate of `lifecycle-independent`.
- A criterion with no value only records.
- Check of the values: each quiet pilot hold at `0.5K` passes, and each hold at `1.2K` fails. If
  not, stop and find the cause.
- The pilot needs 5 quiet controls of each type and 2 quiet holds. If not, stop and ask for a
  quiet span.

### Pilot (2026-12-23)

Each run is from the commit `e137887` on `main` (P1 from `94b95bd`), with the database on
`4,12`, the generator on `5,13`, `--cache 4-12`, 16 writers, the label `reserved`, and the
database path `bridge`. Each report has the status `complete`.

| Run                                        | Result                                                                                                                                                                                               |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1, closed loop, 15 s (`1d84677a`)         | `lifecycle-independent`: 239.1, 327.1, 332.6, 419.1 and 471.3 commits/s at 1, 2, 4, 8 and 16 writers. The database used 38.6, 82.5, 89.0, 90.3 and 88.96 % of its CPUs. Generator 0.05 to 0.08 core. |
| Hold of 120 s at 236/s (`848fad47`)        | Held. Four rates 236/s each. Commit p99 8.2 ms, finalization p99 15.2 ms, lag p99 1.6 ms, growth 0. Flat 10 s rates from the warm-up on. Database 34 % of its CPUs.                                  |
| P3, 2 holds of 120 s at 566/s (`facf37f2`) | Overload. Commits 394.8 and 445.2/s, finalizations 205.8 and 232.1/s, errors 74.7 and 72.7 %, growth 0.54 and 0.58, commit p99 2.58 and 1.52 s. Database 96.8 and 96.0 % of its CPUs.                |

- `K` = 471.3/s: the closed-loop rate at the maximum of 16 writers. In P1 the database used
  88.96 % of its CPUs at `K`, below the 90 % rule, so P1 alone does not confirm `K` as the knee
  of the database. The writer count can be the limit. P3 shows that `1.2K` overloads the
  database (96 to 97 % of its CPUs). Thus `K` = 471.3 is the basis of the pilot
  (Claude Code, 2026-12-23, with the coordinator).
- Finding: under overload, the finalizations fall to about 210 to 230/s, because the commits
  take the database CPU from the consumers. Most committed events are not finalized after the
  drain, so they count as failed.
- The log read of the hold of 120 s (full report forced): 127,440 rows. The count in SQL took
  227 ms, the full read 549 ms, and the RSS of the generator went from 196 to 274 MB. A hold of
  600 s at 300/s has about 600,000 rows: about 2.6 s and 360 MB, so the default row limit of
  100,000 keeps the full read out of long holds. Under overload (P3), the count took 1.0 to
  1.6 s.
- Duration records of the hold of 120 s: autovacuum of `log` and `consumer_queues` 2 times
  each in the span, no timed checkpoint (`checkpoint_timeout` is 300 s), and the database grew
  from 62 to 159 MB.
- S1 in the quiet intervals of the hold of 120 s: up to 0.044 for `4,12`, and up to 0.127 for
  `5,13` (the generator, with little CPU time). S4: no other container was in `bench.slice`,
  so the check that S4 names a neighbor stays open.
- `environment.generator` has its CPU time: the adapter sets `QA_GENERATOR_CGROUP`.
- P2 (`4b238076`): three holds of 600 s at 236/s, with the controls 118 and closed before and
  after each hold. Each hold passes by its measures: commits and finalizations 236/s, errors 0,
  0 and 0.007 % (10 rejected), growth 0, commit p99 14.9, 29.2 and 39.2 ms, finalization p99
  24.5, 45.4 and 61.3 ms, lag p99 1.7 to 1.8 ms. Database 38 to 39 % of its CPUs, generator
  0.05 core.
- S4 names the neighbors: holds 1 and 2 are disturbed, because other containers of
  `bench.slice` used up to 1.13 and 0.37 CPU. Hold 3 is quiet. The pilot needs 2 quiet holds,
  so it has one too few (stop and ask for a quiet span).
- Each of the 12 controls is quiet. CPU time for each event: open loop at 118/s 3,883 to 3,937
  µs (range 1.4 % of the median), closed loop 3,778 to 3,865 µs (range 2.3 %). So the open
  loop at 118/s is the control type to keep.
- Duration: each held span of 600 s has 2 timed checkpoints and 7 autovacuums of `log`, and
  flat 10 s rates (2,350 to 2,369 commits). The rule of 2 times `checkpoint_timeout` holds.
  The database grows from 62 to 507 MB in one hold.
- The log read of each P2 hold: about 467,000 rows, so only the count in SQL (850 ms).
- S1 in the quiet intervals of P2: up to 0.067 for `4,12` and up to 0.33 for `5,13`. Package
  throttles: 20 for each minute.

### Pilot at the new seeds (2026-12-23)

This pilot replaces the record "Pilot (2026-12-23)" above. Reason: `be607c8` (RFC 0036, OL3,
option A) gives the seed of `lifecycle-independent` the pages and statistics of a queue with
work, so the queue statements use other plans from the start of each window. The old pilot ran
on the old seeds (seed version `346f8dfc`), so its `K` and its limits are from other plans. The
log read of the hold of 120 s stays valid, because the read size does not depend on the seed.

Each run is from the commit `a0ed2bb` on `main` (tags `run/cap21-p1-c5`, `run/cap21-p3-c5` and
`run/cap21-p2-c5`), seed version `b2b72539`, with the database on `4,12`, the generator on
`5,13`, `--cache 4-12`, the label `reserved`, and the database path `bridge`. Each report has the
status `complete`. Item 17 ran on `6,14` and `7,15` at the same time.

| Run                                        | Result                                                                                                                                                                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1, closed loop, 15 s (`45f0f86b`), alone  | `lifecycle-independent`: 255.9, 394.3, 405.2, 395.9 and 388.7 commits/s at 1, 2, 4, 8 and 16 writers. Database CPU time for each event 2,966, 4,003, 4,328, 4,581 and 4,657 µs. Generator 0.05 to 0.07 core.                              |
| P3, 2 holds of 120 s at 486/s (`8df7a21b`) | Overload. Commits 316.1 and 465.1/s, finalizations 188.9 and 241.3/s, errors 66.0 and 63.9 %, growth 0.41 and 0.64, commit p99 3.90 and 1.18 s. Database 96.6 and 95.7 % of its CPUs. Hold 1 is quiet, hold 2 is disturbed (S4 1.45 CPU). |
| P2, 4 holds of 600 s at 203/s (`aaea787c`) | See below.                                                                                                                                                                                                                                |

- `K` = 405.2/s, at 4 writers. The measured run uses `C` = 8 writers, 2 times the writers at
  `K` (no committed rule gives `C`). From 4 writers on, the database uses about
  88 to 91 % of its CPUs, and more writers do not give a higher rate. `0.5K` = 203/s, `1.2K` =
  486/s, `0.25K` = 101/s (rounded).
- Finding: with the new seeds, `lifecycle-independent` is slower at 4 to 16 writers (`K` 405.2
  against 471.3; CPU time for each event at 16 writers 4,657 µs, before 3,772 µs). The quiet
  open-loop controls also cost more (median 4,393 µs at 101/s, before 3,902 µs at 118/s). The
  queue cells of item 9 became 20 to 33 % cheaper with the same commit. P1 has one window of
  15 s for each writer count, so this is a lead, not a verdict (backlog item 36,
  `queue-plans-after-empty-analyze`).
- P2: hold 1 is disturbed (S4 1.42 CPU of a neighbor). Holds 2, 3 and 4 are quiet.

| P2 hold | S4       | Commits/s | Finalizations/s | Errors | Growth     | Commit p99 | Finalization p99 | Lag p99 | Database |
| ------- | -------- | --------- | --------------- | ------ | ---------- | ---------- | ---------------- | ------- | -------- |
| 1       | 1.42 CPU | 202.7     | 206.6           | 0.26 % | -0.0032    | 1,172 ms   | 12,084 ms        | 1.33 ms | 40.0 %   |
| 2       | quiet    | 203.0     | 205.9           | 0      | -0.0004    | 28.9 ms    | 1,889 ms         | 1.24 ms | 34.9 %   |
| 3       | quiet    | 203.0     | 203.0           | 0      | -0.0000014 | 14.2 ms    | 26.2 ms          | 1.09 ms | 31.0 %   |
| 4       | quiet    | 203.0     | 203.0           | 0      | -0.0000009 | 13.6 ms    | 26.2 ms          | 1.09 ms | 31.0 %   |

- Hold 1 dropped 311 arrivals. Hold 2 is quiet, but its finalizations have a p99 of 1.9 s and a
  maximum of 5.7 s. The assignments (205.9/s) include events that were committed before the
  held span. Generator 0.04 core in each hold.
- Duration: each held span has 2 timed checkpoints and 7 autovacuums of `log`. The quiet holds
  have flat 10 s rates (2,022 to 2,048 commits). The rule of 2 times `checkpoint_timeout`
  holds. The database grows from about 63 to 442 to 460 MB in one hold.
- **Duration, correction (2026-12-23, after the review):** the finalizations of quiet hold 2
  were not flat after the warm-up: 1,822, 1,442 and 1,100 for each 10 s at 30 to 60 s, then
  3,759 in the first 10 s of the held span. The other intervals have 2,017 to 2,038, and the
  largest finalization time is 5.7 s. The pilot applied the flat-rate check of the duration
  rule to the commits only, so it did not add a `checkpoint_timeout`. This is the stall that
  failed the measured run.
- **Rule for the next measured run (2026-12-23, after the review):** the flat-rate check of the
  duration rule uses the commits and the finalizations of each 10 s, in each quiet pilot hold.
  When the finalizations of a quiet hold are not flat after the warm-up, the pilot does not set
  the warm-up. A pilot sets a warm-up that ends after the stall (item `capacity-early-stall`),
  and a commit sets it before the next measured run. The values of `2fd60c1` stay as they are
  for the run that they judged.
- Controls: 7 of the 8 controls of each type are quiet. Open loop at 101/s: 4,319 to 4,533 µs
  for each event, median 4,393 µs, range 4.9 % of the median. Closed loop, quiet controls: 3,983
  to 5,532 µs, range 28 %, in two groups (about 3,980 to 4,200 µs with 6,450 to 6,750 events,
  and about 5,480 to 5,530 µs with about 5,000 events). The control of 5,900 µs is not quiet.
  Correction (2026-12-23, after the review): an earlier text gave 4,150 to 5,900 µs. So the open
  loop at 101/s is the control type to keep. Its range is near the 5 % rule.
- S1 in the quiet intervals of P2 and P3 (208 intervals): up to 0.084 for `4,12` and up to
  0.49 for `5,13`. The S1 limit of `5,13` (the generator, with little CPU time) is large,
  because of the tick noise.
- S3 in the quiet intervals: up to 15,994,880 bytes and 460 write operations in 10 s. This
  largest value is from one quiet interval of the disturbed P2 hold 1, immediately after the
  neighbor ended. The three quiet holds alone give up to 2,498,560 bytes. The rule permits the
  value (note of 2026-12-23, after the review).
- The pilot has 7 quiet controls of each type and 3 quiet holds at `0.5K`, so it has enough
  quiet values.

#### Proposed values

The recommendation of "Rules of the steady-state values", from this pilot:

| Value          | Proposal                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------- |
| Duration       | Warm-up 60 s (`autovacuum_naptime`), held span 600 s (2 times `checkpoint_timeout`).              |
| Backlog growth | 0.83 % (5 / 600): the floor, because the largest growth of the quiet P2 holds is below 0.         |
| Latency        | p99 from the scheduled arrival: 1,000 ms to the commit, 5,000 ms to the finalization.             |
| Errors         | 0.17 % (1 / 600): the floor, because the largest share of the quiet P2 holds is 0.                |
| S1             | `4,12`: 0.17. `5,13`: 0.98.                                                                       |
| S2             | Open loop at 101/s, reference 4,392.8 µs for each event, limit 0.07.                              |
| S3             | 31,989,760 bytes and 920 write operations in 10 s.                                                |
| S4             | 0.05 (unchanged).                                                                                 |
| Schedule lag   | 3.19 ms: 2 times the largest p99 of the quiet holds (1.59 ms, P3 hold 1), rounded up.             |
| Measured run   | `lifecycle-independent`, 8 writers, rates 284, 344 and 405/s (`0.7K`, `0.85K`, `K`), control 101. |

- The backlog growth and the errors use the quiet P2 holds only, as the signal limits use the
  quiet intervals only: hold 1 lost 311 arrivals while a neighbor used 1.42 CPU. With hold 1,
  the errors limit is 0.51 % (2 times 0.26 %). The growth limit stays at its floor.
- **Correction (2026-12-23, after the review):** hold 1 dropped its 311 arrivals in the first
  10 s of the held span, at the end of the stall of the warm-up, with S4 0.47 there. For the
  next 430 s, S4 was 0.56 to 1.42 CPU with no drop. So the neighbor alone did not cause the
  drops. The stall together with the neighbor is possible. The rule text ("the full pilot
  holds") gives 0.51 %. The value of 0.17 % is stricter, and the verdict of the measured run
  does not depend on it (1.94 %).
- **Notes (2026-12-23, after the review):** two times the largest lag p99 of the quiet holds
  (1.5912 ms) is 3.1824 ms. The value 3.19 ms is rounded up to two decimals, and `lagLimit`
  does not round. No committed rule gives the rates of the measured run (`0.7K`, `0.85K` and
  `K`). The coordinator chose them, so the sweep started above `0.5K`, the only rate that the
  pilot held.
- Check of the values: each quiet hold at `0.5K` (holds 2, 3 and 4) passes each criterion.
  Each hold at `1.2K` fails (errors 66.0 and 63.9 %, growth 0.41 and 0.64, finalization p99
  above 5 s). The check passes.

#### Reading of two values (2026-12-23)

The coordinator, before the measured run:

- **Errors.** "The full pilot holds at `0.5K`" means the holds of full length (600 s), and the
  limit uses the quiet ones only. This agrees with the signal limits, which use quiet intervals
  only, and a disturbed hold measures the neighbor (but see the correction of hold 1 in
  "Proposed values"). The floor of 0.17 % already permits one stop
  of 1 s. The other reading, with the disturbed hold 1 (0.26 %), gives 0.51 %. The value stays
  0.17 %.
- **Schedule lag.** The limit of 3.19 ms stays, from the quiet P3 hold at 486/s. The measured
  run goes up to `K`, so a limit from a higher rate fits better than one from the `0.5K` holds
  only (2.48 ms).

### Measured run (2026-12-23)

Run `be9b81d4` (`cap21-m1`), from the commit `2fd60c1` on `main` (tag `run/cap21-measured`), which
sets the values before the run. `lifecycle-independent`, 8 writers, rates 284, 344 and 405/s
(`0.7K`, `0.85K`, `K`), control 101. Database on `4,12`, generator on `5,13`, the label
`reserved` for both, database path `bridge`, `--cache 4-12`, seed version `b2b72539`. The report
has the status `complete`, no environment problem, and the `criteria` block of the table in
"Steady-state criteria". No neighbor ran (isolation `alone`).

- **Result: no measured rate held, so the run gives no lower bound** (`lower_bound_reason`: no
  held rate). The limit of the run is `database`.
- The first hold, 284/s, is not held and not disturbed. Its four rates: commits 279.0/s,
  assignments, notifications and finalizations 279.9/s each. It fails three criteria: commit p99
  1,754 ms (limit 1,000), finalization p99 27,950 ms (limit 5,000), errors 1.94 % (limit 0.17 %,
  3,303 arrivals dropped, no rejected or failed). Backlog growth 0.27 % passes. The database
  used 95.1 % of its CPUs, so `limitOf` gives `database`. The sweep stopped, and 344 and 405/s did
  not run.
- Signals: S1 0.012 for `4,12` (limit 0.17), S2 0.026 (limit 0.07, controls at 101/s 4,507 and
  4,360 µs for each event), S3 1,757,184 bytes, S4 0. Lag p99 1.58 ms. Generator 0.05 core.
- **Early stall.** The 10 s counts of commits and finalizations show a stall early in the hold,
  as in the warm-up of P2 holds 1 and 2. From 20 to 90 s after the start of the warm-up, the
  finalizations decrease to 936 to 1,992 for each 10 s (2,840 offered), and the commits to
  about 1,700 to 1,900. A second decrease of the finalizations follows at 150 to 210 s (1,871
  to 2,116). After 210 s, the finalizations keep the rate (about 2,900 for each 10 s). The open
  work is 5,297 at 210 s (the largest is 5,988) and 3,212 at the end. The drops and the latency
  failures come from the stall. The held span has 8 autovacuums of `log` and 10 of
  `consumer_queues`, and no timed checkpoint. `pg_stat_checkpointer` has `num_requested` 6 at
  the start and 9 at the end, and `num_done` 6 and 8. The database grew from 73 to 732 MB.
  Correction (2026-12-23, after the review): an earlier text gave 940 to 1,240, 140 to 210 s,
  5,500 to 3,400 and 2 requested checkpoints. The cause is not known (backlog item
  `capacity-early-stall`).
- **More facts of the measured run (2026-12-23, after the review):**
  - CPU time for each event: 6,817 µs (1.902 CPU for 167,382 commits). The quiet P2 holds 3 and
    4 at 203/s have 3,054 µs, the controls at 101/s 4,360 to 4,507 µs, and the closed loop at
    8 writers (P1) 4,581 µs. So an event of the hold at 284/s costs 2.2 times an event at
    `0.5K`.
  - The backlog does not drain after 210 s. From 90 to 140 s the finalizations are about 3,900
    for each 10 s, and the open work decreases from 6,236 to 175. After 210 s they are about
    2,950 for each 10 s (2,840 offered). The open work is 5,297 at 210 s and 3,212 at the end.
    With 95.1 % for the 600 s, the database used 93.5 % or more of its CPUs after 210 s
    ((95.1 × 600 − 100 × 150) / 450). So the finalizations keep the rate, but the data do not
    show that 284/s holds with no stall.
  - `stats_before`, 60 s after the start of the warm-up, has `autovacuum_count` 0 and
    `autoanalyze_count` 0 for `log` and `consumer_queues`. The stall starts at 20 s. So a
    completed autovacuum or analyze of these tables did not start it.
  - The decreases have a period of 60 s, the value of `autovacuum_naptime`: the first stall ends
    at 90 s, the second decrease is from 150 to 210 s, and smaller decreases follow at 260, 320,
    380, 440, 500, 560 and 620 s (2,706 to 2,787 finalizations, against about 2,900). This is
    not a proof of a cause.
  - The stall is only in the first one or two holds of each run at the new seeds: P2 holds 1 and
    2, P3 hold 1, and the hold of the measured run. P2 holds 3 and 4 do not have it. The four
    holds at 236/s on the old seeds do not have it. The old P3 hold 1 at 566/s has a similar
    decrease and step (1,202 to 2,156 at 90 s). The old runs differ in the seed, the writers
    (16), the rate and the commit, so this shows no cause.
  - Memory and I/O of the run (`environment.memory`): at the memory limit, a peak at the limit of
    1 GiB, 8,781 limit events, 166,551 file refaults, 682 MB read, 5.1 GB written, and an I/O
    pressure of 43.9 s. A weak lead only: the old-seed P2 run has 12,068 limit events in three
    holds, with flat rates.
- The pilot held 203/s (`0.5K`) in 3 quiet holds. That is a pilot result, not a measured lower
  bound.
- Findings of the pilot, for the record:
  1. In P2 holds 1 and 2, the finalizations decreased to 972 to 1,822 for each 10 s in the
     warm-up (30 to 60 s after the start), then increased above the offered rate. Correction
     (2026-12-23, after the review): an earlier text gave 870 to 1,442. The 870 is at 60 to
     70 s of hold 1. The disturbance signals do not cover the
     warm-up.
  2. The closed-loop controls have two modes, about 4,150 and 5,500 µs for each event, on the
     new seeds.
  3. The S2 range of the open-loop controls is 4.9 %, near the 5 % rule. Thus a later run can
     end with `not found: disturbed`.
  4. The lag limit of 3.19 ms comes from the quiet P3 hold. From the `0.5K` holds only, it is
     2.48 ms.
- Observed use: database 1.90 CPU of 2 (95.1 %), generator 0.05 core, the run 12.3 minutes
  (14:11:59 to 14:24:17 UTC), the database 73 to 732 MB in one hold, a log count of 547,785
  coordination rows in 1.2 s. Cycles 5 and 6 of item 21 used about 2 hours of process time
  (13:40 to 15:40 local time). The AI work is unknown.

### Seeds of the pilot and the measured run (2026-12-23)

These facts from RFC 0036 change what the records above can claim.

- **The seed state is not known.** Autovacuum can remove the statistics of option A from a
  template after its build (RFC 0036, "OL3: revision of 2026-12-23, item 9 open again"). An
  open-loop hold does not record `reltuples` and `relpages` of `consumer_queues` at its start.
  Thus the seed state of `cap21-p3-c5`, `cap21-p2-c5` and `cap21-m1` is not known.
  `cap21-p1-c5` (closed loop) had the statistics of option A in its 5 samples.
- **`main` no longer has these seeds.** The pilot at `a0ed2bb` and the measured run `cap21-m1`
  (`2fd60c1`) used the seed version `b2b72539`, in which `lifecycle-independent` had option A.
  The narrowing of option A (RFC 0036) removes option A from `lifecycle-independent`, so its
  seed on `main` has no option A again, as the seeds of "Pilot (2026-12-23)" (`346f8dfc`).
- **Item 37** (`capacity-early-stall`) must measure at the seeds after the narrowing. Its
  hold records `seed_statistics` and, for a cell with option A, the flag
  `seed_statistics_lost`. The values of "Proposed values" come from the pilot at `b2b72539`,
  so item 37 must check them at the new seeds before it uses them.

### Test of the cause of the early stall (method set 2026-12-25, before the runs)

RFC 0073 gives a possible cause: a session kept sequential scans of `consumer_queues` from an empty
queue until the next analyze. It agrees with the stall in the first minutes, with the period of
60 s and with the high CPU time for each event. This test asks only if that is the cause.

- **Sides.** A is `fd79b95` (tag `run/channel-token-reference`), before RFC 0073. B is `090497d`
  (tag `run/early-stall-b`), with it. The two have the same seed version. B also has the build
  settings of RFC 0058, which add no work to a write path.
- **Runs.** A, then B, alone on sds-01, one hold of 600 s each at 284/s, the rate of `cap21-m1`:
  `bench <name> --profile capacity --only lifecycle-independent --writers 8 --rates 284
  --control 101 --memory 1 --cpuset 4,12 --runner-cpuset 5,13 --cgroup-parent bench.slice`.
- **Measure.** The finalizations of each 10 s from 20 s after the start of the warm-up to the end of
  the held span, against the 2,840 offered. A stall is two or more counts in a row below 2,130
  (75 %).
- **Reading.**
  - A has a stall and B has none: the kept plans caused the stall.
  - Both have a stall: they did not cause it alone. The item stays open.
  - A has no stall: the test does not show the state, so it says nothing of the cause.
- **No capacity claim.** The reference of S2 (4,392.8 µs) is from the old seeds and the old code, so
  the verdict of a hold can be `disturbed` with no neighbor. A sweep needs new values from a pilot.
  It comes after the consumer limits (RFC 0069), because they change the same path.

#### Result (2026-12-26)

**The kept plans caused the stall.** Runs `early-stall-a` (receipt `7de2d96e`) and `early-stall-b`
(`d6117f4c`), alone, complete, no environment problem, no hold disturbed. Each sweep ran a second
hold, so each side has two holds of 284/s.

| Hold       | Counts below 2,130, from 20 s | Finalization p99 | Commit p99 | CPU for each event |
| ---------- | ----------------------------- | ---------------- | ---------- | ------------------ |
| A, first   | 1,492 and 1,222 (20 to 40 s)  | 2,490 ms         | 26 ms      | 3,911 µs           |
| A, second  | none                          | 76 ms            | 24 ms      | 3,094 µs           |
| B, first   | none (the smallest is 2,830)  | 63 ms            | 19 ms      | 3,345 µs           |
| B, second  | none (the smallest is 2,819)  | 69 ms            | 24 ms      | 3,353 µs           |
| `cap21-m1` | 13 counts, 936 to 2,116       | 27,950 ms        | 1,754 ms   | 6,817 µs           |

- The stall of A is shorter than in `cap21-m1`, which had other seeds and other code. The test does
  not explain the full length of that stall.
- **Each hold had the rate, but the harness gave no lower bound: a defect.** The second hold of each
  side failed only the duration, with a measure of 599.9999999999999 s against 600 s. This is an
  error of the binary fraction of the clock. `holdReport` now rounds it to 1 ns. The two runs keep
  their verdict, so they give no lower bound.
- **Not explained:** in the steady state, B uses 8 % more CPU for each event than the second
  hold of A. The controls at 101/s are equal (A 4,283 to 4,542 µs, B 4,272 to 4,289 µs), and
  RFC 0073 found at most 1.2 % more in the closed loop.

### Measured sweep (method set 2026-12-26, before the run)

- **Commit:** the commit of this text (tag `run/sustainable-sweep`), with RFC 0073 and the corrected
  duration.
- **Run:** as the test above, with `--rates 203,284,344,405,486`, adapter timeout 125 minutes.
- **Values:** the committed criteria and signal limits, with no change. The controls of
  `early-stall-b` are 0.97 of the S2 reference, inside its limit of 0.07, so the reference is
  still valid.
- **Claim:** only a lower bound for `lifecycle-independent`, by "Rules for a claim". The consumer
  limits (RFC 0069) change the same path, so the value is of this commit.

#### Result of the measured sweep (2026-12-26)

**Lower bound: 344 events/s** for `lifecycle-independent`, 8 writers, on the database CPUs `4,12`
(one core, two threads) with 1 GiB. The limit of the run is `database`. Run `sustainable-sweep` (receipt
`8f7ab094`), commit `8d43bfb`, seed version `1b76426e`, 61 minutes. Status `complete`, no
environment problem, no hold disturbed, no flag, S2 0.020 to 0.028.

| Hold (events/s)  | Result   | Finalizations/s | Finalization p99 | Commit p99 | CPU of 2 | CPU for each event |
| ---------------- | -------- | --------------- | ---------------- | ---------- | -------- | ------------------ |
| 203              | held     | 203.0           | 13 ms            | 6 ms       | 0.63     | 3,110 µs           |
| 284              | held     | 284.0           | 62 ms            | 24 ms      | 0.95     | 3,338 µs           |
| 344              | held     | 344.0           | 477 ms           | 38 ms      | 1.35     | 3,925 µs           |
| 405              | not held | 342.0           | 95,177 ms        | 54 ms      | 1.88     | 4,635 µs           |
| 344, second hold | held     | 344.0           | 523 ms           | 40 ms      | 1.35     | 3,914 µs           |

- No hold has an early stall. The CPU for each event at 284/s is 1.07 times that at 203/s
  (`cap21-m1`: 2.2 times the pilot holds at 203/s).
- At 405/s the database accepts each commit, with no drop. Only the consumers fall behind:
  the open work grows by 16 % of the offered rate, and 32,942 events are not finalized after the
  drain. The writers get no signal of this. The limits of RFC 0069 are for this state.
- The run gives no maximum: the limit is between 344 and 405/s. 486/s did not run, because the
  sweep stops at the first hold that is not held.
- The claim is for this commit, this workload and these CPUs only.

### Sweep with the consumer limits (method set 2026-12-26, before the run)

The same run as "Measured sweep", on the merge of RFC 0069 (tag `run/sustainable-sweep-limits`),
with no limits set in the group. The consumers finalize with the new entry point. Rates 284, 344, 365,
385 and 405/s, so that the run can also give a closer value than the 344/s of before. The criteria and
the signal limits do not change. A lower bound below 344/s is a regression to examine.

#### Result with the consumer limits (2026-12-26)

**The lower bound stays 344 events/s.** Run `sustainable-sweep-limits` (receipt `e4d2ad2e`), commit
`b6a26f8`, 49 minutes, complete, no environment problem, no hold disturbed.

| Hold (events/s)  | Result   | Finalizations/s | Finalization p99 | CPU of 2 | CPU for each event |
| ---------------- | -------- | --------------- | ---------------- | -------- | ------------------ |
| 284              | held     | 284.0           | 97 ms            | 0.94     | 3,318 µs           |
| 344              | held     | 344.0           | 651 ms           | 1.35     | 3,917 µs           |
| 365              | not held | 360.1           | 11,321 ms        | 1.77     | 4,838 µs           |
| 344, second hold | held     | 344.0           | 508 ms           | 1.34     | 3,904 µs           |

- The CPU for each event at 284 and 344/s is that of the run before RFC 0069 (3,338 µs, and 3,925
  and 3,914 µs). So the new finalization has no measured cost here.
- At 365/s only the backlog growth (1.30 %, limit 0.83 %) and the finalization p99 fail. The report
  gives the limit `not known`, because the database is at 88 % of its CPUs, below the 90 % of the
  rule. So the bound of this sweep is close: the limit is between 344 and 365/s.

## CPU and RAM profiles: the pilot matrix (method of 2026-12-26, run 2026-12-27)

Backlog item `cpu-and-ram-profiles` (done; `system-requirement-profiles` follows it),
[issue #11](https://github.com/superhero/eventlog/issues/11). The pilot shows that the matrix works,
and proposes the larger stage. It is not a regression verdict, and it claims no capacity.

### What the harness can do for a profile

| Part                                     | On another profile                                                                                                                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PROFILE=quick`, closed loop             | Runs on each CPU list and memory size. Nothing refuses it.                                                                                                                                                 |
| Closed loop of the independent workloads | Runs, with up to 16 writers. `quick` includes them only when `ONLY` names them.                                                                                                                            |
| Open loop (`RATES`)                      | Refused by `openRefusals`: S1 has limits for the pairs `4,12` and `5,13` only, S2 has a reference for 2 logical CPUs and 1 GiB only, and `CONTROL` must have 101.                                          |
| `make bench-compare MODE=profile`        | Compares two closed-loop reports, when `VARY` names each condition that differs.                                                                                                                           |
| The record of the profile                | Sufficient. `environment.allocation` has the CPU list in effect, the logical CPUs, the cores and the quota, `environment.start.database` the memory and swap limits, and `host_settings` the state of SMT. |

**Change:** `PILOT=1` (`--pilot`) runs the open loop with no criterion, no signal limit and no S2
reference (`openRules` in `qa/capacity-core.js`). The committed values do not change, and a run
without `PILOT=1` is refused as before. Each pilot hold has the result `recorded`, not `held`, and
the limit that its measures show: the generator, the database (90 % of its logical CPUs or more), or
the connections or the storage (dropped arrivals). A pilot gives no lower bound.

### Profiles

sds-01 has the reservation `4-7,12-15`: cores 4 to 7, two threads each. Core 7 (`7,15`) is the
generator of each run. No profile has a CPU quota.

| Profile | CPUs        | Cores | Threads of each core | Logical CPUs | RAM   | Its use                                       |
| ------- | ----------- | ----- | -------------------- | ------------ | ----- | --------------------------------------------- |
| `c1m4`  | `4,12`      | 1     | 2                    | 2            | 4 GiB | The base of the cores.                        |
| `c2m4`  | `4-5,12-13` | 2     | 2                    | 4            | 4 GiB | The second core.                              |
| `c3m4`  | `4-6,12-14` | 3     | 2                    | 6            | 4 GiB | The largest profile of this reservation.      |
| `t2m4`  | `4,5`       | 2     | 1                    | 2            | 4 GiB | One thread of each core. 12 and 13 stay idle. |
| `c2m1`  | `4-5,12-13` | 2     | 2                    | 4            | 1 GiB | The RAM at a fixed CPU size.                  |
| `c1m1`  | `4,12`      | 1     | 2                    | 2            | 1 GiB | The selected pair: the capacity reference.    |

- **4 cores are open.** They need a wider reservation, and it has no approval.
- **RAM:** only the first experiment, with fixed PostgreSQL settings (`shared_buffers` 128 MB). The
  added memory is page cache. The harness cannot change the settings, so profile-tuned settings are
  open.

### Runs and order

One run at a time, with sds-01 alone, all from one commit and one cache volume (`--cache profiles`),
so each profile has the same seeds.

| Stage | Run                                                                                                                                               | Order                                                     | Runs | Time of one run |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---- | --------------- |
| S     | `quick` on `c1m4`. It builds the seeds, so its values do not count.                                                                               | first                                                     | 1    | 15 minutes      |
| K     | Closed loop, `append-independent` and `lifecycle-independent`, 1, 4, 8 and 16 writers, windows of 15 s.                                           | the 6 profiles in the order of the table, then in reverse | 12   | 3 minutes       |
| O     | Open-loop pilot, `lifecycle-independent`, 16 writers, a hold of 120 s at `0.5K` and one at `1.2K`, each after a warm-up of 60 s, with no control. | the order of the table                                    | 6    | 8 minutes       |
| Q     | `quick`: each workload below 10,000,000 rows, one time, 1 and 4 writers, windows of 5 s.                                                          | the order of the table                                    | 6    | 11 minutes      |

- **Total:** about 2.8 hours, serial. S, K and O take about 1.7 hours and are one cycle. Q takes
  about 1.1 hours and is a second cycle (SOP 0020, "Limits").
- **Source of the times:** the 82 `quick` cells of `main-2026-12-26` took 552 s, and the `quick`
  seeds of its pilot 242 s. `cap21-p1-c5` took 164 s for 10 cells of 15 s. `cap21-p3-c5` took 6.5
  minutes for 2 holds of 120 s. Each time has 1 minute more for the adapter. All sources are from
  `4,12` with 1 GiB.
- **`K` of a profile:** the highest rate of `lifecycle-independent` over the writer counts, each the
  mean of the two K runs. The rates of O are `0.5K` and `1.2K`, rounded to an integer.
- **Contention apart:** K and O have independent aggregates and groups. In Q, `append-distinct` and
  `publish-distinct-groups` are independent. `append-shared` and the workloads with one group
  (`publish-single-group`, `publish-history-*`, `lifecycle-history-*`) are contention workloads.

### Commands

Run them in bash, in the main tree after the merge of this change: the adapter reads the options
from `qa/capacity-core.js` of that tree, and before the merge it refuses `--pilot`.

```sh
order="c1m4 c2m4 c3m4 t2m4 c2m1 c1m1"
back="c1m1 c2m1 t2m4 c3m4 c2m4 c1m4"
declare -A cpus=([c1m4]=4,12 [c2m4]=4-5,12-13 [c3m4]=4-6,12-14 [t2m4]=4,5 [c2m1]=4-5,12-13 [c1m1]=4,12)
declare -A ram=([c1m4]=4 [c2m4]=4 [c3m4]=4 [t2m4]=4 [c2m1]=1 [c1m1]=1)
reports=.agents/benchmarks/capacity
run() { # run <stage> <profile> <options>
  local name=profile-$1-$2 profile=$2; shift 2
  node .agents/qa/swarm.js bench "$name" --profile quick "$@" --memory "${ram[$profile]}" \
    --cpuset "${cpus[$profile]}" --runner-cpuset 7,15 --cgroup-parent bench.slice --cache profiles
}
closed="--only append-independent,lifecycle-independent --writers 1,4,8,16 --seconds 15"

# S
run s c1m4
# K
for p in $order; do run k1 $p $closed || break; done
for p in $back; do run k2 $p $closed || break; done
# O
rates() { # the two rates of a profile, from its two K reports
  jq -rs '[.[].curves[] | select(.workload == "lifecycle-independent").points[]] | group_by(.writers)
    | map(map(.median_committed_events_per_second) | add / length) | max
    | "\(. * 0.5 | round),\(. * 1.2 | round)"' "$reports/profile-k1-$1.json" "$reports/profile-k2-$1.json"
}
for p in $order; do
  run o $p --only lifecycle-independent --writers 16 --rates "$(rates $p)" --warm-seconds 60 \
    --hold-seconds 120 --pilot || break
done
# Q
for p in $order; do run q $p || break; done

# The comparisons, for k1, k2 and q
compare() { make bench-compare MODE=profile VARY=$1 REFERENCE=$reports/$2.json REPORT=$reports/$3.json; }
for s in k1 k2 q; do
  compare logical_cpus,cores profile-$s-c1m4 profile-$s-c2m4
  compare logical_cpus,cores profile-$s-c1m4 profile-$s-c3m4
  compare cores profile-$s-c1m4 profile-$s-t2m4
  compare logical_cpus profile-$s-t2m4 profile-$s-c2m4
  compare memory_bytes profile-$s-c2m4 profile-$s-c2m1
  compare memory_bytes profile-$s-c1m4 profile-$s-c1m1
done
```

### Validity

- **V1, environment.** Exit 0, status `complete`, no `environment.problems`, the label `reserved` at
  the start and the end, and the generator on `7,15` with the label `reserved`.
- **V2, profile.** `environment.allocation` has the CPU list, the logical CPUs and the cores of the
  table, and no quota. `memory_max` is the RAM of the table.
- **V3, same work.** The runs have the same commit, seed version and image ID.
  `cache.templates_built` is empty in Q.
- **V4, alone.** The receipt has the label `alone`, and the neighbor CPU share is at most 0.05
  (RFC 0061, R5).
- **V5, heat.** More than 5 package throttle events for each minute give the mark `hot`. The run
  stays valid, but its rates are lower bounds, and its CPU times and latencies are upper bounds.
- **V6, cells.** The flags of a cell make its metrics not valid (SOP 0006, step 6). An O hold with a
  flag is not used. `drain_abandoned` is permitted at `1.2K`, because it shows the overload.
- **V7, repeat.** The two K runs of a profile must give rates at the writer count of `K` that differ
  by at most 10 % (the known spread between runs, SOP 0006). If not, that profile has no scaling
  factor.

### Reading

- **Limit of a K cell:** the database at 90 % of its logical CPUs or more, the generator with a
  generator flag, else not known. When the limit at `K` is not the database, `K` is an observed
  rate, and the 16 writers can be the limit. The hold at `1.2K` then shows if the database accepts
  more.
- **Cores:** the factor is `K` of the profile divided by `K` of `c1m4`. Give the same factor for
  `append-independent`.
- **Threads:** `t2m4` against `c1m4` compares two cores with one core, at 2 logical CPUs each.
  `c2m4` against `t2m4` gives the gain of the second threads.
- **RAM:** `c2m1` against `c2m4`, and `c1m1` against `c1m4`. Give the limit events, the reclaim, the
  refaults, the memory and I/O pressure and the cgroup I/O of the two runs with each difference.
- **A difference in K** counts only when each of the two runs of one profile is on the same side of
  each run of the other, and the means differ by more than 10 %. **A difference in Q** is one
  sample, so it is only a lead: name a cell when it differs by more than 25 %.
- **Frequency:** work on another core changes the frequency of the package, and with it the CPU time
  (RFC 0072, "Levels of job-interval"). More busy cores can lower the turbo, and an idle package is
  slow for rare work. So give `environment.span.mean_frequency_khz` of each run. When two runs
  differ by more than 5 %, compare the CPU time multiplied by the frequency, not the CPU time alone.
  The report has one mean for a run, not for a cell, so this is an approximation. Do not compare the
  CPU time of the cells with 1 writer or of the holds at `0.5K` between profiles as a cost of the
  code.

| Result                                            | It says                                                                                 | It cannot say                                                                                                 |
| ------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A factor of the cores, with the database as limit | How the closed-loop rate of independent work changes with the cores of this host.       | The capacity of a machine or a cloud instance with that number of cores, or a factor for 4 cores.             |
| The four rates of a hold (`0.5K`, `1.2K`)         | What the database does at that offered rate for 120 s, and what limits it.              | A sustainable rate: a hold is shorter than 600 s, and no criterion applies.                                   |
| A contention cell with no gain on more cores      | The lock, and not the CPU, can be the limit of that workload.                           | The cause, without the waits.                                                                                 |
| No difference between 1 and 4 GiB                 | These data sizes (at most about 0.8 GB for each database) do not show the memory limit. | That 1 GiB is sufficient for a larger history.                                                                |
| A difference between 1 and 4 GiB                  | The limited memory costs time at these sizes, when the I/O and the pressure agree.      | That each read was from the disk. A page of an earlier run can be in the host cache and not count (RFC 0071). |

The report has the PostgreSQL buffers of the list reads only, and `anon` for all processes together,
not the plv8 memory of each process. `pg_stat_io` is not in it. A RAM result that needs them is work
of the larger stage.

### Stop rule

1. Examine V1 to V6 after each stage. A run that fails V1 to V4 gets one new run, with `r` after its
   stage (`run k1r c2m4 $closed`). The first report stays, and the new one takes its place in the
   calculations. When the new run also fails, stop the matrix, and record the cause.
2. An OOM kill, or a `generator_limited` cell at `K`, stops the runs of that profile, with no
   new run. The other profiles continue.
3. Stop a cycle at 2 hours of process time (SOP 0020), and give the runs that are not done.
4. Do not change a rule, a rate rule or a limit after the first run. Do not add a profile.

### Outcome of the pilot

The matrix works when each profile has its valid K, O and Q reports. The record gives, for each
profile: the four rates of the holds, the limit of each run, the effective limits, the frequency and
the measured time. It then proposes the larger stage to the developer, by these rules:

- **Cores:** keep only the profiles whose factor differs from that of the smaller one by the rule of
  K.
- **RAM:** add the history workloads of 10,000,000 rows (6.2 to 6.8 GB each, larger than each RAM
  size), and the profile-tuned settings when the limit is the memory.
- **Sustainable rate:** for each profile that the developer selects, a full pilot of this RFC (holds
  of 600 s, quiet controls, S1 to S4), then committed values for that profile.
- **4 cores:** only with the approval of a wider reservation.

A profile with a CPU quota needs a change first: `limitOf` divides by the logical CPUs, not by the
quota.

### Results of the pilot matrix (2026-12-27)

All 25 runs of S, K, O and Q are done, from commit `bfa5c6b`, with one image and one cache volume,
and no run was made again. **The matrix works: each profile has its valid K, O and Q reports.** The
reports are `profile-<stage>-<profile>` in `.agents/benchmarks/capacity/`.

**Validity.** V1 to V4 pass for each run: `complete`, no environment problem, `alone`, the CPU list,
the cores and the RAM of the table, no quota, and no neighbor CPU time. V7 passes: the two K runs
differ by at most 1 % at the writer count of `K`. By V5, each run of `c2m4`, `c3m4` and `c2m1`, and
the Q runs of `t2m4`, `c1m4` and `c1m1`, are `hot`: 22 to 270 package throttle events each minute for
the 2 and 3 cores with two threads, 34 for `t2m4`, and 6 to 7 for one core. **So the rates of the
larger profiles are lower bounds.** No O hold has a flag.

**K, events each second.** Each value is the mean of the two K runs. Lifecycle is the `K` of the
method. Append is the highest rate of `append-independent`, at 16 writers (8 writers for one core).

| Profile | Lifecycle (writers) | Factor | Append | Factor | CPU at `K` | Frequency of the runs |
| ------- | ------------------- | ------ | ------ | ------ | ---------- | --------------------- |
| `c1m4`  | 476 (4)             | 1.00   | 4,195  | 1.00   | 86 %       | 4.80 GHz              |
| `c2m4`  | 827 (4)             | 1.74   | 7,404  | 1.76   | 73 %       | 4.60 to 4.66 GHz      |
| `c3m4`  | 1,090 (16)          | 2.29   | 9,768  | 2.33   | 77 %       | 4.41 GHz              |
| `t2m4`  | 589 (8)             | 1.24   | 5,362  | 1.28   | 83 %       | 4.61 GHz              |
| `c2m1`  | 827 (4)             | 1.74   | 7,410  | 1.77   | 73 %       | 4.60 to 4.65 GHz      |
| `c1m1`  | 476 (4)             | 1.00   | 4,193  | 1.00   | 87 %       | 4.80 GHz              |

- **Limit at `K`: not known** by the rule of 90 %, in each profile. No generator flag.
- **Cores:** each larger profile differs from the smaller one by the rule of K. A second core gives
  0.74 of the first one, and a third 0.55. The lower frequency is a part of that loss (8 % from one
  core to three).
- **Threads:** the second threads of two cores give 1.40 times the rate (`c2m4` against `t2m4`). Two
  cores with one thread each give 1.24 times one core with two threads.
- **RAM: no difference.** `K` is the same for 1 and 4 GiB, with no limit event in K. In Q, no valid
  cell with a stable control differs by more than 25 %, but for the leads below.

**O, the four rates of each hold,** in events each second: commits / assignments / notifications /
finalizations.

| Profile | `0.5K`    | Finalization p99 | `1.2K`                         | Limit at `1.2K`        |
| ------- | --------- | ---------------- | ------------------------------ | ---------------------- |
| `c1m4`  | 238, each | 14.6 ms          | 571: 531 / 273 / 273 / 273     | database (96 %)        |
| `c2m4`  | 413, each | 11.9 ms          | 992: 932 / 487 / 487 / 487     | database (90 %)        |
| `c3m4`  | 545, each | 12.5 ms          | 1,308: 1,265 / 658 / 658 / 658 | connections or storage |
| `t2m4`  | 294, each | 13.5 ms          | 707: 705 / 370 / 370 / 370     | database (94 %)        |
| `c2m1`  | 413, each | 12.3 ms          | 992: 943 / 493 / 493 / 493     | database (91 %)        |
| `c1m1`  | 238, each | 14.0 ms          | 572: 530 / 272 / 272 / 272     | database (96 %)        |

- At `0.5K`, each profile finalizes each event, with no growth of the backlog.
- **At `1.2K`, each profile finalizes only 0.57 to 0.63 of its own `K`.** The commits take the time,
  so the backlog grows. More cores or more RAM do not change this. The pilot found it on one core
  before. The backpressure of RFC 0069 is the answer of the system to it.
- `c3m4` used 86 % of its CPUs at `1.2K`, so the CPU is not proved to be its limit.

**Leads from Q** (one sample for each cell, windows of 5 s, so no verdict):

- **One group with 4 writers gets no gain from more cores.** The cells with one group
  (`publish-single-group`, `publish-history-*`, `publish-patterns-*`) are at 0.92 to 0.99 of one core
  with 2 cores, and at 0.74 to 0.88 with 3 cores. `publish-distinct-groups` gains 1.67 and 2.20.
  A lock of the group can be the cause. No wait was examined.
- **One writer with a lifecycle is slower on 2 and 3 cores** (`lifecycle-history-*`: 0.54 to 0.65 of
  one core). K shows the same: 296 on `c1m4`, 230 and 204 on `c2m4`, 199 and 186 on `c3m4`. The
  frequency and the wake of an idle core are possible causes. The method does not judge these cells.
- `append-shared` with 4 writers is 1,823 with 4 GiB and 1,485 with 1 GiB on two cores.
  `c3m4` with 4 GiB has 1,466, so the cell changes between runs, and it is no evidence for the RAM.
- `lifecycle-history-100000` with one writer is 175 and 259 on `c2m4` and `c2m1`: again the cell with
  one writer, faster with less RAM.

**Measured time:** S 13 minutes, a K run 2.4, an O run 6.5, a Q run 9. The complete matrix took 3.1
hours, with the wait for the load of the host between the runs.

**Decided (the developer, 2026-12-27):** points 1 to 3 are accepted. Point 4 is replaced: the solution
is a foundation for many projects, so there is no size of a real deployment. RFC 0075 defines
resource profiles.

**Proposal for the larger stage, for the developer:**

1. **Cores:** keep 1, 2 and 3 cores. Each one gives a clear step.
2. **RAM:** no more runs with small data. The publication with 10,000,000 rows is also equally fit
   with 1 and 4 GiB (RFC 0071, set H). Only the lists with that history are open.
3. **4 cores:** drop it on this host. The factors fall with each core, the host is hot from 2 cores,
   and a wider reservation takes cores from the other work of sds-01.
4. **Sustainable rate:** one full pilot, for the profile that is nearest to a real deployment, when
   that size is known. Do not make one for each profile.

### Not verified

- The cause of each lead of Q, and of the lower gain of the third core.
- The effect of the heat: no run had more cooling or a fixed frequency.
- The profile-tuned PostgreSQL settings, and a profile with a CPU quota.

## What stays open

- The resource profiles and the profile-tuned PostgreSQL settings (RFC 0075, backlog item
  `system-requirement-profiles`).
- Why B uses 8 % more CPU for each event in a steady hold at 284/s than the second hold of A
  (backlog item `queue-plan-steady-cost`).
- The compare of reports from different profiles (issue #14) is a separate topic.
