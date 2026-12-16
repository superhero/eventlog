As the developer of this project, I want `make bench` and `make bench-latency` to run on
reserved CPUs, so that a capacity or latency result has a known environment.

Now the two targets have `CPUSET`, `CGROUP_PARENT`, `CPU` and `MEMORY`, use the common
database container, and record the environment (issue #12). On sds-01 on 2026-12-16, with
the reservation, the `make bench` smoke passed. The `make bench-latency` smoke stopped in its
last engine condition: one write passed the statement timeout of 1000 ms, because all writers
stopped for about 1 s (RFC 0061, "Session of 2026-12-16"). The capacity references are from
the earlier host, in report format 1.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "What stays open"
- **Blocked by:**
  - `memory-calibration`
- **Blocks:**
  - `cpu-and-ram-profiles`
- **Approval:** M8 of RFC 0061 is `4,12` with no quota
  ([issue #12](https://github.com/superhero/eventlog/issues/12), 2026-12-16).
- **Next step:** Find the cause of the stop of about 1 s in the latency smoke, then run
  `make bench-latency CPUSET=4,12 CGROUP_PARENT=bench.slice` on sds-01 again, with a
  reservation.
- **Done when:**
  - A smoke of each target on sds-01 passes with no health check, no swap and the CPU list
    in effect.
  - The load generator runs on its own reserved core, not on the CPUs of all other work
    (RFC 0061, "What stays open"), and the report records its CPUs.
  - Then a new capacity reference of main in report format 2 exists.
- **Estimate:**
  - Process time: about 12 minutes for the latency smoke, and the reference run, which is
    unknown on sds-01.
    - `make bench` smoke on sds-01: 40 s on reserved CPUs (2026-12-16), done.
    - `make bench-latency` on sds-01: 12 minutes to the stop on reserved CPUs (2026-12-16),
      1 run.
    - `make bench PROFILE=capacity`: 56.7 minutes on the earlier host; unknown on sds-01, at
      most 120 minutes (`max-seconds`).
  - AI work: 100k to 200k tokens.

| Resource | Configured limit    | Expected peak       | Observed use |
| -------- | ------------------- | ------------------- | ------------ |
| CPU      | `4,12`, no quota    | 2 logical CPUs      | unknown      |
| RAM      | 1 GiB               | 1 GiB               | unknown      |
| Storage  | none                | 6 GiB for each seed | unknown      |
| Time     | 7200 s for each run | unknown             | unknown      |
| I/O      | none                | unknown             | unknown      |
