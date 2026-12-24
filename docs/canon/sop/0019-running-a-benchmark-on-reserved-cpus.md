# SOP 0019: Running a benchmark on reserved CPUs

Serves: ADR A09

## Intent

A benchmark on reserved CPUs proves its environment in its report. SOP 0006 gives the targets
and their validity checks. This SOP gives the host procedure, the evidence and the rules that
each run on a CPU list must meet. The rules are set before a run; never change one after a run
to accept it.

## Isolation labels

Each report records one label in `environment.isolation` (`qa/environment.js`):

| Label      | When                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------- |
| `reserved` | `CPUSET` is set, and `system.slice`, `user.slice` and `init.scope` cannot use its CPUs.  |
| `pinned`   | `CPUSET` is set, but another slice can use a CPU of it, or the harness cannot read that. |
| `shared`   | No `CPUSET`. The database shares the CPUs of the host.                                   |

The checks use the CPUs of `CPUSET` and their SMT siblings, from
`/sys/devices/system/cpu/cpu<n>/topology/thread_siblings_list`. Do not assume a topology:
on sds-01, `4,12` are the two threads of one core.

## Evidence

| Class     | Evidence                                                                                                                                                                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mandatory | With `CPUSET`, at the start and the end: the CPU list in effect, `cpu.max`, `memory.max`, `memory.swap.max`, `usage_usec`, `nr_throttled`, and the `max` and `oom_kill` counts of `memory.events` (`mandatoryCounters`).                                |
| Optional  | Pressure, refaults, reclaim, `io.stat`, the memory sizes, the ancestor limits, the CPU frequency and temperature, the host settings and load, the span counters of the run CPUs, and the image of the database. A value that is not known stays `null`. |

- The harness reads the cgroup files of the database on the host, outside the container (the
  `host` collector). The files of each ancestor come with them. Each record names its
  collector and the duration of the read.
- **Collector:** each run with `CPUSET` must use the `host` collector (RFC 0072, "Decision on
  the collector"). The busy cell did not confirm this (RFC 0072). This applies to each record
  and to each read at the edge of a measured span, such as the CPU time of a window or the quota
  pause of a round. A read with `sql` or `exec` adds work to the database: an `exec` read used
  about 18 ms of database CPU in an idle database. A run that cannot read the host files fails
  at its start, and a record from another collector is a problem (`runCollector` and
  `environmentProblems` in `qa/environment.js`). With no `CPUSET`, when the host files are not
  visible, the harness reads them in the database (`sql`) or in the container (`exec`).
- In a container, the root of the host cgroup tree can be mounted at another path. Give that
  path in `QA_CGROUP_ROOT`. Give the path of the CPU files of the host
  (`/sys/devices/system/cpu`) in `QA_CPU_ROOT`.
- **Span counters** (RFC 0072): with `CPUSET`, the host record at the start, at the end and at
  each restart has `span`. A read of `feedback_ctrs` can interrupt a run CPU, so the other
  records in the run have no `span` (rule 11), and their windows have no frequency. The
  exception: the meter of `instrument-idle` and `instrument-busy` reads `span` at each window
  edge, because it is the measure of the cell. `span` has the counters of each run CPU and its
  siblings: `feedback_ctrs` (`ref`, `del`), `base_frequency`, `reference_perf`, `nominal_perf`,
  the thermal throttle counts and times, the busy ticks of `/proc/stat`, and `usage_usec` of the
  slice. `environment.span` gives the facts from the start to the end, as the sum over each life
  of the container: the mean frequency of the busy time, the throttle counts, the other work on
  the run cores (their busy time less the CPU time of the database) and the CPU time of the
  neighbors (the slice less the database).
- **Image:** the container record (`environment.container`) names the image and its ID.
  `QA_POSTGRES_IMAGE` replaces the image `eventlog-qa-postgres:local`.
- Without a mandatory counter, the run fails. A missing optional counter does not change the
  other results.

## Steps

1. **Check the host.** Each target does this check before the database starts (`preflight`
   in `qa/database-container.js`). A container with the label `eventlog.qa.run` that can use
   a CPU of the run fails the run (a failed cleanup).
2. **Reserve the CPUs**, as root, for one session (a reboot removes it). The example keeps
   cores 4 to 7 (threads 4-7 and 12-15) for the benchmarks:

   ```sh
   sudo systemctl set-property --runtime bench.slice  AllowedCPUs=4-7,12-15
   sudo systemctl set-property --runtime system.slice AllowedCPUs=0-3,8-11
   sudo systemctl set-property --runtime user.slice   AllowedCPUs=0-3,8-11
   sudo systemctl set-property --runtime init.scope   AllowedCPUs=0-3,8-11
   cat /sys/fs/cgroup/system.slice/cpuset.cpus.effective   # 0-3,8-11
   ```

   The run checks the CPU list in effect of the database in its start record (step 5).

   Without `sudo`, skip this step. The run is then `pinned`, and its report says so. The
   start gate can then fail: without the reservation, the CPUs 4 and 12 of sds-01 were 11 %
   busy (RFC 0061).
3. **Run the target** with the CPU list and the slice, for example
   `make bench CPUSET=4,12 CGROUP_PARENT=bench.slice`. `make bench-latency` and
   `make bench-micro` take the same variables. With `CPUSET` and no `CPU`, the database has no
   CPU quota.
4. **Let the start gate run.** Before the database starts, the harness reads the busy time of
   each CPU and its siblings from `/proc/stat` for 1 s: user, nice, system, irq, softirq and
   steal, not iowait and not guest. A try fails when a share is above the limit or is not
   known. After three failed tries, the run fails, and its report gives the reason. The limit
   is `GATE_LIMIT` in `qa/environment.js` (5 % since the pilot of 2026-12-16). When it is `null`, the
   gate only records.
5. **Read the result of the checks.** At the start and the end, the run fails when:
   - the CPU list in effect is not the list asked;
   - the swap limit is not 0;
   - the database had a quota pause, or a quota, and no quota was asked;
   - the quota or `memory.max` is not the one asked;
   - an ancestor has a quota, a smaller memory limit, or not each CPU asked;
   - a mandatory counter is not known (with `CPUSET`);
   - the database had a new OOM kill;
   - the isolation label at the end (`environment.isolation_end`) is not the label at the
     start;
   - at the end, another container with the label `eventlog.qa.run` can use a CPU of the run
     or a sibling. `environment.neighbors_end` lists them.

   The report stays, with `environment.problems`. A capacity report with a problem has the
   status `failed`, so `make bench-compare` refuses it. A run that fails also keeps its
   report: the start record when it exists, an end record while the container exists, and
   the error as a problem. The registration step of `make bench-micro` has its own container
   with the same checks and records (RFC 0072). Alone, its block is `environment`. In a full
   run, the main container stops before the step, the block is `environment.registration`,
   and its problems are also in `environment.problems`, with the prefix `registration:`.

   A restart of the container makes a new cgroup, and its counters start again from 0. With
   `JOBS=1`, `make bench` restarts the database around each measurement. It records the
   counters before and after each restart in `environment.restarts`, so the checks and the
   memory facts cover each life of the container.
6. **Read the memory facts** in `environment.memory`. `at_memory_limit` means only that the
   database tried to go above `memory.max`. It is not a proof of disk reads. The facts
   (limit events, refaults, reclaim, I/O, stall) stay apart from the interpretation. The
   changes are the sum over each life of the container (`lives`). The sizes in `end`, and
   `memory_peak`, are of the last life only.
7. **Restore** when no container with the label `eventlog.qa.run` runs:

   ```sh
   sudo systemctl set-property --runtime system.slice AllowedCPUs=0-15
   sudo systemctl set-property --runtime user.slice   AllowedCPUs=0-15
   sudo systemctl set-property --runtime init.scope   AllowedCPUs=0-15
   sudo systemctl set-property --runtime bench.slice  AllowedCPUs=0-15
   ```

8. **Record the run** as SOP 0006, step 7 says: the command, the isolation label, the
   `environment` block, and the runtime and the observed use of each resource (RFC 0064).

## Runs at the same time

On 2026-12-22 the developer wrote in the session: "but you can run some of these in paralllel
no? I mean what's the point with running them in isolation if we can't rely on simultanious
tests taking place at the same time?"

Thus up to four benchmark runs can run on sds-01 at the same time, with these rules:

1. **Give each run one reserved pair** of `bench.slice`: `4,12`, `5,13`, `6,14` or `7,15`.
   Each pair is the two threads of one core. For example:

   ```sh
   node .agents/qa/swarm.js micro validation <name> --cpuset 5,13 --cgroup-parent bench.slice
   ```

2. **Do not share a CPU.** The adapter refuses the run when a container with the label
   `eventlog.qa.run`, or the runner of another QA run, can use a CPU of the run or its SMT
   sibling, or has no CPU list or a CPU list that is not valid. A run with no `CPUSET` needs
   the host alone. Directly after the start of its service, the adapter reads the QA services
   of the host again. When two runs started at the same time and break this rule, each run
   removes its own service and fails.
3. **Give each `bench` (capacity) run its own database.** Never share one. The volume
   `eventlog-bench-<hash>` holds the PostgreSQL data directory of the seeds. `BENCH_CACHE`
   gives a run its own volume, `eventlog-bench-<hash>-<name>`. The database container has the
   name `<volume>-server`, so Docker refuses a second server on the same volume, also without
   the adapter. The adapter gives each `bench` run with `--cpuset` the name `cpu-<pair>`, for
   example `cpu-6_14`. A run at a commit with no `--cache` option uses the volume with no
   suffix. The adapter refuses a `bench` run when a running container mounts its volume, or
   when another live `bench` run has the same `BENCH_CACHE`. The first run on a pair builds
   its seeds. Do not run `make bench-clean` while a `bench` run is live, or while a session at
   another commit has more `bench` runs to do: it deletes the idle volumes of other structures.
4. **Know the shared parts.** Runs on different pairs still share the L3 cache, the memory
   bandwidth, the frequency of the package, the disk (`nvme0n1`) and the Docker daemon. A
   neighbor can make a run slower without a CPU in common.
5. **Label the result.** A result measured while another run was on the host has the label
   "with neighbors" (`isolation.label` of the receipt). The adapter sets the label at the end
   from the QA containers of three host snapshots (the check, the start and the end) and from
   the start events of the containers of other runs during the benchmark. The receipt names
   each neighbor (`isolation.neighbors_seen`), and records the I/O and memory pressure and the
   `nvme0n1` line of `/proc/diskstats` at the start and the end. A run with no neighbor has
   the label "alone".

   Limit: a neighbor that starts and ends between two snapshots, and starts no container
   with the label `eventlog.qa.run` during the benchmark (for example a runner in
   `npm ci`), is not seen. So "alone" means "no neighbor seen".
6. **Compare in an interleaved order.** For a comparison of A and B, prefer the order A, B, A,
   B, so that each side has a part of the neighbor load. Do not compare a result "with
   neighbors" with a result "alone" for a decision.
7. **Keep the headroom.** The adapter refuses the run when `MemAvailable` is below 8 GiB plus
   the memory limit of the database (`MEMORY`, default 1 GiB) plus 2 GiB for the runner, or
   when `/var/lib/docker` has less than 50 GiB free.
8. **Gate the start.** With neighbors, the load of the host is mostly their load, so the load
   gate does not apply. The receipt records the load with `gate.skipped`. Instead, and in
   each run with `CPUSET`, the adapter reads `/proc/stat` two times, 1 s apart. It refuses the
   run when the busy share of a CPU of the run or its SMT sibling is above 5 % (the limit of
   step 4, `GATE_LIMIT`).
9. **Give the generator its own pair.** A `bench` or `latency` run gives its benchmark
   process (the generator) its own pair with `--runner-cpuset`, for example
   `--cpuset 4,12 --runner-cpuset 5,13`. Rules 2 and 8 apply to the two lists. The report
   records the generator in `environment.generator`: its CPU list in effect, its label, and
   each CPU of the database or a sibling that it can use (RFC 0061, "Session of 2026-12-22:
   rules of item 17", R3). Without `--runner-cpuset`, the generator runs in the runner service,
   outside `bench.slice`, and the run is not valid for a reference (RFC 0061, R3).

## The class of a latency result

The disk of sds-01 is shared, so a latency report gives its own class (RFC 0061, M21, rules T1 to
T7). The harness computes it from the evidence. Never set or correct it by hand.

1. **For a daily run or a smoke,** use the rules of "Runs at the same time". The class is
   `upper bound` with neighbors. Use its conclusive paired ratios. Do not compare its latency or
   its throughput with another run.
2. **For a reference,** make sure that no other QA run uses the host, and that no one starts one for
   about 13 minutes. Then add `CLASS=reference`, for example:

   ```sh
   node .agents/qa/swarm.js latency <name> --class reference --cpuset 7,15 \
     --runner-cpuset 6,14 --cgroup-parent bench.slice
   ```

   If the host is not alone, the run refuses its start with the reasons. It does not wait. Start
   it again when the cause is gone.
3. **Read `Status` and `Class`** at the end of the output (`status` and `trust` of the report):

   | Status         | Meaning                                                                                                                                                                                 |
   | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `complete`     | Each write succeeded, and no long event was limited by the disk.                                                                                                                        |
   | `disk-limited` | A slow disk explains a long event. The run exits 1 and is not a pass. If each write succeeded, the class is `upper bound`, and the comparisons that the event touches are inconclusive. |
   | `not valid`    | The run completed, but `environment.problems` is not empty.                                                                                                                             |
   | `failed`       | The run stopped for another cause. Find it.                                                                                                                                             |

4. **After a `disk-limited` run,** start a new run. Do not change a limit or a timeout, and do
   not count the failed run as a pass. If two runs in a row fail so, record it in RFC 0061.

## The reservation service

`qa/host/` has a service that does steps 2 and 7 for one session, with a lease and a timer
that restores the CPUs when the session stops (RFC 0061, M10 and M12). It is not installed on
sds-01 yet. Until it is, use the `sudo` lines of steps 2 and 7.

`qa/host/README.md` is the procedure. Do not copy it here. It gives:

- **Install:** as root, with the approval of the developer, and with no benchmark container.
  `visudo -cf` checks the sudoers file before the install.
- **Use:** `acquire` before the first container, `renew` before the lease ends, `release`
  after the last cleanup. Exit code 5 means that the lease expired: the runs after the expiry
  are not valid.
- **Recovery:** the timer restores an expired lease. A failed restore blocks new sessions
  until `recover` succeeds.
- **Operator override:** `release` ends a session now. Stop the timer to stop the expiry.
- **Uninstall:** release each session, disable the timer, and remove the five files.

## Setting the gate limit

1. With no benchmark container, record about 1 minute of samples of each reserved CPU and
   its siblings (no `sudo`) in two states: A, before the reservation, and B, with the CPUs
   reserved. For example, for `4,12`:

   ```sh
   for i in $(seq 61); do grep -E '^cpu(4|12) ' /proc/stat; sleep 1; done > gate-pilot.txt
   ```

2. Compute the busy share of each second with `busyShares` (`qa/environment.js`), the
   function of the gate.
3. Set the limit with this rule:
   - The limit is two times the largest share of state B, rounded up to a whole percent.
   - The limit is at least 5 %. A span of 1 s has about 100 ticks, so 1 % is one tick.
   - If the limit is not below the median share of state A, the gate cannot tell the two
     states apart. Set no limit, and find the cause.
4. Write the samples, the shares and the limit in the RFC of the run.
5. Commit the limit before the first run that it judges.

## Comparisons of the isolation levels

Run a comparison of the levels of RFC 0061 (method, pinned, reserved, tuned) only when its
result changes a decision or the trust in a validity rule. A run with valid controls does not
need it.
