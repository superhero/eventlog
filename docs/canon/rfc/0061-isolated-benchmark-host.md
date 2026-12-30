# RFC 0061: Isolated benchmark host

2026-12-12 to 2026-12-16 · Developer and Claude Code · Outcome: accepted (2026-12-16). SOP 0019,
ADR A09, a reservation for each session, and levels 0 and 2 for each benchmark target.

## Job

The developer asked for a review of how the benchmarks run, how the procedure is documented,
and what must change until a benchmark runs isolated from other work on its host.

In this RFC, **reserved CPUs** are CPUs that only the benchmark can use. That is not the
"isolated result" of ADR A09, which is the result of one step alone.

## How a benchmark runs today

- SOP 0006 gives the `make` targets. Since 2026-12-11 each measured run goes through the
  swarm adapter of the workstation (machine-local, git-ignored) to sds-01 (Intel i7-11700KF,
  8 cores, 16 threads). The adapter sends a clone of HEAD, checks the host load, and starts
  a runner with the Docker socket of the host.
- The runner starts the database as a second container, with a CPU quota of 0.5 and 1 GiB.
  `CPU=<n>` changes the quota in `make bench-micro`.
- The designs alternate in rounds in one session, and a control (a copy of the reference
  design) is valid from 0.98 to 1.02. Each step has its own calibration.
- A report records the host, the load at its start and its end, and for some steps the quota
  pause of the database container.

## Findings

### The documents and the practice differ

| #   | Document                                                                              | Practice                                                                                                         |
| --- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| D1  | SOP 0006 has no rule for the host, other than "run a step alone, with no other load". | The host rules are in the method sections of RFC 0035, 0053, 0055, 0056, 0057 and 0058, and they differ.         |
| D2  | Documents show only `make` commands (ADR A04, SOP 0007).                              | RFC 0053, 0056 and 0057 give commands of the adapter. The adapter runs the npm script, not the target.           |
| D3  | The load gate is 1.0 in the adapter, and 8 in most RFCs.                              | Runs used 1, 8 and 16. RFC 0057 records one deviation.                                                           |
| D4  | RFC 0035, 0055 and 0058: the other services give sds-01 "a steady load of 5 to 10".   | The load was below 1.4 at most starts (RFC 0035, note of 2026-12-11). Most of the load in a run is from the run. |
| D5  | `make bench` gives the database no swap and a PID limit.                              | `make bench-micro` and `make bench-latency` do not. Their database can swap, and one did in a run.               |
| D6  | SOP 0006: `CPU=<n>` is "not used in a run yet".                                       | `CPU=4` and `CPU=8` are the method of RFC 0053 and of run c of RFC 0057.                                         |
| D7  | ADR A09: designs are compared "under the same conditions".                            | No record proves the conditions of a run. The load at the start and the end is the only record.                  |

### Causes of invalid runs, ranked

Controls in range, read from the reports of 2026-12-11 and 2026-12-12 on sds-01 for this
review. The tables of each RFC stay the record of its runs.

| Step                 | Quota | Round        | Load at start | Controls in range             |
| -------------------- | ----- | ------------ | ------------- | ----------------------------- |
| `dead-letter-sort`   | 0.5   | below 500 ms | 2.6           | 3 of 8                        |
| `dead-letter-sort`   | 4, 8  | about 1 s    | 1.1 to 5.9    | 32 of 32, each 0.991 to 1.003 |
| `event-id-reads`     | 0.5   | about 5 ms   | 0.8 to 1.1    | 9 of 32                       |
| `event-id-reads`     | 0.5   | about 2 s    | 5.9           | 7 of 8                        |
| `attempt-checkpoint` | 0.5   | about 5 s    | 1.3 to 1.8    | 2 of 6                        |
| `attempt-checkpoint` | 4     | about 1 s    | 0.6           | 3 of 3, p25–p75 0.96 to 1.04  |

1. **The CPU quota with short rounds.** The quota gives 50 ms of CPU in each period of
   100 ms, so a call ends in a whole number of periods (RFC 0035, run 3). Without the quota
   pause, each read control is in range, also at a load of 5.9 and with no reserved CPU.
   Rounds of 2 s at 0.5 CPU also put the control median in range (7 of 8), but each round
   has a quota pause, and the p25–p75 of a control stays as wide as 0.88 to 1.14. Without
   the quota it is 0.98 to 1.01 or less. So the quota also limits what a valid run can show.
   Smoke 2 and smoke 3 of RFC 0053 changed the calls and the quota together, so a bridge run
   must divide the two (see "Later: which level gives the gain").
2. **Harness defects.** A single warm-up call that set the number of calls, 3 to 5 rounds, a
   smoke that did not end, a run with no report at its timeout (RFC 0035, 0053, 0056, 0058).
3. **Load from the benchmark.** The database container has a health check each 250 ms for
   its whole life, from the container library. Each check takes 40 ms and starts three
   processes in the database container, 3.4 times each second. It is the cause of the idle
   12 % of one core (RFC 0058): in the session of 2026-12-12, a paused container with no
   health check used 0.12 % ("Session of 2026-12-12: outcome"). Parallel workers,
   autovacuum and the pg_cron jobs also use the quota.
4. **Memory and disk.** A database container of a micro run was at its 1 GiB, had swapped,
   and waited for I/O for 17 % of its life. A log of 10 million events does not fit in
   1 GiB, so those times can include disk reads of the host. A memory limit event alone does
   not prove disk reads (correction of 2026-12-16, issue #16). The write step keeps a wide
   spread without the quota.
5. **The order of the designs.** Solved by the balanced order (RFC 0057, run d).
6. **Other work on the host.** The two Docker daemons of sds-01 use about 0.75 of a core
   each, also with no benchmark container (samples of 70 s in a run and 45 s between two
   runs, 2026-12-12). The cause is not known. The 1-minute load was 0.4 one minute later, so
   the load does not show this work, and the load gate cannot see it. No effect is found in
   the ratio steps: controls were in range at a load of 7.0, and out of range at 0.8. The
   capacity runs have absolute timeouts, and they had false timeouts under load (RFC 0033,
   on the earlier host). A second sample of 40 s in a run gave the same 0.77 and 0.76 of a
   core. There are no peaks each minute. On 2026-12-12 at 18:04 the 1-minute load was 8.2
   with no benchmark container and 10 % of the CPUs busy. Three minutes later it was 0.75.
   So the load is not a measure of the CPU use of this host.
7. **CPU frequency and temperature.** On 2026-12-12 the package of sds-01 was at 67 to
   85 °C, and its thermal throttle count rose by 252 in 30 minutes, at a load of 1 to 4.
   All 16 CPUs had one frequency in each sample. No run recorded these values, so their
   effect on a run is not known. The two threads of a core and moves between CPUs: no
   evidence.
   In the session of 2026-12-12 the thermal counters did not change: see the outcome.

So reserved CPUs alone do not make a run valid. The method changes come first.

## Proposal

### Levels

| Level       | Who                          | What                                                                                                                                                                             |
| ----------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Method   | The repo. No host change.    | No quota in a step comparison. Rounds of 1 s or more. The health check stops after the start. No swap. Each run records its environment, and `due-drain` each repeat.            |
| 1. Pinned   | The repo and the adapter.    | `CPUSET` gives the database whole cores. The runner has another core. Other work can still use those CPUs, and the database cannot move away from it. The record shows how much. |
| 2. Reserved | The developer, as root once. | A systemd slice for the benchmarks, and all other work on the other CPUs. For one session, with `--runtime`. A permanent setting is a later decision.                            |
| 3. Tuned    | The developer, each session. | Governor, turbo, transparent huge pages, kernel work queues, IRQs and deep idle states. Only when the calibration at level 2 shows a cause that they stop.                       |

On sds-01: cores 0 to 3 for all other work, cores 4 to 6 for the database (one thread of
each, the second threads stay empty), core 7 for the runner.

Why level 2 uses slices:

- Each container is a unit of the system slice, not of the Docker service. A CPU list on the
  Docker service moves only the daemon. A CPU list on the system slice moves each service,
  each container and the daemons at once.
- The benchmark containers must then be in another slice. Docker sets the slice only when it
  creates a container, and a swarm service cannot set it. So the runner of a benchmark is a
  plain container (later), and the harness sets the slice of the database container.

Rejected:

| Measure                                                  | Why not                                                                                                                                                        |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A CPU list on each other container before each run       | A container that starts again loses it, and a crash leaves it. Many changes to other projects.                                                                 |
| Kernel parameters that isolate CPUs                      | A reboot. The kernel documentation marks `isolcpus` as deprecated in favor of cpusets, and `nohz_full` needs one task on each CPU.                             |
| A cpuset partition (`CPUSetPartition=root`, systemd 261) | It changes only the benchmark slice. But the Docker daemon reads the CPUs of the host one time, and refuses the CPU list after its restart. Not tested. Later. |
| The second threads off for the whole host                | Level 2 keeps the second threads of the database cores empty.                                                                                                  |
| Database files in memory                                 | They count in the 1 GiB of the container, and a write step then measures no write.                                                                             |
| Drop the page cache, explicit huge pages, an own disk    | Root, or hardware that the host does not have, with no evidence of a gain.                                                                                     |
| Root for the adapter                                     | A run must not change the host. The Docker group is used only for the containers of this project.                                                              |

### Session of 2026-12-12: rules set before the acceptance runs

**State of the host.** `bench.slice` has the CPUs 4-7,12-15. `system.slice`, `user.slice` and
`init.scope` have 0-3,8-11. The setting is for one session (`--runtime`). The commands and
their restore are in "Host commands".

**Target state of a run.** `CPUSET=4-6 CGROUP_PARENT=bench.slice`: one thread of each of
three cores, no CPU quota, 1 GiB, no swap, no health check after the start.

**Acceptance runs.** Not evidence for a design. In this order, through the adapter:

| Run | Step                                            | Expected minutes |
| --- | ----------------------------------------------- | ---------------- |
| 1   | `job-interval`                                  | 14               |
| 2   | `attempt-checkpoint` (also smoke 3 of RFC 0057) | 10 to 31         |
| 3   | `dead-letter-sort`, `SIZES=1`                   | 57               |

**Rules.**

1. A run counts only when its record shows a correct configuration: the CPU list in effect
   is the list asked at the start and the end, the swap limit is 0, there is no quota pause,
   and `system.slice` has only the CPUs 0-3,8-11. If one is wrong, correct the cause and run
   that step one more time.
2. The target state is accepted when each control of the three steps is in the range that
   SOP 0006 or the RFC of the step gives. No range changes.
3. If a control is out of range with a correct configuration, that step runs one more time
   in the second state: `CPUSET=4-7,12-15 CPU=8 CGROUP_PARENT=bench.slice`. This is the
   nearest state to the runs that had valid controls (a quota of 4 or 8 on 16 CPUs).
4. The runs of the night use the target state when rule 2 is met. If not, they use the
   second state, and the control of each run decides if it is valid. A run that the RFC
   of its step binds to a state (RFC 0057, run c) keeps that state.
5. Each acceptance run gets a row below, also a run that is not valid.

**What a run of the night records.** The `environment` block of its report and the host
snapshots of its receipt. A run whose database had a new memory limit event is marked.
(Correction of 2026-12-16, issue #16: the mark does not show that the times are disk times.
See the outcome, point 6.)

**Not in this session.** `make bench` and `make bench-latency` have no CPU list yet. No
capacity or latency run uses reserved CPUs.

| Run | Report                                                       | State  | Controls                                                              | Configuration                 | Result |
| --- | ------------------------------------------------------------ | ------ | --------------------------------------------------------------------- | ----------------------------- | ------ |
| 1   | `micro/isolation-accept-job-interval.json`, `14acc38`        | target | control share -0.001 % of one core (p25–p75 -0.013 % to 0.005 %)      | correct                       | valid  |
| 2   | `micro/attempt-checkpoint-2026-12-12-smoke3.json`, `14acc38` | target | part a 0.998 (p25–p75 0.981–1.014), part b 1.007, `none` round 1.30 s | correct; memory limit reached | valid  |
| 3   | `micro/isolation-accept-dead-letter-sort.json`, `14acc38`    | target | 8 of 8, each 0.999 to 1.006; no throttled round                       | correct; memory limit reached | valid  |

**Result (2026-12-12).** Each control is in range, so the target state is accepted (rule 2).
In each receipt, `system.slice` has the CPUs 0-3,8-11 before and after the run, the CPU list
in effect is 4-6 at the start and the end, the swap limit is 0, and there is no quota pause.
The database of runs 2 and 3 reached its memory limit of 1 GiB, so the two runs have the
mark. The mark is too wide (see the outcome): these databases waited for I/O for 0.15 % and
0.17 % of the run.

### Session of 2026-12-12: outcome

**Runs.** 28 runs through the adapter, from 18:34 to 23:55 (CET): 2 smokes, the 3
acceptance runs, run c of RFC 0057, and 22 runs of the drain of RFC 0035 (smoke 3, 10
diagnostic runs, smoke 4 and 10 measured runs). The first smoke ran before the reservation,
and the other 27 runs with it. The load gate refused no run, and no run used the second
state.

**Reservation and restore.** The four `set-property` lines ran at about 18:35, between the
two smokes, with no benchmark container on the host. Each receipt of the 27 runs shows
`system.slice`, `user.slice` and `init.scope` on 0-3,8-11 and `bench.slice` on 4-7,12-15,
before and after the run. The restore ran at about 23:57. After it, the root, the three
units and `bench.slice` show 0-15, and a new container sees the CPUs 0-15. Three drop-in
directories with `AllowedCPUs=0-15` stay in `/run/systemd/system.control/` until the next
reboot of sds-01. That list is all CPUs, so it has no effect.

**The record of the runs.**

| Record                                       | Result                                                                                                                 |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| CPU list in effect, quota, swap limit        | `4-6` at the start and the end, no quota, 0, in all 28 runs. No problem in a report.                                   |
| Other work on the CPUs 4-6                   | Busy time less the CPU time of the database: 0.9 to 57 s in a run. With a busy database: 0.2 to 2.0 % of its CPU time. |
| Second threads 12-14, and CPUs 7 and 15      | Busy for less than 0.8 s in each run.                                                                                  |
| CPUs 0-3,8-11 (all other work)               | 1.40 to 1.44 cores busy in each run.                                                                                   |
| Thermal throttle counters                    | No change from 14:05 to the end: no event in the session.                                                              |
| Package temperature                          | 45 to 87 °C in the samples.                                                                                            |
| Frequency of the CPUs 4-6                    | 384 samples in the drain runs: 48 at 800 MHz (the CPU was idle), the others 4.9 GHz as a median.                       |
| CPU pressure of the host ("some", 5 minutes) | 1.7 % before the reservation, 3.0 to 7.2 % with it.                                                                    |
| Memory limit events of the database          | In 25 of the 28 runs.                                                                                                  |

- "Other work" also counts kernel work for the database that its cgroup does not count.
- The thermal counters rose by 319 from 13:31 to 14:05 on the same day. Run b of RFC 0053,
  with a quota of 8 CPUs, ran until 13:48, and the preparation of the next run followed.
  The samples do not divide the two. With three database CPUs, turbo on, the counters did
  not rise in 5 hours. So this session gives no reason to turn turbo off (question M7).
- A frequency sample at the edge of a run shows 800 MHz when the CPU is idle at that moment.
  So the record does not give the frequency in the measured span. That is work for later.
- In the `job-interval` run the database was idle, and the host had 41.9 s of CPU stall in
  832 s. That is the cost of the reservation for all other work, which has 8 of 16 threads.

**What the session shows.**

1. The target state gave valid controls for one read step, one write step and one CPU share
   step, and for run c of RFC 0057.
2. Against the runs of before, in the same steps:

   | Step, measure                                   | Before                                                     | In the target state                        |
   | ----------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------ |
   | `attempt-checkpoint`, control p25–p75 of part a | 0.976–1.063 and 0.948–1.021 (0.5 CPU); 0.96–1.04 (quota 4) | 0.981–1.014 (smoke 3), 0.979–1.024 (run c) |
   | `job-interval`, control share p25–p75           | -0.089 % to 0.021 % (0.5 CPU)                              | -0.013 % to 0.005 %                        |
   | `job-interval`, paused share                    | 12.28 % of one core                                        | 0.12 %                                     |
   | `dead-letter-sort`, 8 control medians           | 0.991 to 1.003 (quota 4 and 8)                             | 0.999 to 1.006                             |

   The read step shows no gain, as "What decides each level" expected. The write step and
   the CPU share step have a narrower control.
3. Three things changed together: no quota, no health check, and reserved CPUs. So the
   session does not say which one gave the gain. "Later: which level gives the gain" stays
   the way to find that.
4. Reserved CPUs do not make a run valid. Smoke 3 of the drain and 10 diagnostic runs
   failed their limits in the target state, with no environment problem and less than 2 %
   of other work on the database CPUs. The cause was in the workload: the statistics of
   small tables (RFC 0035, method change 12). The record let the reader exclude the host:
   the time is measured in the database, and the cgroup gives the CPU of the database.
5. A run with no quota is short. The 10 measured drain runs took 152 minutes together. The
   estimate for part A alone at 0.5 CPU was 4.6 to 6 hours. A drain of 1000x10 took 8.3 to
   9.6 s at 0.5 CPU (smoke 2) and 1.44 to 1.48 s in the target state (smoke 4, run a1),
   after method changes 10 to 12. So the quota, the health check and the rows of earlier
   groups gave a factor of about 6 together. This is a part of the answer to "Why the times
   on sds-01 are about 5 times the times of the earlier host".
6. The mark "memory limit reached" does not show a run whose times are disk times:

   | Run                                  | Limit events | File refaults | I/O stall of the database |
   | ------------------------------------ | ------------ | ------------- | ------------------------- |
   | `job-interval` (acceptance)          | 0            | 0             | 0.1 s of 832 s            |
   | `attempt-checkpoint`, run c          | 2,599        | 63,376        | 0.8 s of 524 s (0.15 %)   |
   | `dead-letter-sort` (acceptance)      | 2,977        | 107,038       | 5.8 s of 3,429 s (0.17 %) |
   | `due-drain` a1 (1,000 rows)          | 737          | 299           | 9.6 s of 130 s (7.4 %)    |
   | `due-drain` a3 (100,000 rows, k 100) | 41,477       | 1,110,181     | 23.1 s of 689 s (3.4 %)   |
   | `due-drain` a7 (1,000,000 rows)      | 106,283      | 3,882,491     | 23.3 s of 189 s (12.3 %)  |

   A limit event comes each time the page cache of the container is full, also from the
   files of the write-ahead log. Run a1 has the highest I/O stall of the small runs with
   almost no refault: there the stall is the wait for the commit of each step. A rule for
   the mark must use the I/O stall and the refaults, and it must be set before the next run.

7. The idle CPU of a database container is the health check of the container library. A
   paused container used 12.28 % of one core with the health check (`job-interval`, run a
   of RFC 0058) and 0.12 % with no health check (the acceptance run of this session). The
   0.12 % includes the two reads of the CPU counter in each window. The health check is a
   part of the test container, not of PostgreSQL, so an RDS instance does not have this
   cost. Not measured: the CPU of each process in an idle container.

**The load of the host is not a measure of its CPU use.** With no benchmark and no runner
on the host, the 1-minute load was sampled each 30 s from 18:13 to 18:30: it was 0.00 to
0.08 until 18:24, 4.32 at 18:25:44, 11.46 at 18:27:14, and 6.55 at 18:29:44. Of the 28 gate
loads of the session, 22 are from 0.07 to 2.80. The other 6 are near a cycle of 25 minutes
and 1 second from 18:27:14:

| Time (CET)        | 1-minute load | 5-minute load | Minutes from the cycle |
| ----------------- | ------------- | ------------- | ---------------------- |
| 18:04:00 (sample) | 8.21          | 5.90          | +1.8                   |
| 18:27:14 (sample) | 11.46         | 4.21          | 0                      |
| 18:50:48          | 4.27          | 1.32          | -1.4                   |
| 20:06:35          | 7.14          | 3.15          | -0.7                   |
| 20:36:25          | 4.96          | 5.58          | +4.1                   |
| 21:26:30          | 6.16          | 5.90          | +4.2                   |
| 22:36:30          | 7.08          | 2.69          | -0.9                   |
| 23:05:07          | 7.52          | 5.85          | +2.7                   |

At 18:04 the CPUs were 10 % busy. The period is 300 load samples of the kernel (5 s and one
tick at 300 Hz), which fits work that runs each second. The cause is not proven. The load
gate at 8 refused no run in this session, but it can refuse a start for about 3 minutes in
each 25 minutes.

**What stays open.** The list of 2026-12-12. Each item gives its state on 2026-12-16, or on
the date that it names:

- `make bench` and `make bench-latency` on reserved CPUs: done (item 17, 2026-12-23). Done: the CPU
  list (M8), the smokes S1 and S2, and the generator on its own pair (`--runner-cpuset`, R3). The
  capacity reference of main is in report format 2, class A (`capacity/main-2026-12-23.json`,
  "Capacity reference R"). Correction (2026-12-23): that reference measured the reseeded cells with
  lost statistics, and it is replaced ("Capacity reference R replaced"). The reference is now
  `capacity/main-2026-12-23b.json`, class A ("Pilot P and capacity reference R, at the seeds of
  item 9"). Decided on
  2026-12-24 (M21): the harness computes the class of a latency result and measures the disk
  ("Session of 2026-12-24: decision of M21, the disk of a latency result"). The latency smoke can
  still fail while a WAL flush stalls. Its report then says so. No cell
  of the reference `main-2026-12-26` is `generator_limited` ("Generator work of a list read").
- A permanent reservation (M12): no, a reservation for each session. Open: the install of the
  service of `qa/host/`. The facts for the decision: all other work then has 8 of 16
  threads, the CPU stall of the host was 3 to 7 % against 1.7 %, and a session needs root
  two times.
- The memory limit of 1 GiB: the mark has a narrow meaning (M20). The capacity reference
  keeps 1 GiB (RFC 0071, 2026-12-22). Open: a cell of 10,000,000 rows, and the batch control
  of the `aggregates` step at 4 GiB.
- Which change gave the gain (the ladder): only when it changes a decision (M2).
- A start gate from the busy share of the reserved CPUs: done, with a limit of 5 %.
- The frequency and the thermal counters in the measured span: done (RFC 0072,
  2026-12-23). `environment.span` gives them from the start to the end of each run, with the
  other work on the run cores as a computed difference. The other records in a run have no
  span counters, so their windows have no frequency (RFC 0072, rule 11).
- A read of the `exec` events of Docker in a whole run, as the direct proof that no health
  check runs: open. A read of 30 s during smoke 1 showed no `exec` start of the database
  container. The container record shows the health check `NONE` in each run.
- The SOP of the procedure and the change of ADR A09: done (SOP 0019). The cause of the load
  of the Docker daemons: open (M13).
- The cost of each instrument (issue #17): done for the reads of the counters (RFC 0072,
  2026-12-23). Each run with `CPUSET` uses the `host` collector (SOP 0019), and each edge read
  of a measured span uses it. The busy cell confirmed `host` on 2026-12-26.
  The event loop monitor and `pg_stat_statements` are not
  measured (item `capacity-monitor-cost`).

### Method changes

1. **Quota.** With `CPUSET`, a step comparison has no CPU quota. `CPU=<n>` stays for a
   question about the quota. Without `CPUSET` the default stays 0.5.
2. **Control.** No change. The environment checks below are more validity rows.
3. **Calibration (later).** One helper for new steps: the lowest of 3 warm-up calls gives the calls
   of a round, a round takes 1 s or more, 2 warm-up rounds, 28 rounds or more, balanced
   order. An older step moves to it before it decides something.
4. **Start gate.** The load gate of the adapter stays at 8, as a check of headroom only. The
   adapter refuses a run with no slice while the host has reserved CPUs, and a run with a
   slice while it has none. The busy share of the reserved CPUs is the start gate of SOP
   0019, with a limit of 5 % since the pilot of 2026-12-16.
5. **Comparisons across the change.** Ratios compare only inside one run, as now.
   Microseconds, CPU shares and capacity rates do not cross the change. A report records
   its environment. Later, `make bench-compare` refuses a reference with another environment.
   The capacity reference of main is measured again.
6. **Open RFCs.** RFC 0053 and RFC 0056 finish with the methods that they set before their
   runs.

### Environment record and limits (provisional)

A row with a rule in its limit fails the run. The other records get a limit only after the
calibration runs, and before the first measured run. A limit that fails with no other work on
the host is not useful: on 3 CPUs a session waits for its own parallel workers.

| Record                                                        | When                                     | Limit                                                                                                                               |
| ------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| CPU list of the database, asked and in effect                 | Start, end                               | The same, or the step fails.                                                                                                        |
| Swap limit of the database                                    | Start                                    | 0, or the step fails.                                                                                                               |
| Quota pause of the database                                   | Start, end (each repeat in `due-drain`)  | 0 when no quota is asked, or the run fails.                                                                                         |
| Busy share of the database CPUs and their siblings            | Before the start                         | At most 5 % (`GATE_LIMIT`) in one of three tries of 1 s, or the run fails (SOP 0019).                                               |
| Isolation label                                               | Start, end                               | The same, or the run fails.                                                                                                         |
| Other work on the database cores, both threads                | Start, end                               | Recorded, as the CPU counters of the host. The difference is not computed yet.                                                      |
| CPU, I/O and memory pressure of the database                  | Start, end (each repeat in `due-drain`)  | Recorded.                                                                                                                           |
| CPU frequency of the database CPUs                            | Start, end (each repeat in `due-drain`)  | Recorded.                                                                                                                           |
| Governor, turbo, huge pages, kernel, host, load               | Start                                    | Recorded.                                                                                                                           |
| Memory limit events and refaults of the database              | Start, end                               | Recorded. A new limit event gives the mark `at_memory_limit`: not a proof of disk times (2026-12-16). A new OOM kill fails the run. |
| Thermal throttle counters and package temperature of the host | Before and after the run, by the adapter | Recorded.                                                                                                                           |

The throttle rule of RFC 0053 stays the only rule for each round.

### The adapter stays local

- The repo gets the parts that each Linux host with Docker can use: the `CPUSET` and
  `CGROUP_PARENT` variables of `make bench-micro` (the other two targets later), one module
  for the database container, and one module for the environment record.
- From the repo alone, the load generator runs on the CPUs of all other work. Only the
  adapter gives it a reserved core.
- The adapter keeps the host, SSH, the transfer, the gate, the receipts and the cleanup. A
  `HOST` variable in the Makefile would bring those into a public repository, for one host.
- Later, the adapter runs the `make` target, and an RFC gives the `make` command and names the
  host. That closes difference D2.

## Session of 2026-12-16

### Gate pilot (issue #18)

SOP 0019, "Setting the gate limit". The rule was committed before the samples of state B
(`ac23349`). The samples of state A were taken at 03:08, before the rule, and the rule uses
them only to check that the gate can tell the two states apart.

- **State A:** no reservation, no benchmark container, 03:08:50 to 03:09:51 (CET). Load 0.13
  at the start.
- **State B:** the reservation of "Host commands" (set at 03:24 to 03:25, read back with
  checks 2 and 3), no benchmark container, 03:25:07 to 03:26:08. Load 4.36 at the start.
- **Samples:** 61 reads of the lines `cpu4` and `cpu12` of `/proc/stat`, 1 s apart, so 60
  spans for each CPU. `4,12` are the two threads of one core, so the siblings add no CPU.
- **Shares:** `busyShares` of `qa/environment.js`, in percent of one span:

| State | CPU | Minimum | p25  | Median | p75  | Maximum | Spans above 0 |
| ----- | --- | ------- | ---- | ------ | ---- | ------- | ------------- |
| A     | 4   | 8.2     | 10.1 | 11.0   | 12.0 | 15.5    | 60 of 60      |
| A     | 12  | 8.3     | 10.2 | 11.1   | 12.1 | 14.6    | 60 of 60      |
| B     | 4   | 0       | 0    | 0      | 0    | 1.0     | 2 of 60       |
| B     | 12  | 0       | 0    | 0      | 0    | 1.0     | 1 of 60       |

- **Limit:** two times 1.0 % is 2 %, below the floor, so `GATE_LIMIT` is 5 % (0.05). It is
  below the median of state A (11.0 %), so the gate tells the two states apart.
- **Effect:** a run on `4,12` with no reservation now fails the gate on sds-01. A pinned run
  needs a host whose CPUs are idle.
- **The 60 shares of each span**, in percent, in time order:
  - State A, CPU 4: 11.1, 12.7, 11, 9.2, 10.2, 12.7, 8.2, 10.1, 10.1, 10.1, 10.2, 12.6, 10.2,
    9.3, 12, 9.2, 11, 12.1, 10, 12.9, 11.1, 11, 10.2, 11.9, 13.9, 10.2, 10.1, 15.5, 12, 9.2,
    10.9, 10.1, 9.3, 12.6, 10.1, 10.1, 8.2, 11, 10.2, 11.1, 11, 12, 12, 11.8, 11.2, 10.2, 12.9,
    12, 12.9, 11.1, 9.1, 12.9, 11.1, 12.1, 12.1, 8.2, 14, 11.1, 9.2, 9.3.
  - State A, CPU 12: 13.7, 9.3, 13.7, 8.3, 11.9, 11, 12, 11, 9.2, 12.1, 9.2, 11.1, 11, 13,
    10.1, 10.1, 14.4, 12.9, 11, 10.1, 11.1, 11, 10.2, 11.8, 12.9, 10.1, 12, 9.2, 14, 11.1, 10.1,
    11.1, 11.9, 12.7, 11.1, 11.8, 11.1, 10.2, 11.1, 14.6, 10.1, 12.7, 14.6, 11, 10.2, 12, 12.7,
    10.2, 9.3, 12.9, 11.9, 11.1, 10.1, 12.1, 11.1, 10.2, 14.6, 10.1, 10.1, 10.2.
  - State B: 0 in each span, except CPU 4 in spans 5 and 37, and CPU 12 in span 54: 1.0 each.
- The raw lines of `/proc/stat` are machine-local: `.agents/benchmarks/gate-pilot/`.

### Smokes on reserved CPUs (issues #12, #16, #17, #18)

Commit `375ed2b`, through the adapter, with the reservation of "Host commands" from 03:25 to
03:53 (CET). The adapter now mounts the cgroup tree of the host read-only in the runner and
sets `QA_CGROUP_ROOT`. The runner stays a swarm service in `system.slice` with a quota of 2
CPUs: the database is reserved, the load generator is not. Each command had
`CPUSET=4,12 CGROUP_PARENT=bench.slice` and the load gate at 8.

| Target                             | Time (CET)     | Report                                                        | Result                                                   |
| ---------------------------------- | -------------- | ------------------------------------------------------------- | -------------------------------------------------------- |
| `make bench-micro STEP=validation` | 03:39, 11 s    | `micro/p2-smoke-validation-reserved-2026-12-16.json`          | Passed.                                                  |
| `make bench` (smoke profile)       | 03:40, 40 s    | `capacity/p2-smoke-bench-reserved-2026-12-16.json`            | Passed, status `complete`, report format 2.              |
| `make bench-latency`               | 03:41 to 03:53 | `latency/p2-smoke-latency-reserved-2026-12-16.json` (partial) | Failed in the last engine condition: one write canceled. |

The records of the three runs:

| Check                           | Result                                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Collector                       | `host`, 0.2 to 0.5 ms for each read.                                                                                  |
| Isolation label                 | `reserved`, with no reason.                                                                                           |
| Start gate                      | Passed at the first try, with the limit of 5 %. CPUs 4 and 12 were 0 % busy.                                          |
| CPU list in effect              | `4,12`, with no quota. The ancestor `bench.slice` has `4-7,12-15`.                                                    |
| Swap, memory                    | Swap limit 0, `memory.max` 1 GiB. No limit event and no OOM kill in the micro and capacity runs.                      |
| Health check                    | `none` in each container record.                                                                                      |
| Environment problems            | None in the micro and capacity runs.                                                                                  |
| Slices in the adapter snapshots | `system.slice`, `user.slice` and `init.scope` on `0-3,8-11`, `bench.slice` on `4-7,12-15`, before and after each run. |

- **The latency run** stopped before its end record. Its report has the start record only:
  the end checks, the problems and the memory facts are not known. The other two runs have
  the checks at the start and the end.
- **The latency failure.** All 7 whole-write comparisons were conclusive. In the last engine
  condition (4 writers, held lock), one write of the uncached Ajv design passed the statement
  timeout of 1000 ms (SQLSTATE 57014), and `checkMeasurement` stopped the run. The window had
  2,574 writes, against 4,030 to 4,217 in the 6 other windows of this condition with uncached
  Ajv. The writers did not all stop: "Timeline of the latency failure" corrects this record
  (2026-12-22). In that window the longest successful write of each writer took 282 to
  847 ms, against a lock hold of 250 ms. The thermal counters of CPU 4
  rose by 4 package events, 17 ms in total, in the run, so a thermal throttle does not
  explain 1 s. The cause is not known. The run is recorded as failed. The timeout and the
  limits do not change.
- **Restore.** At 03:53, with no benchmark container. The read-back of `cpuset.cpus` gave
  `0-15` for `system.slice`, `user.slice`, `init.scope` and `bench.slice`, and a new
  container saw the CPUs 0-15.
- A pinned test run before the reservation (`micro/phase2-adapter-pinned-2026-12-16.json`)
  had the `host` collector and the label `pinned`, with the reasons that the three slices can
  use the CPUs 4 and 12.

### Timeline of the latency failure (2026-12-22, item 17)

The record above said that all writers stopped for about 1 s. That is not correct. Source:
measurement 162 of 162 in `latency/p2-smoke-latency-reserved-2026-12-16.json`
(`bench_run_162`: engines, `shared-4-held`, the uncached Ajv design, 4 writers). Each value
below comes from the raw latencies and the client delays of each writer. The report has no
start time of a call, so the end times are sums: each writer submits its next call at once
after the end of the call before it.

- **The fixture and the generator.** The lock hold was 250.9 ms, with 4 waiters. The
  generator used 3.9 % of one core, and its p95 client delay was 0.0005 ms. SQLSTATE 57014
  comes from the server: the writers set `statement_timeout`, not a timeout of the client.
- **Correction (2026-12-23).** The first version of this section (`388e2f3`) put the
  canceled call second for writer 0, and said that three calls of other writers passed it.
  That was wrong. The sums give the length of the canceled call, not its place. The bullets
  below are the corrected record. The place of the canceled call is a model that agrees with
  each end time. In its own window, search run L1 recorded the same sequence with the
  samples of each backend ("Search run L1"). That is not a proof for 2026-12-16.
- **The canceled call.** The sums of writers 1 to 3 come to 3000 ms less 0.8 to 3.1 ms, which
  is the part of their last call in the window. The sum of writer 0 comes to 3000 ms less
  1003.1 ms. Thus the canceled call took about 1000 ms. It was the first call of writer 0,
  sent at 0 ms, and the cancel was at about 1000.6 ms. This time is derived, not recorded.
- **The end times** of the calls, in ms from the start of the window, with the writer:
  437 (3), 657 (2), 847 (1), the cancel of writer 0 at about 1001, then 1001 (3), 1126 (2),
  1208 (1), 1283 (0), 1289 (3), 1293 (2) and 1296 (1). After 1300 ms the p50 of the writes is
  2.5 ms, as in the other windows.
- **A model in queue order, with no pass.** PostgreSQL grants a released lock to the waiters
  in queue order. The four first calls waited for the fixture lock in the order 3, 2, 1, 0.
  After the release at 250.9 ms, the writes ended one at a time, 75 to 220 ms apart. At about
  750 ms the lock timeout of writer 0 (750 ms) ended its wait. The retry paused for 20 ms and
  waited again at the end of the queue, behind the second calls of writers 3 and 2. The
  statement timeout canceled it at about 1000.6 ms. The next call of writer 0 waited behind
  the second call of writer 1 and ended at 1282.6 ms (282.0 ms). In the model, each end time
  above follows from this order. Thus in the model no call was passed, and the other writers
  did not stop: the queue of the aggregate lock moved slowly, one write each 75 to 220 ms.
- **Why each write was slow.** The report of 2026-12-16 has no samples, so it does not show
  it. In the window of L1 with the same sequence, each holder of the lock waited in
  `IO:WalSync`: the commit waited for the flush of the WAL (H1, "Search run L1"). After about
  1283 ms the writes were fast again. The end of the slow flushes came near the cancel. In
  L1 the slow commits continued after the cancel, so a cancel does not end them.
- **The other windows.** 16 of the 161 other windows have calls of 21 to 57 ms, apart from
  the first call of each writer in a held window. In 11 of them each writer of the window has
  such a call. 6 are held windows, with the calls at 258 to 333 ms. No evidence connects them
  to the event of 1 s. In the 41 other held windows, the first call of each writer ended at
  most 52 ms after the lock release.
- **Thermal.** The run had 4 package throttle events, 17 ms in total (above).

### Method changes (2026-12-16)

1. **The CPU interval of the capacity run** (issue #12, `f82ed3c`). Each sample has its own
   time, so the interval ends at the last sample. `cpu_quota_utilization_percent` changes a
   little against format 1. With a CPU list and no quota, the quota fields are null, and the
   report gives `cpu_seconds_per_second` and `logical_cpu_share_percent`.
2. **Capacity report format 2** (issues #12, #16, #17). The report has the `environment`
   block, and `database_limits` gives the limits in effect. In `database_resources`, three
   memory keys have new names: `memory_current_bytes` is `memory_current`,
   `container_lifetime_peak_bytes` is `memory_peak`, and `memory_limit_bytes` is
   `memory_max`. `user_usec`, `system_usec`, `nice_usec`, `nr_periods`, `nr_bursts` and
   `burst_usec` are not in it. The memory events, the sizes, the refaults, the reclaim,
   the I/O and the pressure are new. `make bench-compare` gives "inconclusive" for a
   format 1 report (issue #14).
3. **The memory mark** (issue #16, `0546b46`). `at_memory_limit` says only that the database
   tried to go above `memory.max`. A new OOM kill fails a run.
4. **The start gate** (issue #18, `375ed2b`). A run on a CPU list fails after three tries
   above 5 %.

## Session of 2026-12-22: rules of item 17

Item 17 (issue #27) needs a cause for the canceled write ("Timeline of the latency failure"),
the generator on its own CPUs, and a capacity reference in report format 2. These rules are
committed before the first run of the item. No rule or limit changes after a run.

- **A run that is not a measurement.** At 21:36 an import of `qa/capacity.js` for a syntax
  check ran the capacity smoke on the workstation, from the item-17 worktree, with a dirty
  tree. Its report `capacity/2026-12-22T20-36-05.265Z.json` stays, with a note file beside it:
  not a measurement, never a reference. A syntax check uses `node --check`.

### Causes and their evidence

| Cause                                                    | Evidence that shows it                                                                                   |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| H4: the lock order or the retry of the write path        | A passed call, its blocking backends, and the `CONTEXT` line of its cancel                               |
| H1: the commit or a write waits for the disk             | Wait events of the type `IO` or `LWLock:WALWrite`, a change of `io.pressure`, a checkpoint in the window |
| H2: reclaim at `memory.max` (1 GiB, 160 database copies) | No wait event, with a change of `memory.pressure`, `memory.events` and the reclaim                       |
| H3: other work or a throttle on the database CPUs        | No wait event, with a change of `cpu.pressure` and the span facts (17 ms of throttle is not sufficient)  |
| Excluded: the generator, the fixture                     | "Timeline of the latency failure"                                                                        |

The records of each window come from `qa/latency.js` and the pure rules of
`qa/latency-core.js` (`cause_search` of the report gives the limits):

- **Calls.** Each measurement has `started_at`, and the writer, the submit time, the end time
  and the SQLSTATE of each late or failed call (`late_calls`). A call is late when it is open
  for more than 20 ms. A call that started before the release of the fixture lock is late
  only when it is open 100 ms after the release: in the 41 other held windows of 2026-12-16,
  the largest value was 52 ms.
- **Samples.** While a call is late, the role `bench_sampler` (`pg_read_all_stats`) reads each
  10 ms the state, the wait event, `pg_blocking_pids` and the locks (with `waitstart`) of each
  backend of the database copy. At most 100 samples in a window. A window with no late call
  gets only the timer. `sampler.samples` gives the count.
- **Changes.** From before the window to after the drain: the database counters, the pressure
  of the host (`hostCounters` with no span, RFC 0072), `pg_stat_checkpointer`, and the largest
  event loop delay (`window_changes`).
- **Server log.** The report has the cancel lines with their `CONTEXT` and `STATEMENT` lines,
  and the last 200 checkpoint lines, also after a failure (`server_log`). A lock wait below
  `deadlock_timeout` (1 s) writes no line.
- **Class of a window** (`window_class`): `passed` when a late call of a shared aggregate was
  passed, that is, a call of another writer started more than 1 ms later and ended first.
  Otherwise the most frequent wait event of the root backends (the active writers that wait
  for no lock), or `none`. The start barrier sends the first calls within microseconds, so
  the margin of 1 ms keeps them out. Over the 162 measurements of 2026-12-16, with the canceled
  call put back, the rule gives `passed` for measurement 162 only. Correction (2026-12-23):
  that check put the canceled call in the wrong place ("Timeline of the latency failure").
  In its correct place, the rule gives `passed` for no measurement of 2026-12-16. The rule
  does not change.
  A local run of the harness on the workstation with 0.5 CPU (a check of the mechanics, not a
  measurement) gave `passed` in 57 of 168 windows: with a quota, a call can wait for the CPU
  before it reaches the lock. Thus the class alone is not a cause. R1 also needs a long event
  and a blocker.

### Rules

- **R1, cause search.** A long event is a failed call, or a call open for more than 100 ms
  (for a call that started before the release, 100 ms after the release). Judge each long
  event alone (`long_events`). The cause is found in one of two cases:
  - A probe (SOP 0021) gives the timeline of "Timeline of the latency failure".
  - A long event has the class `passed` or the SQLSTATE 57014, and a sample in its open time
    names the backend that blocks it, with the wait of that backend (`blocker`; no wait event
    means that it ran on a CPU).

  Otherwise the cause is not found. Then the windows with the class `none` and their pressure
  changes are recorded as the evidence for or against H2 and H3. The windows with calls of
  20 to 100 ms get a class as a second record. They do not decide the cause. At most 2 search
  runs: L1, then L2 only when R1 finds no cause in L1.

  | Result                                       | Action                                                                                            |
  | -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
  | The write path (H4)                          | No harness change. Record the evidence. A backlog item (SOP 0005, "Defects", 3).                  |
  | The harness, for example a drop still writes | A fix of `qa/latency.js` (SOP 0005), in one commit, with a test.                                  |
  | The host (H1 to H3) or a neighbor            | No change. The records stay in the report. A cause at 1 GiB is a question for the developer.      |
  | Not found after L2                           | Record each cause that the evidence excludes. The records stay. Continue, and tell the developer. |

  In each case, the statement timeout of 1000 ms, the lock timeout and each validity limit
  stay the same.
- **R2, smoke.** A smoke passes when the run exits 0, `environment.problems` is empty, the
  label is `reserved` at the start and the end, the CPU list in effect is the list asked, the
  swap limit is 0, and the container record has no health check. At most 4 latency runs in
  total for the item. If the latency smoke fails after them, the item is `Stopped`.
- **R3, generator.** A `bench` or `latency` run gives its generator its own pair with
  `--runner-cpuset` (SOP 0019, "Runs at the same time", rule 9). The run is valid for item 17
  when `environment.generator` has the list asked, the label `reserved`, and no CPU of the
  database. A search run before `--runner-cpuset` exists (item 21) is not a smoke.
- **R4, reference.** The reference is valid when R2 and R3 are true, `format_version` is 2,
  the status is `complete`, `cache.templates_built` is empty, the receipt has the commit and
  the image inputs of the run, and each database container has `image.id`. List each flagged
  cell: its metrics are not valid in the reference (SOP 0006, step 6). No rerun replaces a
  cell.
- **R5, neighbors and heat.** The record of the reference gives the label of the receipt, the
  neighbor CPU share and the package throttle rate (`environment.neighbors`). The run is
  `hot` above 5 package throttle events for each minute. Basis: 2 times the largest rate
  alone (2 in 58 s). The smallest rate with neighbors was 12 (111 in 552 s, RFC 0071). The
  limit is provisional.

  | Class             | When                                                                               | What the reference can claim                                                                                                                                               |
  | ----------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | A, alone          | Label `alone`, neighbor CPU share at most 5 % of one CPU (S4 of RFC 0065), not hot | Each valid metric. It is the `REFERENCE` of `make bench-compare`.                                                                                                          |
  | B, with neighbors | Each other case, also a value that is not known                                    | Errors, plans, buffers and recoveries. The rate is a lower bound. The CPU for each event, the p95 and the p99 are upper bounds. A clean comparison against it is no proof. |

- **R6, no wait.** A run does not wait for a host with no neighbor. If no two pairs are free,
  the item is `Stopped` (SOP 0020). The item is done with class A or B. With class B, "What
  stays open" gets "a class A reference", and the item `cpu-and-ram-profiles` gets a note.

### Search run L1 (2026-12-22)

Commit `15b2d00` (the rules; the local tag `run/p17-latency-l1` keeps it, because no branch
holds it after a rebase; main has the same change as `30f3a74`), through the adapter,
`--cpuset 4,12 --cgroup-parent bench.slice --max-load 8`, with no `--runner-cpuset` (item 21
adds it), so the generator ran in the runner service on `0-3,8-11` (`environment.generator`:
label `pinned`, no CPU of the database). The reservation was active (read back at 21:38
CET). 22:13 to 22:25 CET, 12.0 minutes from the start to the end of the receipt. Report
`latency/p17-latency-l1-2026-12-22.json` (partial), receipt
`27721ebf-2f95-4689-a798-e9f17cffa4e0`. It is a search run, not a smoke (R3).

- **Environment.** The label of the receipt is `alone`, with no neighbor seen. The start gate
  gave 0 % on CPUs 4 and 12. The label of the report is `reserved` at the start and the end.
  The span: 700 s, 8 package throttle events (0.7 for each minute), no other CPU time in
  `bench.slice`.
- **The failure came again.** In measurement 163 (engines, `shared-4-held`, cached Avro), two
  calls (writers 2 and 3) passed the statement timeout of 1000 ms (SQLSTATE 57014), and the
  run stopped. The window had 1,664 writes. 162 measurements before it were complete.
- **Rule R1: the cause is found by the samples.** The two canceled calls are long events. In
  their open time the samples name the holder of the lock in turn: writer 0 at 352 ms,
  writer 1 from 453 to 970 ms, writer 0 from 970 to 1202 ms, then writer 1. In each sample
  the holder ran on a CPU or waited in `IO:WalSync` or `LWLock:WALWrite`. The cancel lines
  of the server log have the `CONTEXT` line
  `pg_advisory_xact_lock(hashtextextended(aggregate, 0))` in `log_insert`: the two calls
  waited for the lock of the aggregate. The holder of the lock waited for the flush of the
  WAL to the disk in its commit.
  - In the 100 samples of the window, the active writers had the waits `Lock:advisory` 296
    times, `IO:WalSync` 73, `LWLock:WALWrite` 25 and `Timeout:PgSleep` 4 (the pause of a
    retry after a lock timeout). The class of the window is `IO:WalSync`.
  - The writes of the queue ended one at a time, 50 to 520 ms apart, until about 2130 ms.
    The cancel at about 1002 ms did not end the slow commits.
  - The sequence of 2026-12-16 came again: the advisory lock waits of writers 2 and 3 started
    at 1 ms, ended with a lock timeout at about 750 ms (`Timeout:PgSleep` at 757 ms), started
    again at 773 ms at the end of the queue, and the statement timeout canceled them at
    about 1002 ms.
  - From before the window to after the drain, the database waited for I/O for 1.31 s
    (`io.pressure` some; full 1.25 s), against 0.01 s for the CPU and 0 for the memory. The
    18 other `shared-4-held` windows had 0.50 to 0.65 s. The pressure is a total for the
    window. The evidence for the cause is the samples, not the pressure. The
    host had 0.49 s of full I/O stall. `write_time` and `sync_time` of the checkpointer did
    not change in the window. The checkpoint counts are text in the report (`bigint`), so
    the window changes leave them out: a defect of the record, for the next harness change.
  - One other window had long events: 139 (engines, `shared-2-held`, cached Ajv), with the
    class `IO:WalSync`, 0.73 s of I/O stall of the database, and no failure. 145 windows had
    the class `none`, 18 the class `IO:WalSync`, none `passed`.
- **Result: H1, the commit waits for the disk.** The samples exclude H2 (no memory stall, no
  reclaim) and H3 (12.7 ms of CPU stall). They also exclude a lock order fault (H4): the
  queue of the aggregate lock was in order, and its holder waited for the WAL. The canceled
  call of 2026-12-16 fits the same cause: the writes of 75 to 220 ms one at a time are the
  queue behind slow commits.
- **The slow flush follows the hold.** 14 of the 19 `shared-4-held` windows of L1 have late
  calls of 20 to 47 ms that started 6 to 68 ms after the release of the fixture lock. Only 8
  of the 24 `shared-4` windows (no hold) have late calls, and they start at times with no
  pattern. The long events of windows 139 and 163 start with the first commit after the
  release. On 2026-12-16, 6 of the 16 windows with calls of 21 to 57 ms are held windows,
  with the calls at 258 to 333 ms. Thus the slow flushes come after the hold, an idle span
  of 250 ms with no WAL flush. They are not random stalls of the host. A probe compares the
  first commit after an idle span with a commit in a steady sequence ("What stays open").
- **Host or harness: not separated.** The I/O stall of the database does not grow over the
  run: the median of each 20 windows is 0.50 to 1.01 s, and window 163 had the largest value,
  1.31 s. The 18 windows of the class `IO:WalSync` are at 49 to 56 and at 117 to 163. The
  same condition at 49 to 56 had no failure. Thus the evidence shows no growth from the
  harness, but it does not show why this flush was slow. The disk of sds-01 also holds the
  data of the other services.
- **Action (R1 table, the host: H1).** No change of the harness. The records stay in the
  report. The statement timeout of 1000 ms, the lock timeout and each limit stay. The
  latency smoke can fail again on sds-01 while a WAL flush stalls for hundreds of
  milliseconds. This is a question for the developer: for example a disk of its own for the
  database, or the latency smoke as it is now, with the risk of this failure. First, the
  probe of the first commit after an idle span gives the facts for this question. No L2: R1
  found a cause in L1. The report names the commit `15b2d00` (tag `run/p17-latency-l1`).
  After a run, the branch of the item only merges main. It does not rebase.
- **The generator record.** `environment.generator` had `cgroup: null` and no CPU time in the
  runner service: the runner sees only its own cgroup. When item 21 puts the generator in
  `bench.slice`, its CPU time must be known, or R5 counts it as neighbor work. The fix below
  makes the share null when the cgroup is not known; the adapter must give the cgroup.
- **The sampler.** 23 of the 163 windows had samples, 185 in total. A read took 3.4 ms
  (p50), 6.2 ms (p95) and 14.2 ms at most. A window with no late call has only the timer
  each 10 ms. S2 counts with the sampler on, so its cost is part of each window of S2.
- **Runs.** Each benchmark run of the item uses the adapter on sds-01, never the
  workstation. The local mechanics run of 2026-12-22 is not a result.
- **Fixes after the review of 2026-12-23.** These change the records and the rules of a class
  for the next run. The limits do not change, and the result of L1 stays: with the fixed
  rules, the L1 report gives the same classes (145 `none`, 18 `IO:WalSync`) and the same
  blocker of the two canceled calls.
  - `9fb1f83`: a sample names a blocker only when its send time and its result time are in the
    open time of the call, and the chain of blocking backends is followed to a backend that
    waits for no other. A root writer on a CPU counts as `none`, and a Lock wait of a root
    does not count.
  - `0c570aa`: the checkpoint counts are cast to numbers, so the window changes keep them.
  - `44d44b5`: with no known cgroup, the CPU time of the generator and the neighbor share are
    null, not 0. `QA_GENERATOR_CGROUP` gives the path of the cgroup of the generator under
    the cgroup root. The adapter must set it before S1 (item 21 owns the adapter).

### Rule of the probe of the first commit after an idle span (2026-12-23)

Committed before the run. Note of 2026-12-23: 9e942a9 changed the wording of this section after the
run, for Simplified Technical English. The rule did not change. The text of the run is at the tag
`run/p17-idle-commit`. The probe tests finding 1 of the review ("Search run L1"): a
commit after an idle span of 250 ms with no WAL flush is slower than a commit in a steady
sequence.

- **Step.** `make bench-micro STEP=idle-commit`, through the adapter on sds-01, with the
  database on `7,15`, no quota, 1 GiB and no swap (`--cpuset 7,15 --cgroup-parent
  bench.slice`). The step is on demand only and needs `CPUSET`.
- **Method.** One login connection appends to one aggregate with `log_insert_with_retry`, as a
  writer of `qa/latency.js`, with the cached validator. 20 warm-up appends. Then 200 rounds.
  Each round: a pause of 250 ms with no other work on the database, one append (the idle
  commit), then 10 appends, one after the other. The tenth is the steady commit. The
  time of a commit is the client time of the call, from the send to the result. The round
  order is the same each time, so each round gives one pair.
- **Records.** Each pair, the p50, p95 and largest value of each side, the share of each side
  above 20 ms (the late limit of `qa/latency-core.js`), and the WAL counters of
  `pg_stat_wal` before and after.
- **Code.** `qa/idle-commit.js` (the step and the pure rule) and `qa/idle-commit.test.js`. A
  value at a fraction of the sorted values is the value at the index floor(fraction × (n − 1)).
  The report is `micro/p17-idle-commit-<date>.json`.
- **Outcome.** The difference of a pair is the idle commit less the steady commit.
  - `slower after idle`: the p25 of the 200 differences is above 0 ms.
  - `not slower`: the p75 of the differences is 0 ms or less.
  - `inconclusive`: each other case, or fewer than 200 pairs, or a failed call.
- **Validity.** The environment checks of SOP 0019 (R2 without the smoke rule), the label of
  the receipt, and no other run on `7,15`. The run counts once. No rerun replaces it.
- **Use of the outcome.** `slower after idle` supports finding 1: the hold of the latency
  workload makes the first commit after it slow, so a disk of its own is not the only
  answer. Then the question to the developer names the two options. `not slower` leaves H1
  as a stall of the host. No limit of the latency workload changes in either case.

### Probe of the first commit after an idle span (2026-12-23)

Commit `f94e4da` (local tag `run/p17-idle-commit`, on main `418b2c0`, with the same
idle-commit files), through the adapter,
`micro idle-commit --cpuset 7,15 --cgroup-parent bench.slice --max-load 8`, 11:42 to 11:44
CET, 1.1 minutes from the start to the end of the receipt. Report
`micro/p17-idle-commit-2026-12-23.json`, receipt `0729a3df-06ca-4a02-9d1f-d0c7dfbdb0d4`.

- **Environment.** The label of the report is `reserved` at the start and the end, with no
  problem. The label of the receipt is `with neighbors`: a `bench` run of item 21 on `4,12`
  with its runner on `5,13`. The disk was thus shared during the probe.
- **Outcome of the rule: `slower after idle`.** 200 pairs, no failed call. The differences
  (idle less steady) had the p25 0.21 ms, the p50 0.30 ms and the p75 0.39 ms.
- **The size of the effect is small.** The idle commit took 1.08 ms (p50), 1.40 ms (p95) and
  7.1 ms at most. The steady commit took 0.80 ms (p50), 1.08 ms (p95) and 3.6 ms at most. No
  commit of either side was above 20 ms. 7 idle commits and 4 steady commits were above 2 ms.
- **Interpretation.** One writer after an idle span of 250 ms commits about 0.3 ms slower.
  That does not give the late calls of 20 to 47 ms after the release in L1, or the slow
  flushes of 150 to 750 ms in window 163. Thus the idle span alone does not explain them. The
  difference of the latency workload is 4 writers that commit one after the other on one
  aggregate after the release, with a larger WAL volume for each commit. The probe does not
  test that. H1 stays the result of R1: the commits waited for the WAL flush. Why that flush
  was slow in those windows is still not separated.
- **Use of the outcome.** By the rule, `slower after idle` supports finding 1. The effect is
  0.3 ms. Thus the question of the disk to the developer names the two options with this
  fact. The options: a disk of its own for the database of the latency smoke, or the smoke as
  it is now, with the risk of the failure. No limit of the latency workload changes.

### Rule of the probe of 4 writers after a held lock (2026-12-23)

Note of 2026-12-23: 9e942a9 changed the wording of this section after the run, for Simplified
Technical English. The rule did not change. The text of the run is at the tag
`run/p17-idle-commit-4`.

Committed before the run. The probe of the idle span with one writer gave 0.3 ms. Thus it did
not test the main pattern of the latency workload: 4 writers that wait for one lock and then
commit one after the other.

- **Step.** `make bench-micro STEP=idle-commit-4`, through the adapter on sds-01, with the
  database on `7,15`, no quota, 1 GiB and no swap. On demand only, with `CPUSET`.
- **Method.** 4 writer logins append to one aggregate with `log_insert_with_retry`, as in the
  `shared-4-held` condition of `qa/latency.js`, with the cached validator, the watcher and the
  cron jobs paused. 20 warm-up appends for each writer. Then 100 rounds. Each round: a holder
  takes the advisory lock of the aggregate, the 4 writers each send one append, and the
  holder releases the lock after 250 ms (the held commits). Then each writer sends 10 appends
  one after the other, all 4 at the same time (the steady commits).
- **Measures of a round.** Held: the time from the release to the end of the last of the 4
  first appends. Steady: the largest time of the 4 tenth appends. A late value is above 20 ms.
- **Outcome.** The difference of a round is held less steady, by the rule of the first probe:
  `slower after the hold` when its p25 is above 0 ms, `not slower` when its p75 is 0 ms or
  less, else `inconclusive`, also with fewer than 100 rounds or a failed call.
- **Does it explain the slow flushes?** `explains the late calls` when at least 10 % of the
  rounds have a held value above 20 ms (L1: late calls after the release in 14 of 19 held
  windows. Correction of 2026-12-23, after the review: 14 of the 19 `shared-4-held` windows. L1
  has 43 held windows). `explains a long event` when a held value is above 100 ms. Otherwise,
  the probe does not explain them, and the question of the disk goes to the developer.
- **Validity.** As for the first probe. One run. No rerun replaces it. No limit of the latency
  workload changes.

### Smoke S1 and the probe of 4 writers (2026-12-23)

- **S1, the `bench` smoke.** Commit `7049a18` (tag `run/p17-s1`, a merge commit of the branch
  `item-17`, with the `qa/` tree of `418b2c0` on main), through the adapter,
  `bench --cache ref17 --cpuset 7,15 --runner-cpuset 6,14 --cgroup-parent bench.slice
  --max-load 8`. 48 s from the start to the end of the receipt `6cfdc52a`. Report
  `capacity/p17-smoke-bench-2026-12-23.json`.
  - R2: passed. Status `complete`, format 2, no problem, the label `reserved` at the start
    and the end, the CPU list `7,15` in effect, swap limit 0, health check `none`.
  - R3: passed. `environment.generator` has the CPU list `6,14`, the label `reserved`, no CPU
    of the database, its cgroup in `bench.slice`, and a CPU time (338,320 to 4,368,161 µs).
  - The host was hot. The receipt label is `with neighbors` (a `bench` run of item 21 on
    `4,12`, its runner on `5,13`). `environment.neighbors` gives 0.79 CPU of other work in
    `bench.slice` and 249 package throttle events for each minute, far above the limit of 5
    of R5.
- **S2, first try.** Commit `17c9159` (tag `run/p17-s2`, on main `63f0e0c`, the same `qa/`
  tree), `latency --cpuset 7,15
  --runner-cpuset 6,14`. It stopped before the first window: the runner container on its
  own pair has no `git`, and `qa/latency.js` read the commit with git. Partial report
  `latency/p17-smoke-latency-2026-12-23.json`, receipt `4c394e73`. `environment.generator`
  had `6,14`, the label `reserved` and a CPU time. The adapter now gives the runner
  `QA_COMMIT` and `QA_DIRTY`, and the harness uses them (`runCommit`). It counts as one of
  the 4 latency runs of R2.
- **S2, the `latency` smoke.** Commit `d412f5f` (tag `run/p17-s2b`, on main `9d2a03c`, the same
  `qa/` tree), `latency --cpuset 7,15
  --runner-cpuset 6,14 --cgroup-parent bench.slice --max-load 8`. 12.5 minutes from the
  start to the end of the receipt `c47403f8`, label `alone`. Report
  `latency/p17-smoke-latency-2026-12-23-b.json`.
  - R2: passed. Exit 0, no problem, the label `reserved` at the start and the end, the CPU list
    `7,15`, swap limit 0, health check `none`. The report has the commit `d412f5f` and
    `dirty: false`.
  - The done-when proof: 7 conclusive comparisons in `whole_writes` and 7 in `engines`, no
    `error`.
  - R3: passed. `environment.generator` has `6,14`, the label `reserved`, no CPU of the
    database, and a CPU time (579,622 to 47,408,798 µs). `environment.neighbors` gives no
    other work in `bench.slice` (−0.00004 CPU, the rounding of the counters) and 1.0 package
    throttle event for each minute.
  - The records: 151 windows of the class `none`, 17 `IO:WalSync`, 101 samples. Two long events
    in window 137 (engines, `shared-2-held`, uncached Ajv. Correction of 2026-12-23, after the
    review: an earlier text gave whole writes and `shared-4-held`): the first calls of writers 0
    and 1 ended at 392 and 398 ms, with no failure. The sample at 351 ms names writer 0 in
    `IO:WalSync` as the blocker. The checkpoint counts are numbers now.
  - Latency runs of the item: L1, the first try of S2 and S2: 3 of the 4 of R2.
- **The probe of 4 writers after a held lock.** Commit `17c9159` (tag
  `run/p17-idle-commit-4`), `micro idle-commit-4 --cpuset 7,15`, 43 s from the start to the
  end of the receipt `066a68dc`, label `with neighbors` (item 21 on `4,12` and `5,13`).
  Report `micro/p17-idle-commit-4-2026-12-23.json`, the label `reserved` at the start and
  the end, no problem.
  - Outcome: `slower after the hold`. 100 rounds, no failed call. The differences had the
    p25 0.18 ms, the p50 0.33 ms and the p75 0.50 ms.
  - Held: 2.64 ms (p50), 3.72 ms (p95) and 4.65 ms at most from the release to the last of
    the 4 first appends. Steady: 2.32 ms (p50) and 7.84 ms at most. No round above 20 ms.
  - By the rule, the probe explains neither the late calls nor a long event. Thus the two
    probes do not explain the slow flushes of L1.
- **What the probes do not have.** In `qa/latency.js` each window starts on a new copy of a
  template database (`CREATE DATABASE ... STRATEGY FILE_COPY`), and that copy forces a
  checkpoint just before the window. After a checkpoint, the first change of each page
  writes a full-page image to the WAL, so the first commits of a window write more WAL. The
  probes have no checkpoint before their rounds. This is a hypothesis. No run tested it.
- **The question for the developer.** By the rule, it goes to the developer now: a disk of
  its own for the database of the latency smoke, or the smoke as it is, with the risk of the
  failure. The facts: H1 (the commits waited for the WAL flush), the two probes (0.3 ms
  slower after an idle span, with 1 and 4 writers, never above 20 ms), and the hypothesis of
  the checkpoint before each window. No limit changes.

### Rule of the test of the checkpoint before each window (2026-12-23)

Note of 2026-12-23: 9e942a9 changed the wording of this section after the run, for Simplified
Technical English. The rule did not change. The text of the run is at the tag
`run/p17-checkpoint-test`.

Committed before the run and before the code. The test is of the hypothesis of "Smoke S1 and
the probe of 4 writers". Each window starts on a new copy of a template database, and the copy
forces a checkpoint just before the window. After a checkpoint, the first change of each page
writes a full-page image to the WAL. Thus the first commits of a window write more WAL.

- **Run.** One latency run through the adapter on sds-01, `latency --cpuset 7,15
  --runner-cpuset 6,14 --cgroup-parent bench.slice --max-load 8`. It is the fourth latency
  run of R2, so no other latency run follows for the item. It is a smoke by R2 and R3 too.
- **The first commits.** The first K commit records of the window that have the transaction
  of a change to a block of the database copy, K = the number of writers of the condition.
  Thus each writer commits once, when no call fails first.
- **The measure.** From the WAL position at the window start to the end of commit record K:
  the count of full-page images of blocks of the database copy (pg_walinspect,
  `pg_get_wal_block_info`, read after the drain). This is exact: it does not depend on the
  time of a read in the window. The bytes of the images, the WAL bytes, and the same values
  after 1 and 2 × K commits and for all the window are records, not the measure.
- **Group.** The windows of the same section (whole writes or engines), the same condition
  and the same template. The design (cached or uncached) does not change the pages.
- **A window with a long event** has a long event of R1 (`long_events` not empty).
- **Outcome.**
  - `holds`: each window with a long event has more full-page images in its first commits
    than the largest value of the windows of its group with no long event.
  - `does not hold`: a window with a long event has a count at or below that largest value.
  - `not tested`: no window with a long event, or such a window or its group has no value
    (for example, the read of the WAL failed).
- **Rule 2 (added on 2026-12-23 before the run, by the coordinator).** Long events came in
  about 1 window of 168 in S2, so rule 1 can give `not tested`. Rule 2 needs no long event.
  - The time of the first K commits of a window: the largest length of the first call of
    each writer, from the call records (an unfinished call counts to the end of the drain).
  - In each group, the windows split at the median count of full-page images in the first
    commits: the upper half above the median, the lower half at or below it. The median and
    the p75 are the values at the index floor(fraction × (n − 1)) of the sorted values.
  - A group has an effect when the median time of the upper half is above the p75 of the
    lower half.
  - `holds`: at least 3 of 4 of the groups with both halves have an effect (the share, so
    with 8 such groups, 6). `does not hold`: fewer. `not tested`: no group has both halves,
    for example when each window of a group has the same count.
  - The report records the result of each rule (`checkpoint_test`, `qa/latency-core.js`).
  - Note added after the run (`d9b3df9`, 2026-12-23): the coordinator accepted this reading of
    "3 of 4" before the run. The rule text and the code of the run commit did not change.
- **Other records of each window.** The changes of `pg_stat_wal` (`wal_records`, `wal_fpi`,
  `wal_bytes`, `wal_buffers_full`). PostgreSQL 18 has no `wal_sync` or `wal_sync_time` in
  `pg_stat_wal`, so the record has the WAL rows of `pg_stat_io` (`writes`, `fsyncs`, and
  `write_time` and `fsync_time` only when `track_wal_io_timing` is on). It is off in the image
  of the run, and the report records that. The time of the last checkpoint against the
  window start (`pg_control_checkpoint()`, a resolution of 1 s, on the server clock), the WAL
  bytes from its redo position to the window start, and the full-page images of the copy in
  that range (the warm-up and the priming). These records do not decide the outcome.
  `pg_stat_wal` is a total for the cluster, and a backend reports to it with a delay, so its
  change is not the measure.
- **A record never fails the run.** A failed read of the WAL or of a counter gives null with
  the error, and the window continues.
- **Use of the outcome.**
  - Rule 1 or rule 2 `holds`: the slow flushes come with the full-page images after the
    checkpoint that the copy forces, a property of the harness. The question of a disk of
    its own does not go to the developer as it is. A change of the harness is a backlog item
    (SOP 0005), with its own rule. It is not part of this run.
  - Neither rule holds (`does not hold` or `not tested` for each): the question of the disk
    goes to the developer, with the counts of full-page images as facts.
  - No limit of the latency workload changes in any case.

### Test of the checkpoint before each window (2026-12-23)

Commit `2660360` (tag `run/p17-checkpoint-test`, on main `2bfc430`), through the
adapter, `latency --cpuset 7,15 --runner-cpuset 6,14 --cgroup-parent bench.slice --max-load 8`,
13:48 to 14:00 CET, 12.6 minutes from the start to the end of the receipt `3ed99432`. Report
`latency/p17-checkpoint-test-2026-12-23.json`. It is the fourth latency run of R2.

- **R2 and R3: passed.** Exit 0, no problem, the label `reserved` at the start and the end,
  the CPU list `7,15`, the report has the commit `2660360` and `dirty: false`. 7 conclusive
  comparisons in `whole_writes` and 7 in `engines`, no `error`. `environment.generator` has
  `6,14` and the label `reserved`.
- **Neighbors.** The receipt label is `with neighbors`: the pilot of item 21, its database on
  `4,12` and its runner on `5,13`. `environment.neighbors` gives 1.09 CPU of other work in
  `bench.slice` and 36.9 package throttle events for each minute (hot by R5). The disk was
  shared.
- **Records.** 81 windows of the class `none`, 75 `IO:WalSync`, 12 `LWLock:WALWrite`, 407
  samples. Two windows had long events, with no failure: window 42 (whole writes,
  `shared-2-held`), one call from 1631 to 1761 ms, and window 131 (engines, `shared-4`, Avro),
  four calls from 2712 to 2839 ms, each with the class `IO:WalSync`. No window had a
  checkpoint (`num_done` did not change). The last checkpoint was 1.2 to 2.3 s before each
  window start. Each WAL read passed, at most 155 ms. `track_wal_io_timing` is off, so the
  WAL times are null. `fsyncs` increased by 3,281 to 7,803 in a window.
- **Outcome by the rules: rule 1 `not tested`, rule 2 `does not hold`.** Rule 1: the two
  windows with long events have no value. Rule 2: 3 groups had both halves, 1 with an effect.
- **Defect of the measure of the first commits.** In 142 of the 168 windows, no commit record
  matched. The measure needs the transaction of a commit record to change a block of the copy.
  But the write of a writer runs in a block with an exception handler, a subtransaction. Thus
  its blocks have the ID of the subtransaction. Each of the 26 windows with matched commits had
  24 or more full-page images in the window. It had only 2 to 6 matched commits against 3,340
  to 10,073 appends. Thus the matched transactions were other work on the copy, not the first
  commits of the writers. Thus the values of the two rules are not evidence for or against the
  hypothesis. No rerun: R2 allows no fifth latency run.
- **The record of the whole range is valid, and it does not support the hypothesis.** It
  needs no commit record.
  - From the redo position of the last checkpoint to the window start (the preparation before
    the window: the statistics, the warm-up and the priming), each window wrote 84 to 101
    full-page images of the copy.
  - In the window and the drain, 131 of 168 windows wrote at most 3 full-page images of the
    copy, and 37 wrote 24 to 43. The two windows with long events wrote 1 each.
  - The long events came at 1631 ms and 2712 ms, not with the first commits.
  - Thus the preparation before the window writes the images after the checkpoint, before the
    window. The slow flushes of the windows do not come with full-page images of the first
    commits.
- **Use of the outcome.** Neither rule holds, so the question of the disk goes to the
  developer, with these facts: H1 (the commits waited for the WAL flush), the two probes
  (0.3 ms slower after an idle span), and this run (at most 3 full-page images in most
  windows, 1 in each window with a long event, the images before the window). The run had a
  neighbor on the shared disk, and 75 windows of the class `IO:WalSync` against 17 in S2,
  which ran alone. No limit changes. The defect of the measure is recorded here. It needs no
  fix for item 17, because no latency run is left.
- **Correction of 2026-12-23, after the review.** The defect also makes the values of each
  later latency report not valid. Thus `qa/latency.js` no longer records the marks 1, K and
  2 × K, `first_commits`, `first_calls_ms` or `checkpoint_test`. It prints no line of the
  checkpoint test. The rules and their functions are removed from `qa/latency-core.js`. The
  record of the whole range and of the range before the window stays, because it needs no
  commit record. Its `commits` column has the same defect, and the comment in
  `qa/latency.js` says so.

### Pilot P of the capacity reference (2026-12-23)

Commit `86e1a70` of main (tag `run/p17-reference`), from a clean worktree, through the
adapter, `bench main-pilot-2026-12-23 --profile capacity --memory 1 --cache ref17
--max-seconds 6300 --cpuset 4,12 --runner-cpuset 5,13 --cgroup-parent bench.slice --max-load 8
--timeout 110 --deadline 120`. The capacity seeds changed at `be607c8` (item 9), so P built
new seeds. No other run used sds-01.

- **A first start that stopped.** At 16:31 CET the first start (run ID `15bfc09a`, no
  receipt) stopped after 53 s: the controller call `ssh ... touch .qa-runtime/go` passed its
  limit of 30 s (`spawnSync ssh ETIMEDOUT`). Thus the runner task waited for `go` and did no
  work: no `go` file, no database container, no service and no report stayed. Five ssh calls
  then took 0.14 to 0.18 s. The same command started again at 16:33. This start does not
  count as a run of P. The values come from the output of the controller and a read of the
  remote directory `/tmp/eventlog-qa-15bfc09a-...` (only `request.json` and an empty
  `worker.log`). That directory stays on sds-01: the adapter README gives no step to remove
  it.
- **The run.** Receipt `089ba93f` from 15:33:21 to 16:35:24 UTC (16:33 to 17:35 CET). The
  report from 15:33:29 to 16:35:23 UTC, 61.9 minutes. The seeds took 1,073 s (34 templates,
  four of 10,000,000 rows at 203 to 218 s each). Report
  `capacity/main-pilot-2026-12-23.json`, status `complete`, format 2.
- **R2: passed.** Exit 0, no problem, the label `reserved` at the start and the end, the CPU
  list `4,12` in effect at the start and the end, swap limit 0, health check `none`.
- **R3: passed.** `environment.generator` has `5,13`, the label `reserved`, no CPU of the
  database, its cgroup in `bench.slice`, and a CPU time (328,658 to 556,107,434 µs).
- **R4: not a reference, as planned.** `cache.templates_built` has 34 templates. Each other
  condition of R4 is true: the commit and the image inputs `fc1d26474a3a9171` are in the
  receipt, and each database container has `image.id`.
- **R5: class A conditions.** The receipt label is `alone`, with no neighbor seen.
  `environment.neighbors` gives −0.00005 CPU of other work in `bench.slice`: the generator
  counter has 0.19 s more than the slice counter. 1.9 package throttle events for each
  minute (not hot).
- **Cells.** 369 measurements, no SQL or consumer error (the 188,755 handled errors are all in
  `append-failing`, as designed). 37 measurements have a flag (one measurement can have
  two): `insufficient_p95_samples` (9, `append-failing`), `insufficient_p99_samples` (16,
  `append-failing` and `publish-fanout`) and `generator_limited` (21, the cells `ongoing-`,
  `unconfirmed-` and `unassigned-read-history` with 2 and 4 writers). The generator had its
  own pair with no quota, so `generator_limited` is a property of these cells, not of a
  shared CPU. No rerun.
- **Observed use.** The database used 3,312 s of CPU on `4,12` in 3,712 s (0.89 CPU on
  average, 1.94 CPU at most in one measurement). The generator used 556 s (0.15 CPU on
  average, 1.11 CPU at most in one measurement). The database was at its memory limit of
  1 GiB (peak 1,074 MB, 2,586,774 limit events, no OOM). The I/O pressure was full for 565 s
  of the 3,712 s. The cache volume `eventlog-bench-0355b3506048-ref17` is 39.7 GB.
- **Next.** R, the same command with the name `main-2026-12-23`, at the same commit. The
  seeds are complete, so R builds none, and it can take about 45 minutes.

### Capacity reference R (2026-12-23)

Commit `86e1a70` of main (tag `run/p17-reference`, the commit of P), from the same clean
worktree, through the adapter, the command of P with the name `main-2026-12-23`. Receipt
`805c26e7` from 16:46:26 to 17:29:42 UTC (17:46 to 18:29 CET). The report from 16:46:34 to
17:29:41 UTC, 43.1 minutes. Report `capacity/main-2026-12-23.json`. It is the reference of
`make bench-compare` until the next full run of main. Correction (2026-12-23): it is replaced
("Capacity reference R replaced").

- **R2: passed.** Exit 0, no problem, the label `reserved` at the start and the end, the CPU
  list `4,12` in effect at the start and the end, swap limit 0, health check `none`.
- **R3: passed.** `environment.generator` has `5,13`, the label `reserved`, no CPU of the
  database, its cgroup in `bench.slice`, and a CPU time (343,505 to 559,217,893 µs).
- **R4: passed.** Format 2, status `complete`, `cache.templates_built` empty, the receipt has
  the commit `86e1a70` and the image inputs `fc1d26474a3a9171`, and each database container
  has `image.id` (`sha256:1be59b7c...`).
- **R5: class A, alone.** The receipt label is `alone`, with no neighbor seen.
  `environment.neighbors` gives −0.00008 CPU of other work in `bench.slice`: the generator
  counter has 0.21 s more than the slice counter. 2.5 package throttle events for each minute
  (not hot). Each valid metric
  is a reference value.
- **Flagged cells (R4).** 369 measurements, no SQL or consumer error (the 189,075 handled
  errors are all in `append-failing`, as designed). 40 measurements have a flag, and one
  measurement can have two. In a flagged measurement, the metrics that its flag names are not
  valid in the reference (SOP 0006, step 6). No rerun replaces a cell.
  - `insufficient_p95_samples`: `append-failing` with 1, 2 and 4 writers (9 measurements).
  - `insufficient_p99_samples`: `append-failing` and `publish-fanout` with 1, 2 and 4 writers
    (18 measurements).
  - `generator_limited`: `ongoing-read-history-1000000-unfinished-10000`,
    `ongoing-read-history-10000000-unfinished-100000`,
    `unconfirmed-read-history-1000000-stuck-5000`,
    `unassigned-read-history-1000000-unfinished-10000` and
    `unassigned-read-history-10000000-unfinished-100000`, each with 2 and 4 writers
    (22 measurements: each measurement of these 10 cells. The cells of 10,000,000 rows have
    one repetition.) The generator used 0.96 to 1.12 CPU in them: it is one Node.js process,
    so it cannot use more than about one CPU. The generator had its own pair with no quota,
    so this flag is a property of these cells, not of a shared CPU. A new reference does not
    remove it. Three of the cells are in the profile `quick` (the cells of 1,000,000 rows with
    4 writers), so each `make bench-compare` of a quick run before a merge exits 1 with no
    verdict for them. The backlog item `capacity-generator-limited-reads` holds the work.
- **Spread of two full runs.** `make bench-compare REFERENCE=<R> REPORT=<P>`: 133 cells at the
  margin of 25 %, 0 flagged, 10 cells with a rate or a CPU for each event that is not valid
  (the `generator_limited` cells above). The target exits 1, because these 10 cells have no
  verdict. The compare gives no verdict for the item, because P built the seeds.

| Resource | Configured limit                                       | Expected peak                                        | Observed use (P / R)                                                                                                                                                                     |
| -------- | ------------------------------------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CPU      | Database `4,12`, no quota. Generator `5,13`, no quota. | Database 2 logical CPUs. Generator below 1 CPU.      | Average: database 0.89 / 0.95 CPU (3,312 s in 3,712 s / 2,463 s in 2,583 s), generator 0.15 / 0.22 CPU. Largest in one measurement: database 1.94 / 1.94 CPU, generator 1.11 / 1.12 CPU. |
| RAM      | Database 1 GiB, no swap (RFC 0071). Generator 2 GiB.   | Database 1 GiB. Generator below 1 GiB.               | Database at its limit in both: peak 1,074 MB, 2,586,774 / 1,683,428 limit events, no OOM. Generator: not recorded.                                                                       |
| Storage  | none. The adapter needs 50 GiB free.                   | 6 GiB for each seed of 10,000,000 rows, 5 such seeds | P built 4 seeds of 10,000,000 rows. The cache volume `ref17` is 39.7 GB after P. R added no template.                                                                                    |
| Time     | 6300 s for P and R, adapter timeout 110 minutes.       | unknown                                              | P 61.9 minutes (1,073 s of seeds), R 43.1 minutes.                                                                                                                                       |
| I/O      | none                                                   | unknown. One flush for each commit at the least.     | Database read 368 / 295 GB and wrote 438 / 228 GB. I/O pressure full 565 s / 339 s.                                                                                                      |

- **AI work.** Cycle 1 of 2026-12-23 at 16:24 (the start, P and its record): about 130k
  tokens (harness count of the agent). Cycle 2 of 2026-12-23 at 17:45 (R, the close and the
  corrections of the review): unknown, not counted. The cycles before 2026-12-23 at 16:24
  (the plan, the cause search, S1 and S2): unknown here. The estimate of the item was 400k to
  700k tokens for all of the item.

### Capacity reference R replaced (2026-12-23)

The reference `main-2026-12-23` (R) measured each reseeded load cell with lost statistics:
in 90 of 90 samples of the 10 reseeded load workloads, `reltuples` and `relpages` of
`consumer_queues` were 0 before the window. P lost them in 73 of 90. The seeds of option A
(`be607c8`) gave `consumer_queues` the statistics of a queue with work, but autovacuum
processed the templates after their build and removed them (RFC 0036, "OL3: revision of
2026-12-23, item 9 open again"). Thus these cells of R measured the plans of an empty queue,
not the seeds of `main`. The 12 recover samples have no such values.

- R is replaced. The next reference runs after the fix of item 9 and after the narrowing of
  option A to three cells, with the seed version `8443691e`: P `main-pilot-2026-12-23b` and R
  `main-2026-12-23b`, by R2 to R5, with the command of item 17. RFC 0036, "OL3: revision of
  2026-12-23, item 9 open again", gives the order and the stop rule: a sample of P or R with
  lost statistics stops R.
- Until then, `main-2026-12-23` is not a reference for a cell with option A. Its other cells
  measured seeds that the fix does not change, but the new seed version builds each seed
  again. R2 to R5 do not change.
- Done (2026-12-23): `main-2026-12-23b`, class A, is the reference ("Pilot P and capacity
  reference R, at the seeds of item 9").

### Pilot P and capacity reference R, at the seeds of item 9 (2026-12-23)

Commit `c44a376` of main (tag `run/p17-reference-2`; the narrowing of option A and the fix of
item 9 are `94d0dcc`), from a clean detached worktree with its own `node_modules`, through the
adapter, alone on sds-01, the command of item 17:
`bench <name> --profile capacity --memory 1 --cache ref17 --max-seconds 6300 --cpuset 4,12
--runner-cpuset 5,13 --cgroup-parent bench.slice --max-load 8 --timeout 110 --deadline 120`.
Before P, sds-01 had 454 GiB free on `/` (a read-only `df`). The adapter saw 53.3 GiB available.

| Run                        | Receipt    | Report, UTC                        | Templates built |
| -------------------------- | ---------- | ---------------------------------- | --------------- |
| P `main-pilot-2026-12-23b` | `85cffe7f` | 21:34:46 to 22:37:26, 62.7 minutes | 35, in 1,120 s  |
| R `main-2026-12-23b`       | `1c22ca23` | 22:37:58 to 23:20:58, 43.0 minutes | 0               |

P removed the templates of `b2b72539` in the volume `ref17` and built the seeds of
`8443691e`. Only the three seeds of option A have the suffix `_stats`
(`seed_8443691e_1_2_0_0_0_stats`, `_4_2_0_0_0_stats` and `_1_2_0_0_0_p10000_stats`).

**P.**

- **R2: passed.** Exit 0, status `complete`, format 2, no problem, the label `reserved` at the
  start and the end, the CPU list `4,12` in effect at the start and the end, swap limit 0, health
  check `none`.
- **R3: passed.** `environment.generator` has `5,13`, the label `reserved`, no CPU of the
  database, its cgroup in `bench.slice`, and a CPU time (324,910 to 555,265,699 µs).
- **R4: not a reference, as planned.** `cache.templates_built` has 35 templates. Each other
  condition of R4 is true: the commit `c44a376` and the image inputs `fc1d26474a3a9171` are in the
  receipt, and the database container has `image.id` (`sha256:1be59b7c...`).
- **R5: class A conditions.** The receipt label is `alone`, with no neighbor seen.
  `environment.neighbors` gives −0.00006 CPU of other work in `bench.slice`. 2.3 package throttle
  events for each minute (not hot).

**R, the reference of `make bench-compare`.** It replaces `main-2026-12-23`.

- **R2: passed.** As P.
- **R3: passed.** `5,13`, `reserved`, no CPU of the database, its cgroup in `bench.slice`, a CPU
  time (352,998 to 556,527,084 µs).
- **R4: passed.** Format 2, status `complete`, `cache.templates_built` empty, the receipt has the
  commit `c44a376` and the image inputs `fc1d26474a3a9171`, and the database container has
  `image.id` (`sha256:1be59b7c...`).
- **R5: class A, alone.** The receipt label is `alone`, with no neighbor seen.
  `environment.neighbors` gives −0.00008 CPU of other work in `bench.slice`. 3.1 package throttle
  events for each minute (not hot). Each valid metric is a reference value.
- **Flagged cells (R4).** 369 measurements, no SQL or consumer error (the 188,505 handled errors
  are all in `append-failing`, as designed). In a flagged measurement, the metrics that its flag
  names are not valid in the reference (SOP 0006, step 6). No rerun replaces a cell.
  - `insufficient_p95_samples`: `append-failing` with 1, 2 and 4 writers (9 measurements).
  - `insufficient_p99_samples`: `append-failing` with 1, 2 and 4 writers, and `publish-fanout`
    with 2 writers (12 measurements).
  - `generator_limited`: the same 10 cells as in `main-2026-12-23`, each with 2 and 4 writers
    (22 measurements): `ongoing-read-history-1000000-unfinished-10000`,
    `ongoing-read-history-10000000-unfinished-100000`,
    `unconfirmed-read-history-1000000-stuck-5000`,
    `unassigned-read-history-1000000-unfinished-10000` and
    `unassigned-read-history-10000000-unfinished-100000`. The backlog item
    `capacity-generator-limited-reads` holds the work.
  - No measurement of P or R has the flag `seed_statistics_lost`.
- **Spread of two full runs.** `make bench-compare REFERENCE=<R> REPORT=<P>`: 133 cells at the
  margin of 25 %, 0 flagged, 10 cells with a rate or a CPU for each event that is not valid (the
  `generator_limited` cells). The target exits 2, because these 10 cells have no verdict.

**The fix of item 9 held over the full runs.** In each of the 27 samples of the three cells with
option A in P and in R, `consumer_queues` had `reltuples` 1000 (4000 in `publish-fanout`) and
`relpages` 16 (62) before the window, and 0 sequential scans. P built the three templates at
about 21:36 UTC. R used them in windows from 22:39 to 23:11 UTC, up to about 95 minutes after
their build. With the old code, P lost the statistics in 73 of 90 samples and R in 90 of 90
("Capacity reference R replaced"). In some windows of these cells, autovacuum analyzed or
vacuumed `consumer_queues` while it had the rows of the window (12 autoanalyzes and 10
autovacuums in P and R together), as in the reference of item 9.

**Change against `main-2026-12-23`, for the record.** These are facts, not a verdict: the old R
measured other seeds.

| Cell (median CPU for each event, µs) | 1 writer: old / new | 2 writers    | 4 writers    |
| ------------------------------------ | ------------------- | ------------ | ------------ |
| `publish-single-group`               | 2211 / 1929         | 3015 / 2630  | 3523 / 2768  |
| `publish-fanout`                     | 9077 / 6026         | 10600 / 7330 | 10056 / 7248 |
| `publish-patterns-10000`             | 2222 / 1932         | 3024 / 2631  | 3498 / 2721  |
| `lifecycle-churn-100000`             | 2408 / 2493         | 2955 / 3028  | 3540 / 3699  |
| `publish-large-body`                 | 2306 / 2471         | 3080 / 3386  | 3554 / 4117  |
| `publish-churn-1000`                 | 2479 / 2643         | 3186 / 3476  | 3861 / 4292  |

- The three cells with option A cost 13 % to 34 % less than with the lost statistics of the old
  R.
- The cells that the narrowing took off option A cost 3 % to 16 % more than in the old R. In the
  old R, their seeds had the column statistics of the 1000 rows with 0 pages. Now they have the
  statistics of an empty queue from the seed. The cause of the difference is not measured. It is
  a fact for item 36 (`queue-plans-after-empty-analyze`).

| Resource | Configured limit                                       | Observed use (P / R)                                                                                                                       |
| -------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| CPU      | Database `4,12`, no quota. Generator `5,13`, no quota. | Average: database 0.88 / 0.96 CPU (3,318 s in 3,756 s / 2,468 s in 2,576 s), generator 0.15 / 0.22 CPU. Largest: 1.94 / 1.94, 1.11 / 1.12. |
| RAM      | Database 1 GiB, no swap. Generator 2 GiB.              | Database at its limit in both: peak 1,074 MB, 2,529,498 / 1,684,779 limit events, no OOM. Generator: not recorded.                         |
| Storage  | none. The adapter needs 50 GiB free.                   | The cache volume `ref17` is 39.7 GB after R. 454 GiB free on `/`.                                                                          |
| Time     | 6300 s for P and R, adapter timeout 110 minutes.       | P 62.7 minutes (1,120 s of seeds), R 43.0 minutes.                                                                                         |
| I/O      | none                                                   | Database read 358 / 295 GB and wrote 435 / 228 GB. I/O pressure full 595 s / 334 s.                                                        |

- **AI work.** Not counted for this cycle.

### The reference after the NUMERIC key (2026-12-25)

- `main-2026-12-25` (`b36805e`, seeds `a6e6e1bc`, class A, 44.7 minutes) is the reference for that
  commit only. The token of the notification channel changed the text of the seeds in
  `qa/capacity.js`, so `make bench-compare` refuses it for a later `main`.
- **`main-2026-12-25b` was the reference of `make bench-compare` until 2026-12-26:** `fd79b95` (tag
  `run/channel-token-reference`), seeds `1b76426e`, class A, 378 measurements, no environment
  problem, no template built, 44.6 minutes, receipt `c6aa53bb`. The receipt of its pilot
  `main-pilot-2026-12-25b` is `fba50484`. Against the pilot: 136 cells, 1 flagged (the timeouts of the
  statistics read), 7 with no verdict.
- The order was a mistake: the reference must come after the last planned change of the seeds.
- Against its pilot: 136 cells, 2 flagged. `publish-unassigned` at 1 writer moves between two levels
  (1,213 to 1,735 µs of CPU for each event), also with the UUID key. The statistics read at 4 writers
  has timeouts in each run (RFC 0056).
- `generator_limited`: 6 cells, not 10. The unassigned list with the `NUMERIC` key is slower, so the
  generator is no longer its limit.

### Generator work of a list read (2026-12-26)

Decided by Claude Code, not reviewed by the developer. Backlog item
`capacity-generator-limited-reads`.

- **Cause.** A list gives 100 rows with four timestamps each, and `pg` makes a `Date` of each one.
  The generator does not use them. In a local probe (PostgreSQL 18.6, 100 rows of the form of
  `consumer_queue_read_ongoing`, 3 rounds of 2,000 reads, on a machine with other work), a read took
  615 to 835 µs of generator CPU, and 285 to 358 µs when the values stay text.
- **Change.** `readList` in `qa/capacity.js` keeps the values as text. The server does the same work
  and sends the same bytes. More generator processes are not necessary for this.
- **Effect on a comparison.** The latency of a read no longer contains this conversion. Thus the
  read cells of an older report are not comparable, and the change needs a new reference. The new
  reference must also show that the flag `generator_limited` is away.

### The reference after the limits and the read of the paces (2026-12-26)

- **`main-2026-12-26` is the reference of `make bench-compare` now:** `db8e06d` (tag
  `run/limits-and-paces-reference`), seeds `1b76426e`, 378 measurements, no environment problem, no
  template built, 44.5 minutes, receipt `d3645b1d`. Its pilot `main-pilot-2026-12-26` built the 35
  templates and took 65.6 minutes (receipt `0a4c0de8`).
- **Against its pilot:** 136 cells, 1 flagged, 0 with no valid rate or CPU for each event. The flagged
  cell is the statistics read at 4 writers: each call has a timeout, as in each earlier run
  (RFC 0056).
- **No measurement of P or R has the flag `generator_limited`.** The generator used at most 0.72 CPU,
  and up to 1.05 in the reference before. The list reads now have 11 % to 17 % more reads for each
  second in the cells that had the flag for `ongoing` and `unconfirmed`: for example, 4,367 and 4,828
  with 2 and 4 writers, against 3,911 and 4,328. This is not a change of the database.
- **Against `main-2026-12-25b`:** no cell is slower by the margin of 25 %. The 7 cells with the flag
  in the old report have no verdict.

### Capacity of the release 0.1.0 (2026-12-30)

`release-010-2026-12-30` at `da7f539` against `main-2026-12-26`, with the command of the reference and
its own cache `rel010`. Receipt `421f8ff7`, 378 measurements, 44.4 minutes, no template built. Its
pilot `release-010-pilot-2026-12-30` (receipt `233440f9`) built the seeds. The seed version is the same.

- **No rate, CPU use or error count is worse by the margin of 25 %.** The largest loss of rate is
  6 % (`lifecycle-history-10000000` with 4 writers), and the largest increase of CPU for each
  event is 4 %, in the same cell. The median change of the CPU is below 1 %.
- **`make bench-compare` exits 1:** 16 of 136 cells have a flag, the same 16 in the pilot.
  - 15 cells are the five workloads of the open dead letters. Their plans with an aggregate or
    with no filter now have an incremental sort. This is the decided order of RFC 0053: the group
    is the last key, so rows with the same time always have the same order. The read of one quiet
    aggregate has 9 more buffers (18 to 27, and 24 to 33), which is more than the margin. It takes
    0.017 to 0.019 ms, against 0.016 ms. The rates changed by -2 % to +4 %.
  - 1 cell is the statistics read with 4 writers: each call has a timeout, as in the reference.
- **The reference of `make bench-compare` stays `main-2026-12-26`,** until a full run of main with
  this version. That run will have the new plans.

## Session of 2026-12-24: decision of M21, the disk of a latency result

On 2026-12-24 the developer wrote in the session: "point 3 I leave to ask you to review and
formulize according to expected outcome ... it's ofc important that we can trust the results of
the benchmarks, but you need to set up the harness to esnure that the best we can in this regard
pls". Point 3 is M21. Thus the technical decision is delegated. Claude Code made it. The developer
did not review the details.

**Decision: (a) and (c), computed by the harness.** A latency report gives its own class. A
reference needs a host with no other run seen. Each other result is an upper bound. Option (b), a
disk of its own, needs a change on sds-01, so it is out.

These rules are committed before the first run that they judge. No rule or limit changes after a
run. No earlier timeout or validity limit changes.

### Rules of the trust in a latency result

- **T1, class.** The report has `trust`: the class, the reasons and the evidence.
  `runClass` in `qa/latency-class.js` computes it. No option sets it. A value that is not known
  gives the weaker class.

  | Class         | When                                      | What the result can claim                                                                                                                                                 |
  | ------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `reference`   | Each condition of the table below is true | Each conclusive comparison: its latency, its throughput and its paired ratios                                                                                             |
  | `upper bound` | The run completed. Each other case.       | The latency is an upper bound and the throughput a lower bound. The paired ratios of a conclusive comparison stay usable (T5). A comparison with another run is no proof. |
  | `none`        | The run did not complete.                 | Nothing. The measurements before the stop are records.                                                                                                                    |

  | Condition of `reference`                                                                         | Source of the limit                          |
  | ------------------------------------------------------------------------------------------------ | -------------------------------------------- |
  | No long event is `disk-limited` (from V2 on, T5)                                                 | T5                                           |
  | `environment.problems` is empty, and the commit has no local change                              | R2, R4                                       |
  | The database is `reserved` at the start and the end                                              | R2                                           |
  | The generator is `reserved` and can use no CPU of the database                                   | R3                                           |
  | No other container with the label `eventlog.qa.run` at the start, at the end, or started between | R5, `alone`                                  |
  | The label of the receipt, when the adapter gives it, is `alone`                                  | R5                                           |
  | The neighbor CPU share is at most 5 % of one CPU                                                 | R5, S4 of RFC 0065                           |
  | At most 5 package throttle events for each minute                                                | R5                                           |
  | The other cgroups write at most 31,989,760 bytes and 920 operations for each 10 s of the run     | S3 of RFC 0065, as a mean over the run       |
  | Each window has its WAL flush times and its disk counters                                        | T2: a disk that is not measured is not known |

- **T2, the disk is measured.** Each window records:
  - The WAL flushes of PostgreSQL and their time (`pg_stat_io`). `track_wal_io_timing` is on in
    the benchmark container only. Each writer reports its counters before the window and after the
    drain (`pg_stat_force_next_flush`), so the change is of the window.
  - The device of the database, from `io.stat` of its cgroup, and the counters of that device in
    `/proc/diskstats`: the writes, the flushes and their times. The generator reads them each
    10 ms, and at the end of each late call. The read adds no work to the database.
  - The writes and the CPU time of the other cgroups (`signalCounters`, RFC 0065).
- **T3, the cost of the timing.** Before the templates, `pg_test_timing` gives the time of one
  clock read in the container. `track_wal_io_timing` goes on only when that time is at most
  100 ns. A commit makes about 4 reads (one write, one flush), so the cost is at most 0.4 µs,
  0.05 % of the steady commit of 0.80 ms ("Probe of the first commit after an idle span"). Above
  the limit, the timing stays off, the flush times are not known, and the class is `upper bound`.
- **T4, attribution.** A long event (R1) is `disk-limited` when each of these is true:
  - It has no error, or a time limit ended it: SQLSTATE 57014 or 55P03, or it is unfinished.
  - At least 3 samples are in its open time. In more than half of them, the backend that it waits
    for (or its own backend) waits for the WAL flush: `IO:WalSync` or `LWLock:WALWrite`.
  - The device was slow in its open time, in its flushes or in its writes. Slow means a mean time
    above 10 ms, and a total time of at least half of the open time. The largest commit in the two
    probes of 2026-12-23 was 7.84 ms, and a commit has one write and one flush.
  - When only the writes were slow, the database wrote less than half of the bytes of the device in
    the window. Otherwise the writes of the database can be the cause.

  The open time starts at the release of the fixture lock for a call that started before it. A
  value that is not known gives no attribution. The samples alone are not sufficient: more WAL
  from a change of the code also gives `IO:WalSync`, with many fast flushes. The attribution says
  that the disk was slow. It does not say who made it slow.

  Correction before the first run on sds-01: the first text of T4 (`b5bffc7`) read only the
  flushes. A run on the workstation, a check of the mechanics and not a measurement, had 6 windows
  with long events of 105 to 187 ms. In 21 of the 21 events, more than half of the samples waited
  for the WAL flush. The flushes of the device took 0 to 5 ms, but its writes took 18 to 105 ms
  each: other work wrote 54 to 134 MB in that time. A WAL flush also waits in this queue of writes.
- **T5, status.** `status` of the report has one of these values:

  | Status         | When                                                                    | Exit |
  | -------------- | ----------------------------------------------------------------------- | ---- |
  | `complete`     | Each window completed, with no `disk-limited` long event and no problem | 0    |
  | `disk-limited` | Each window completed, and a long event is `disk-limited`               | 1    |
  | `disk-limited` | A write failed, and each failed call of its window is `disk-limited`    | 1    |
  | `not valid`    | Each window completed, and `environment.problems` is not empty          | 1    |
  | `failed`       | Each other stop                                                         | 1    |

  - A completed run with a `disk-limited` window exits 1, and its class is at most `upper bound`.
    Its conclusive comparisons keep their paired ratios. This is the rule from V2 on. V1 started
    with the earlier rule (`bf4b373`): exit 0, and the class `reference` was possible. V1 had no
    `disk-limited` window, so the two rules give the same result for it.
  - A write failure always exits 1 and has the class `none`. The attribution names its cause. It
    never makes a pass.
  - A comparison with a `disk-limited` window is inconclusive, in each class. No run replaces it.
    This is a new reason, so the validity gets tighter.
  - The paired ratios stay usable with neighbors, because the two sides of a pair run one after
    the other on the same host, in alternating order. The spread limit of 20 % rejects a load that
    changes between the pairs. Evidence: S2 (alone) and the test of the checkpoint (1.09 CPU of
    neighbors) have the same 56 whole-write windows. With neighbors, the throughput of a window
    was 0 to 17 % lower, 9 % at the median. The 5 median ratios with no held lock differ by at
    most 1.3 %. The 2 ratios with a held lock differ by 5.9 % and 2.2 %.
- **T6, comparison.** `BASELINE` is the only comparison of two latency runs. The report has
  `historical_ajv.proof`: true only when the two runs have the class `reference`. Otherwise it is
  false with the reasons, and the run prints "not a proof". A report with no class has no proof.
- **T7, a request for a reference.** `make bench-latency CLASS=reference` (`--class reference`)
  does not set the class. It refuses the start, with the reasons, when a condition of T1 that is
  known then is false: the reservation, the generator, another QA container, or a local change.
  It does not wait, and it takes no lock. A run that starts and does not get the class at the end
  exits 1 with the reasons. The adapter refuses before the transfer when it sees a neighbor.

### Why the cause search ends

The search asked why a flush of sds-01 is slow. The answer changes no action that is available:
a disk of its own is out, and no limit changes. T2 and T4 now measure each slow flush, so a report
says when the disk limited it. If the cause is a neighbor, T1 gives the weaker class. If the disk is
slow with no neighbor, T5 fails the run and does not give it the class `reference`. Thus a result
does not need the cause.

### Runs of the verification

At most 3 latency runs through the adapter on sds-01, with the database on `7,15` and the
generator on `6,14`:

- **V1:** `--class reference`, with no other run. It passes the verification when the class agrees
  with the evidence, also when the class is not `reference`.
- **V2:** no `--class`, with a `bench` run on `4,12` and `5,13` as the neighbor. It uses the volume
  of the cache `ref17`, the profile `capacity` and only the `append-`, `publish-` and
  `lifecycle-history-` workloads. It starts first. The expected class is `upper bound`.
- **V3:** only after a defect of the harness in V1 or V2. It does not replace a result that a
  limit rejected.

### Verification runs V1 and V2 (2026-12-25)

Both runs used the adapter, with the database on `7,15`, the generator on `6,14` and the
reservation active. V3 was not necessary. Times are UTC of 2026-12-24.

- **V1: status `complete`, class `reference`, exit 0.** Commit `bf4b373` (tag `run/latency-v1`),
  `latency --class reference`, 23:02 to 23:15, 12.7 minutes. Receipt `3df1bf8f`, label `alone`.
  Report `latency/m21-v1-reference-2026-12-25.json`.
  - 168 windows, no long event, 14 of 14 comparisons conclusive.
  - The evidence: 0 CPU of neighbors, 0.9 package throttle events for each minute, and 222,048
    bytes and 5.8 writes of other cgroups for each 10 s. A few seconds
    before the start, the load average of the host was 9.07 with no QA container. `dockerd` and
    `containerd` used the most CPU then. The cause of the load was not examined.
- **V2: status `disk-limited`, class `upper bound`, exit 1, as T1 and T5 require.** Commit `f5bb12f`
  (tag `run/latency-v2`), 23:32 to 23:45, 13.4 minutes. Receipt `7caa52f2`, label `with neighbors`.
  Report `latency/m21-v2-neighbor-2026-12-25.json`.
  - The neighbor was a `bench` run (receipt `196fd708`, report
    `capacity/m21-v2-neighbor-2026-12-25.json`, 23:31 to 23:50). It built no template of `ref17`:
    the seed version of the commit is the version in the volume, `8443691e`.
  - Each write succeeded. 20 windows had 84 long events of 101 to 525 ms. 77 events in 17 windows
    are `disk-limited`: 69 by slow writes and 8 by slow flushes of the device.
  - 7 events have no attribution: 4 had fewer than 3 samples, because the window was at its limit of
    100, and in 3 at most half of the samples waited for the flush.
  - 7 of 14 comparisons are conclusive.
  - The evidence: 0.90 CPU of neighbors, 30.8 package throttle events for each minute, and 718 MB
    and 8,954 writes of other cgroups for each 10 s.

| Value of a window (median / largest) | V1             | V2             |
| ------------------------------------ | -------------- | -------------- |
| Mean WAL flush, `pg_stat_io`         | 0.26 / 0.52 ms | 0.33 / 5.99 ms |
| Mean flush of the device             | 0.24 / 0.27 ms | 0.27 / 3.65 ms |
| Mean write of the device             | 0.13 / 0.16 ms | 0.17 / 6.86 ms |
| p99 of the calls                     | 2.5 / 8.5 ms   | 3.7 / 30.8 ms  |
| Reads of the device by the generator | 7 / 11 ms      | 10 / 32 ms     |

- **The cause, for V2.** The slow WAL flushes came with the writes of a neighbor in the queue of the
  device. Most of the time the flush command itself was fast. This does not show the cause of the
  long events of the earlier runs alone (L1, S2): they have no counters of the device, and V1 had
  no long event.
- **The absolute values need the class.** A window of V2 had 1 to 93 % less throughput than the
  same window of V1, 12 % at the median. The p99 has a value in 153 of the 168 windows of V2: the
  others had fewer than 1000 calls.
- **The paired ratios of the conclusive comparisons agree.** The 7 median ratios of V2 differ from
  V1 by at most 3.7 %. The inconclusive ones differ by up to 35 % (`shared-4-held`, 1.668 against
  1.239), and the validity rules rejected each of them.
- **Cost of the instruments.** One clock read took 13.3 ns in V1 and 13.5 ns in V2. A read of the
  device took 23 µs (V1, median), so 0.2 % of the window in the generator.

| Resource | Configured limit                                       | Observed use (V1 / V2)                        |
| -------- | ------------------------------------------------------ | --------------------------------------------- |
| CPU      | Database `7,15`, no quota. Generator `6,14`, no quota. | Database 664 / 603 s, generator 48 / 47 s.    |
| RAM      | Database 1 GiB, no swap. Generator 2 GiB.              | Database peak 237 MB in both, no limit event. |
| Storage  | none                                                   | Reports of about 9 MB each.                   |
| Time     | Adapter timeout 25 minutes                             | 12.7 / 13.4 minutes.                          |
| I/O      | none                                                   | Database wrote 7.5 / 6.5 GB.                  |

**Not verified:** a failed write with the attribution on a real run, and the refusal of
`--class reference` by the adapter with a real neighbor. Unit tests cover both. The harness refused
a reference on the workstation, with other QA containers.

## Host commands

Each line is from the Ubuntu real-time guide and the systemd manual, changed for sds-01.
Claude Code ran them on sds-01 on 2026-12-12, with the approval of the developer: the four
lines of step 1 at about 18:35 as one `sudo` call, and the restore at about 23:57 as one
`sudo` call. The read-back lines and the test containers ran without `sudo`. They and the
receipts of the runs showed the expected CPU lists ("Session of 2026-12-12: outcome"). Run
the lines only when `docker ps --filter label=eventlog.qa.run` shows no container: a
database container of a run in progress moves to other CPUs.

```sh
# 1. Reserve (one session; a reboot removes it).
sudo systemctl set-property --runtime bench.slice  AllowedCPUs=4-7,12-15
sudo systemctl set-property --runtime system.slice AllowedCPUs=0-3,8-11
sudo systemctl set-property --runtime user.slice   AllowedCPUs=0-3,8-11
sudo systemctl set-property --runtime init.scope   AllowedCPUs=0-3,8-11

# 2. Read back (no sudo).
cat /sys/fs/cgroup/system.slice/cpuset.cpus.effective   # 0-3,8-11
cat /sys/fs/cgroup/user.slice/cpuset.cpus.effective     # 0-3,8-11
cat /sys/fs/cgroup/init.scope/cpuset.cpus.effective     # 0-3,8-11

# 3. Prove the slice with three short containers (no sudo).
#    a. In the slice, no CPU list: must show the CPUs of the slice.
docker run --rm --cgroup-parent bench.slice --entrypoint grep \
  eventlog-qa-postgres:local Cpus_allowed_list /proc/self/status   # 4-7,12-15
#    b. In the slice, with the CPU list of the database.
docker run --rm --cgroup-parent bench.slice --cpuset-cpus 4-6 --entrypoint grep \
  eventlog-qa-postgres:local Cpus_allowed_list /proc/self/status   # 4-6
#    c. Outside the slice: must show the other CPUs.
docker run --rm --entrypoint grep \
  eventlog-qa-postgres:local Cpus_allowed_list /proc/self/status   # 0-3,8-11

# 4. No user process on the reserved CPUs (kernel threads are expected).
ps -eLo psr,comm | awk '$1>=4 && $1<=7 || $1>=12' \
  | grep -v -E 'kworker|ksoftirqd|migration|idle_inject|cpuhp|rcu'
```

- Line 3a is necessary. A container with `--cpuset-cpus 4-6` gets 4-6 also when the slice
  has no CPU list, because the parent of the slice is the root. Only 3a proves the slice.
- If 3a shows `0-15`: systemd did not apply the setting to the new slice. Then run
  `sudo systemctl set-property --runtime bench.slice AllowedCPUs=4-7,12-15` again while a
  container is in the slice, or leave it: 3b and 3c are the two that the runs need.
- `Cpus_allowed_list` is used because the cpuset file can be absent in a container cgroup
  with no CPU list.

Restore, only when no container with the label `eventlog.qa.run` is on sds-01, also after a
queue that stopped early:

```sh
sudo systemctl set-property --runtime system.slice AllowedCPUs=0-15
sudo systemctl set-property --runtime user.slice   AllowedCPUs=0-15
sudo systemctl set-property --runtime init.scope   AllowedCPUs=0-15
sudo systemctl set-property --runtime bench.slice  AllowedCPUs=0-15
cat /sys/fs/cgroup/system.slice/cpuset.cpus.effective   # 0-15
```

- Without a restore, the setting stays until a reboot. The other services keep 8 of 16
  threads, and the adapter refuses a benchmark with no slice.
- After the restore, the drop-in directories of the units stay in
  `/run/systemd/system.control/` until a reboot, with `AllowedCPUs=0-15`.
- Not set tonight (M7): `no_turbo`. If the developer wants it:
  `echo 1 | sudo tee /sys/devices/system/cpu/intel_pstate/no_turbo`, restore with `echo 0`.
  All services then run up to 22 % slower.

## Later: which level gives the gain

Not necessary for a valid run, because each run has its own control. One read step
(`dead-letter-sort`, `SIZES=1`), one write step (`attempt-checkpoint`) and one CPU share step
(`job-interval`) run at level 0, at level 1 and at level 2, two times each. The read step
also runs once at 0.5 CPU with the calibration of today: that run divides the effect of the
quota from the effect of the calls. Each run gets a row here, with the spread of its
controls and its environment record. The limits above are then set, before the first
measured run.

Before that, one test measures 60 s three times: the host with no benchmark container, an
idle database container with the health check, and one without it. It gives the CPU of the
container and of the Docker daemons.

## Questions for the developer

A question with no answer in 30 minutes takes its recommendation (rule of 2026-12-11).

| #   | Question                                                                                                                                                                                                                                                                                                                                     | Answer                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | Reserve cores 4 to 7 of sds-01 for one session?                                                                                                                                                                                                                                                                                              | Yes, with `--runtime` only. Claude Code runs the `sudo` lines on sds-01, with the approval of the developer (2026-12-12).                                                                                                                                                                                                                                                              |
| M2  | One acceptance set tonight, and the ladder of all levels later?                                                                                                                                                                                                                                                                              | Yes (2026-12-12). Changed on 2026-12-16 (issue #18): a comparison of the levels runs only when its result changes a decision or the trust in a validity rule (SOP 0019).                                                                                                                                                                                                               |
| M3  | Let `eidr-c`, `r55-run1` and `r55-run2` end with the method of before, and take `main-ref` out of the queue?                                                                                                                                                                                                                                 | Yes. `main-ref` leaves the queue (2026-12-12).                                                                                                                                                                                                                                                                                                                                         |
| M4  | Step comparisons with no CPU quota, on `CPUSET=4-6`?                                                                                                                                                                                                                                                                                         | Yes (2026-12-12).                                                                                                                                                                                                                                                                                                                                                                      |
| M5  | Stop the health check after the start?                                                                                                                                                                                                                                                                                                       | Yes (2026-12-12).                                                                                                                                                                                                                                                                                                                                                                      |
| M6  | Keep 1 GiB where the data is larger?                                                                                                                                                                                                                                                                                                         | Yes (2026-12-12). Changed on 2026-12-16 (issue #16): 1 GiB stays the default, and `MEMORY` sets another size. The mark `at_memory_limit` says only that the database tried to go above `memory.max`. It does not say that the times are disk times. On 2026-12-22 (RFC 0071) 1 GiB stays: the capacity read with 1,000,000 rows was equally fit at 1 GiB and 4 GiB, and I/O-sensitive. |
| M7  | Turbo off for the night?                                                                                                                                                                                                                                                                                                                     | No. Turbo stays on. The thermal counters and the frequency are recorded (2026-12-12). The session had no thermal throttle event.                                                                                                                                                                                                                                                       |
| M8  | The database size in capacity and latency runs: 0.5 CPU, one core (`4,12`), or two cores?                                                                                                                                                                                                                                                    | `4,12`, no quota (2026-12-16, issue #12). Without `CPUSET`, the default stays 0.5 CPU and 1 GiB. The memory size of the capacity reference is 1 GiB (RFC 0071, 2026-12-22).                                                                                                                                                                                                            |
| M9  | The adapter runs `make`, and RFCs give `make` commands?                                                                                                                                                                                                                                                                                      | Later. Recommendation: yes.                                                                                                                                                                                                                                                                                                                                                            |
| M10 | Root for the adapter?                                                                                                                                                                                                                                                                                                                        | No (2026-12-16, issue #15). Only one sudoers rule for the entry point of `qa/host/`. Not installed: the install needs the approval of the developer.                                                                                                                                                                                                                                   |
| M11 | Change ADR A09 to require an environment record?                                                                                                                                                                                                                                                                                             | Yes (2026-12-16, issue #18). ADR A09 names the environment record, and SOP 0019 gives the evidence and the rules.                                                                                                                                                                                                                                                                      |
| M12 | Make the reservation permanent?                                                                                                                                                                                                                                                                                                              | No. A reservation for each session (2026-12-16, issue #15), by the service of `qa/host/` with a lease. Until its install, the `sudo` lines of "Host commands".                                                                                                                                                                                                                         |
| M13 | Find what the Docker daemons do with 1.5 cores?                                                                                                                                                                                                                                                                                              | Later. Recommendation: yes, apart from this work.                                                                                                                                                                                                                                                                                                                                      |
| M14 | RFC 0057: a method 3 for `attempt-checkpoint` on reserved CPUs, with smoke 3 and then run c?                                                                                                                                                                                                                                                 | Yes (2026-12-12). The acceptance run of this step is smoke 3, with the gate numbers of method 2.                                                                                                                                                                                                                                                                                       |
| M15 | RFC 0035: `due-drain` on `CPUSET=4-6` with no quota?                                                                                                                                                                                                                                                                                         | Yes (2026-12-12). The limit of 750 ms stays. "0.5 CPU" moves to "Not measured".                                                                                                                                                                                                                                                                                                        |
| M16 | RFC 0056: a fourth run of `event-id-reads` with the new method?                                                                                                                                                                                                                                                                              | No answer in 30 minutes, so the recommendation applies: decide after run c, and no fourth run tonight.                                                                                                                                                                                                                                                                                 |
| M17 | RFC 0053: is run c necessary?                                                                                                                                                                                                                                                                                                                | No, by the rule of RFC 0053 (2026-12-12): at size 10, each design is on the same side of the upper limit in runs a and b (RFC 0053, "Validity of runs a and b").                                                                                                                                                                                                                       |
| M18 | A local proof on the workstation: `make check-make-deep` and two short `make bench-micro` runs?                                                                                                                                                                                                                                              | Yes (2026-12-12). They prove the mechanics only, and they are not results.                                                                                                                                                                                                                                                                                                             |
| M19 | What is change 10 of `due-drain`?                                                                                                                                                                                                                                                                                                            | After `retire`, the harness deletes the rows of the group from `consumer_queues`, `aggregates` and `log`, with the triggers off (2026-12-12).                                                                                                                                                                                                                                          |
| M20 | A new rule for the memory mark, and a larger memory size for the cells with 100,000 rows and more?                                                                                                                                                                                                                                           | Partly (2026-12-16, issue #16). The mark says only "at the memory limit". The report gives the facts (limit events, refaults, reclaim, I/O, stall) apart from an interpretation. A new OOM kill fails a run. The memory calibration (RFC 0071, 2026-12-22): the capacity reference keeps 1 GiB. A cell of 10,000,000 rows was not measured.                                            |
| M21 | The latency smoke on sds-01 shares the disk with other work, and its commits waited for the WAL flush (H1). What does a latency result need? Options: (a) a latency reference only with no other run on sds-01, (b) a disk of its own for the database (a change on sds-01), (c) label each latency result with neighbors as an upper bound. | (a) for a reference and (c) for each other run, computed by the harness (2026-12-24). The developer delegated the decision and did not review the details. (b) needs a host change, so it is out. The cause search ends ("Session of 2026-12-24: decision of M21, the disk of a latency result").                                                                                      |

## GitHub issues in review (2026-12-15)

The developer opened these issues for this RFC. Each has the label `review` and a review
comment: the source claims are verified, and the decision stays with the developer (SOP 0018).

| Issue                                                  | Topic                                     | Question | Decision for the developer                                 | Outcome (2026-12-16)                                                                                                                                                                               |
| ------------------------------------------------------ | ----------------------------------------- | -------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#8](https://github.com/superhero/eventlog/issues/8)   | Isolated scenarios, no old commits        | —        | Accept the convention for SOP 0006.                        | Accepted. SOP 0006 "Scenarios" (`9441f13`); the micro steps without the old commit (`454b970`). A new item tracks the ratio of an idempotent hit.                                                  |
| [#10](https://github.com/superhero/eventlog/issues/10) | Estimates of process time and AI work     | —        | The form of an estimate.                                   | Accepted. RFC 0064 and the `Estimate` rule of the backlog (`005bd96`).                                                                                                                             |
| [#11](https://github.com/superhero/eventlog/issues/11) | Capacity across CPU and RAM profiles      | —        | The values of the pilot matrix.                            | Accepted as a backlog item, with the pilot values 1, 2 and 4 cores and 1 and 4 GiB (`1e34ffe`).                                                                                                    |
| [#12](https://github.com/superhero/eventlog/issues/12) | Reserved CPUs for capacity and latency    | M8       | The reference profile.                                     | M8 is `4,12` with no quota. `make bench` and `make bench-latency` take a CPU list (`f82ed3c`). On sds-01 the micro and capacity smokes passed; the latency smoke failed ("Session of 2026-12-16"). |
| [#13](https://github.com/superhero/eventlog/issues/13) | Sustainable capacity                      | —        | The steady-state criteria, before a run.                   | Accepted as a definition, RFC 0065 (`3fffc4a`). No criterion has a value yet.                                                                                                                      |
| [#14](https://github.com/superhero/eventlog/issues/14) | Compatible reports in a comparison        | —        | The fields of the compatibility contract.                  | Accepted. `make bench-compare` compares only reports with the same conditions (`00f6706`).                                                                                                         |
| [#15](https://github.com/superhero/eventlog/issues/15) | A service for the reservation             | M10, M12 | A reservation for each session, and the install on sds-01. | The service and its stub test (`a76c0fc`), the SOP 0019 section (`cb466f9`), and ShellCheck in `make lint` (`d693de1`). Not installed: a backlog item.                                             |
| [#16](https://github.com/superhero/eventlog/issues/16) | Memory size and resource estimates        | M6, M20  | The rule for the memory mark.                              | The memory facts, the narrow mark and the OOM kill rule (`0546b46`). The memory size stays open: a backlog item.                                                                                   |
| [#17](https://github.com/superhero/eventlog/issues/17) | The cost of the instruments               | —        | The evidence that each run must have.                      | The `host` collector (`9583219`), shown in the sds-01 smokes. The cost comparison is a backlog item.                                                                                               |
| [#18](https://github.com/superhero/eventlog/issues/18) | The start gate and the validity procedure | M2, M11  | SOP 0006 or a new SOP, and a smaller ladder.               | SOP 0019, the gate and ADR A09 (`cb3afce`); the rule (`ac23349`) and the limit of 5 % from the pilot (`375ed2b`).                                                                                  |

`d48c637` added this table for all issues.

### Validity of each metric in a comparison (2026-12-22, issue #14)

`compareReports` gives each metric of a cell a validity, from the flags of its measurements
(`flagRules` in `qa/capacity-core.js`). SOP 0006, step 6, has the table of the 10 flags.

- **Rule:** one sample with a flag is sufficient, in the reference or in a report. A rerun in
  the same comparison does not replace it. RFC 0036 (L1) and RFC 0055 replace a sample that is
  not valid. The comparison is stricter, so it needs no rule for which reports count.
- **Verdict:** a metric that is not valid gets no change and no margin flag. `make
  bench-compare` exits 1 when a rate or a CPU time for each event is not valid. It only shows
  the p95 and the p99, so they do not change the status. `MODE=profile` keeps its status.
- **New metric:** the p99 shows beside the p95, so `insufficient_p99_samples` has a metric.
  The p50 is not compared.
- **`cpu_quota_saturated`:** it makes only the latency not valid, as SOP 0006 and
  `tests/event-capacity.feature` say. RFC 0055 also made the rate void for its comparison. At
  0.5 CPU, 315 of 357 load samples of the reference of 2026-11-29 have this flag, so the same
  rule here leaves no verdict.
- **Not covered:** a recovery measurement records no flags, so its time is always valid.
  `append-failing` has no commit latency, so its p95 and p99 are never valid. No automated
  test runs `qa/capacity-compare.js`.
- **Evidence:**
  - `make lint` (189 s) runs `qa/capacity-core.test.js`: one test for each flag, a flag with
    no rule, a clean cell, a mixed cell and a rerun. 93 tests passed.
  - Four mutations each failed the tests: no guard on the rate change (6 tests), no rule for
    `generator_limited` (2), no default for a flag with no rule (1), and no default for a row
    with no flags (2).
  - The format 2 smoke of 2026-12-16 compared with itself exits 0: 24 cells, 0 flagged, 0
    with a rate or a CPU time that is not valid, and 10 lines with `NOT VALID:
    insufficient_p99_samples`. With `generator_limited` in one sample of a copy, the cell
    prints with `NOT VALID: generator_limited in report 1 (rate, cpu/event, p95, p99)`, the
    hint gives `ONLY=append-distinct`, and the recipe fails.
  - `make check` passed (682 s).
- **Work:** AI work about 140k tokens for the plan; the implementation is not measured. The
  estimate was 60k to 120k tokens.

## Not measured

- The level 3 commands.
- The cost of the health check with no other change. The paused share fell from 12.28 % to
  0.12 % of one core with three changes together, but only the health check adds processes
  to an idle container.
- What the Docker daemons of sds-01 do with about 1.5 cores when no benchmark runs.
- Why the times on sds-01 are about 5 times the times of the earlier host (RFC 0035). The
  outcome of the session gives a factor of about 6 for one drain cell, for three causes
  together.
- The CPU credits of a burstable RDS class.
- The effect of the temperature and the frequency on a run. The session had no thermal
  throttle event. Since RFC 0072, each record gives them for the span of a run, but no run
  measured their effect.
- The cost of the event loop monitor and of `pg_stat_statements` in the capacity run (RFC 0072,
  item `capacity-monitor-cost`).
- A CPU list without the reservation (level 1 alone). One smoke of 7 s is not a measurement.
- Which of the three changes of the session gives the narrower controls.

## Decision

Accepted on 2026-12-16, with the decisions of issues #8 and #10 to #18 (the table above):

- The benchmarks on sds-01 run on reserved CPUs, with a reservation for each session (M12),
  and no root for the adapter (M10). SOP 0019 gives the procedure, the evidence and the rules;
  ADR A09 names the environment record (M11).
- Capacity and latency use `4,12` with no quota (M8). A run starts only after the start gate,
  with a limit of 5 % from the pilot.
- The memory mark says only "at the memory limit" (M6, M20). A new OOM kill fails a run.
- A comparison of the isolation levels runs only when it changes a decision (M2).

The open work is in "What stays open" and in the backlog.
