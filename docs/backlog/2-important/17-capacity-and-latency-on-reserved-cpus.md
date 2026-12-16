As the developer of this project, I want `make bench` and `make bench-latency` to run on
reserved CPUs, so that a capacity or latency result has a known environment.

Now the two targets have `CPUSET`, `CGROUP_PARENT`, `CPU` and `MEMORY`, use the common
database container, and record the environment (issue #12). No smoke ran on sds-01. The
capacity references are from the earlier host, in report format 1.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "What stays open"
- **Blocked by:**
  - `memory-calibration`
- **Blocks:**
  - `cpu-and-ram-profiles`
- **Approval:** M8 of RFC 0061 is `4,12` with no quota (issue #12).
- **Next step:** On sds-01, run `make bench CPUSET=4,12 CGROUP_PARENT=bench.slice` and
  `make bench-latency` with the same variables, with a reservation.
- **Done when:** a smoke of each target on sds-01 passes with no health check, no swap and the
  CPU list in effect, and a new capacity reference of main in report format 2 exists.
- **Estimate:**
  - Process time: about 14 minutes for the two smokes, and the reference run, which is
    unknown on sds-01.
    - `make bench` smoke on sds-01: 0.8 to 0.9 minutes (receipts), 1 run.
    - `make bench-latency` on sds-01: unknown, about 12 minutes on the workstation (SOP 0006),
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
