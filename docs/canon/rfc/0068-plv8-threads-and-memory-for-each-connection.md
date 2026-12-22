# RFC 0068: The threads and the memory of a plv8 connection

2026-12-22 · Claude Code · Outcome: open; the facts, the predictions and the rules are set before
the runs

## Job

An operator sizes the instance and `max_connections`. Each server process that runs plv8 code
starts V8 worker threads. The capacity benchmark had a limit of 128 processes, and plv8 stopped
with `Check failed: Start()` and signal 6 at about 8 connections (2026-12-11). The limit is now
4096. This RFC measures the threads and the memory of one connection on 4 and 16 CPUs, and
records if the system can limit them
([issue #27](https://github.com/superhero/eventlog/issues/27)).

## Facts from the source

plv8 `v3.2.4` (`plv8.cc`), with V8 11.5.150.2 (`bnoordhuis/v8-cmake` at `90d6634`).

1. `_PG_init` calls `platform::NewDefaultPlatform ()` with no argument (`plv8.cc`, lines 449
   to 451).
2. With no argument, V8 starts `NumberOfProcessors () - 1` workers, at least 1 and at most 16
   (`kMaxThreadPoolSize`). The constructor starts all workers at once
   (`src/libplatform/default-platform.cc`, `default-worker-threads-task-runner.cc`).
3. Thus a process that loaded plv8 has 1 + min(max(CPUs - 1, 1), 16) tasks: 2 on 1 or 2 CPUs,
   4 on 4 CPUs, 16 on 16 CPUs, and 17 at most.
4. The failure of 2026-12-11 agrees: 8 processes with 16 tasks each is 128, the old PID limit.
   `Check failed: Start()` is `CHECK (Start ())` in the worker constructor, after a failed
   `pthread_create`. The process aborts, and PostgreSQL restarts all connections.
5. `NumberOfProcessors ()` is `sysconf (_SC_NPROCESSORS_ONLN)`. glibc reads
   `/sys/devices/system/cpu/online`. A container does not change that file. Thus V8 counts the
   online CPUs of the host, not the CPU list and not the quota of the container.
6. `plv8.v8_flags` exists, but `_PG_init` makes the platform before it sets the flags
   (`plv8.cc`, lines 362 to 377 and 449 to 457). No V8 flag sets the size of the pool:
   `--thread-pool-size` is an option of `d8` only. `--single-threaded` stops the use of
   background tasks, but the threads stay.
7. plv8 3.2.4 has the parameters `plv8.start_proc`, `plv8.icu_data`, `plv8.v8_flags`,
   `plv8.debugger_port` and `plv8.memory_limit` (256 MB by default). None sets the pool.
8. `v3.2.5` and the branch `r3.2` have the same call. Only the branch `r4.0`, not released, has
   `plv8.thread_pool_size` (plv8 issue 619).
9. A process has one isolate for each role (`GetPlv8Context` uses `GetUserId ()`). The threads
   belong to the process. The heap belongs to each isolate, and stops at `plv8.memory_limit`.
10. The image builds plv8 with no `EXECUTION_TIMEOUT`, so no call starts one more thread.
11. The validator cache is in the isolate, so the memory grows with each contract that a
    connection validates (`sql/5-procedure.sql`).

RDS for PostgreSQL 18.1 to 18.7 supplies plv8 3.2.4. The release notes name one plv8
parameter, `plv8.memory_limit`.

## Method

The step `plv8-threads` of `make bench-micro` (`qa/plv8-threads.js`) runs these cells:

| State      | Call in each of the N new connections                       | N          |
| ---------- | ----------------------------------------------------------- | ---------- |
| `baseline` | `SELECT 1;`                                                 | 1, 10, 100 |
| `floor`    | `DO $$ $$ LANGUAGE plv8;`, as the administrator             | 1, 10, 100 |
| `write`    | one validated append of one event, as a login of the writer | 1, 10, 100 |
| `flag`     | `SET plv8.v8_flags = '--single-threaded';`, then `floor`    | 10         |

- Each cell runs 3 times, with new connections each time.
- The step waits until each connection is idle, reads `/proc/<pid>/task`, `status` and
  `smaps_rollup` of each process, runs the call, waits for idle again, and reads two times.
- A reader connection that runs no plv8 code does each read. It also reads `pids.current`,
  `memory.current`, `memory.stat` and `memory.events` of the cgroup of the container.
- The memory of a connection is the change in `RssAnon` and `Pss_Anon`. `RssShmem` and the
  file part are shared buffers and the shared library, so they are not a cost of a
  connection.
- The step needs no CPU list: it gives counts and sizes, not times. Its runs have the label
  `shared`.

Where:

| Host        | CPUs that V8 sees | Run                                                      |
| ----------- | ----------------- | -------------------------------------------------------- |
| Workstation | 4                 | `make bench-micro STEP=plv8-threads MAX_CONNECTIONS=130` |
| sds-01      | 16                | the adapter stage `micro`, with `--max-connections 130`  |

A control cell on sds-01 with `CPUSET=4,12` in a reserved session tests fact 5. It needs the
`sudo` password of the reservation (SOP 0019).

## Predictions and rules (set 2026-12-22, before the runs)

| Cell                         | Tasks before | Tasks after, 4 CPUs | Tasks after, 16 CPUs |
| ---------------------------- | ------------ | ------------------- | -------------------- |
| `baseline`                   | 1            | 1                   | 1                    |
| `floor`, `write`, `flag`     | 1            | 4                   | 16                   |
| Control cell (`CPUSET=4,12`) | 1            |                     | 16                   |

- **R1:** the processes of the reads after the call are the processes of the read before it,
  and each is idle at each read. Otherwise the repetition is not valid.
- **R2:** the task counts of the two reads after the call are equal for each process.
  Otherwise record the spread. Do not calculate a mean of it.
- **R3:** a task count that differs from the prediction is a finding. Record it. Do not change
  the prediction.
- **R4:** the memory values of a repetition are valid only when the `max` and `oom_kill`
  counters of `memory.events` did not change. The task counts stay valid.
- **R5:** a cell with 100 connections starts only when the host has at least 2 times the
  expected peak available (100 times the median change of `RssAnon` of the cell `write` at
  10), and that peak is at most half of `MEMORY`. Otherwise the report gives "not run:
  memory", with the reason.
- **R6:** a `flag` repetition is valid only when `SHOW plv8.v8_flags` gave the flag before the
  first plv8 call.
- No rule changes after a run to accept its result.

## Options to limit the threads

| Option                                                                        | Result                                                                                              |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A. No limit in the system. The handbook gives the count and the rule.         | Works on RDS. The count has a limit of 17 for each process.                                         |
| B. `plv8.v8_flags`, for example `--single-threaded`                           | Does not change the pool (fact 6). The `flag` cell tests it.                                        |
| C. `plv8.thread_pool_size`                                                    | Only on the branch `r4.0`, not released, not on RDS (fact 8).                                       |
| D. Fewer processes: a connection pool, or a lower `max_connections`           | A choice of the operator. A note in the handbook.                                                   |
| E. A plv8 build with `NewDefaultPlatform (n)`                                 | Against ADR A02. Not possible on RDS.                                                               |
| F. plv8 in `shared_preload_libraries`                                         | The threads would exist only in the postmaster. plv8 3.2 is not made for that. Not checked for RDS. |
| G. Hide CPUs from the process with a file on `/sys/devices/system/cpu/online` | Not possible on RDS. Not measured.                                                                  |

**Rule for the result, set now:** if the cells agree with the source, this RFC records "no
option in ADR A02 can limit the threads; size by the count", and the work is done. If a cell
shows a real choice, for example fewer tasks in the `flag` cell, the RFC gives the options and
one recommendation, and the developer decides.

## Not measured

RDS; the growth for each contract; the share of the V8 heap in the memory; a build with
`EXECUTION_TIMEOUT`; more than 16 CPUs (the limit of 17 comes from the source).

## Sources

- plv8: <https://github.com/plv8/plv8>, tags `v3.2.4` and `v3.2.5`, branches `r3.2` and
  `r4.0`, issue 619.
- V8: <https://github.com/bnoordhuis/v8-cmake> at `90d6634d820af06f14c642a9ef3a7bfa7ab4667a`.
- glibc 2.36: `sysdeps/unix/sysv/linux/getsysstats.c`.
- [Extension versions for Amazon RDS for PostgreSQL](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html).
