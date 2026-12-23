As the developer of this project, I want `make bench` and `make bench-latency` to run on
reserved CPUs, so that a capacity or latency result has a known environment.

Now the two targets have `CPUSET`, `CGROUP_PARENT`, `CPU` and `MEMORY`, use the common
database container, and record the environment (issue #12). On sds-01 on 2026-12-16, with
the reservation, the `make bench` smoke passed. The `make bench-latency` smoke stopped in its
last engine condition: one write passed the statement timeout of 1000 ms. The other writers
did not stop. In a model that agrees with each end time, the queue of the aggregate lock moved
in order, one write each 75 to 220 ms. In search run L1, the same sequence came again, and
each commit waited for the flush of the WAL (RFC 0061, "Timeline of the latency failure" and
"Search run L1"). The capacity references are from the earlier host, in report
format 1.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "What stays open"
- **Blocks:**
  - `cpu-and-ram-profiles`
- **Approval:** M8 of RFC 0061 is `4,12` with no quota
  ([issue #12](https://github.com/superhero/eventlog/issues/12), 2026-12-16).
- **Stopped:** 2026-12-23, the end of cycle 1 (SOP 0020, 2 hours). P passed (RFC 0061,
  "Pilot P of the capacity reference"). R needs about 45 minutes more.
- **Next step:** Run the reference R with the name `main-2026-12-23`, the same command as P,
  from the worktree at `86e1a70` (tag `run/p17-reference`), with the database on `4,12` and
  the generator on `5,13`, or other free pairs. Judge R by R4 and R5 (RFC 0061, "Session of
  2026-12-22: rules of item 17"). S1, S2 and P passed. The developer decides if the latency
  smoke needs a disk of its own. No limit changes.
- **Generator on its own reserved CPUs:** done for `make bench`. Item 21 added
  `--runner-cpuset` to the adapter, and S1 ran the generator on its own pair (`6,14`, label
  `reserved`, RFC 0061, "Smoke S1 and the probe of 4 writers").
- **Done when:**
  - A smoke of each target on sds-01 passes with no health check, no swap and the CPU list
    in effect.
  - The load generator runs on its own reserved core, not on the CPUs of all other work
    (RFC 0061, "What stays open"), and the report records its CPUs.
  - Then a new capacity reference of main in report format 2 exists.
- **Estimate:**
  - Process time: about 4 hours expected, 6.5 hours at most, in 3 or 4 cycles. One run at a
    time, so the serial time is the elapsed time.
    - The checks: 3 rounds of about 15 minutes (`make check` about 11 minutes, RFC 0064).
    - `make bench-latency` on sds-01: 12 minutes to the stop on reserved CPUs (2026-12-16),
      2 to 4 runs. `make bench` smoke: 40 s (2026-12-16).
    - `make bench PROFILE=capacity`: a pilot and a reference, unknown on sds-01, at most
      105 minutes each (`--max-seconds 6300`). The earlier host needed 56.7 minutes.
    - A probe of the cause: unknown.
  - AI work: 400k to 700k tokens, at most 500k in each cycle. The estimate before the plan
    was 100k to 200k tokens.

| Resource | Configured limit                                                               | Expected peak                                        | Observed use |
| -------- | ------------------------------------------------------------------------------ | ---------------------------------------------------- | ------------ |
| CPU      | Database: one pair, no quota. Generator: one pair, no quota.                   | Database 2 logical CPUs. Generator below 1 CPU.      | unknown      |
| RAM      | Database 1 GiB, no swap (RFC 0071). Generator 2 GiB.                           | Database 1 GiB. Generator below 1 GiB.               | unknown      |
| Storage  | none. The adapter needs 50 GiB free.                                           | 6 GiB for each seed of 10,000,000 rows, 5 such seeds | unknown      |
| Time     | 6300 s for P and R, adapter timeout 110 minutes. 20 minutes for a latency run. | unknown for P and R. 13 minutes for a latency run.   | unknown      |
| I/O      | none                                                                           | unknown. One flush for each commit at the least.     | unknown      |
