As the developer of this project, I want to know why an idempotent hit took longer than a plain
append in the run of 2026-12-15, so that a regression in the idempotent append is found or
excluded.

Now the two runs disagree. In run b of 2026-12-08 (earlier host, commit `45c8ffe`), a hit took
132 µs and a plain append 234 µs (ratio 0.56). In the workstation run of 2026-12-15
(`recovery-idempotent-2026-12-15a.json`, the note of 2026-12-15 in RFC 0057), a hit took
4,551 µs and a plain append 835 µs (ratio 5.44). That run was at 0.5 CPU with a host load of 2 to
8, and its control (0.979) was not valid. So the cause can be the code, the harness after the
cut of issue #8, the CPU quota, or the host.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md), "Benchmark
  plan"; [issue #8](https://github.com/superhero/eventlog/issues/8)
- **Next step:** On sds-01, run `make bench-micro STEP=idempotent CPUSET=4,12
  CGROUP_PARENT=bench.slice` with the CPUs reserved (SOP 0019), and compare the ratio with
  run b.
- **Done when:** RFC 0057 gives the ratio of a hit over a plain append from a run with a valid
  control on reserved CPUs, and the cause of the ratio of 5.44: a regression with its commit,
  or an effect of the method or the host.
- **Estimate:**
  - Process time: about 30 minutes, and runs that are unknown.
    - `make bench-micro STEP=idempotent` on sds-01: unknown, less than 21 minutes (the plan
      of issue #8), 1 or 2 runs.
    - `make check`: about 10 minutes (RFC 0064), 1 run if a fix follows.
  - AI work: 60k to 150k tokens.

| Resource | Configured limit | Expected peak  | Observed use |
| -------- | ---------------- | -------------- | ------------ |
| CPU      | `4,12`, no quota | 2 logical CPUs | unknown      |
| RAM      | 1 GiB            | 1 GiB          | unknown      |
| Storage  | none             | 1 GiB          | unknown      |
| Time     | none             | 30 minutes     | unknown      |
| I/O      | none             | unknown        | unknown      |

Notes:

- The plain append also took 3.6 times as long (835 µs against 234 µs). The host, the CPU
  model and the load differ, so only the ratio compares across the two runs.
- The commit of run b (`45c8ffe`) is not in the repository (issue #8). If the ratio stays
  above 1 on reserved CPUs, read the history of the idempotent check in `sql/` and `lineage/`
  for the change.
