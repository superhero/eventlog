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
- **Started:** 2026-12-22
- **Next step:** Run R1 of RFC 0057, "Idempotent hit ratio on reserved CPUs", on sds-01 with
  the CPUs reserved (SOP 0019), and follow its branches.
- **Done when:** RFC 0057 gives the ratio of a hit over a plain append from a run with a valid
  control on reserved CPUs, and the cause of the ratio of 5.44: a regression with its commit,
  or an effect of the method or the host.
- **Estimate:**
  - Process time: 15 to 60 minutes, and about 100 minutes if R3 and the harness variant run.
    - Adapter stage `images`: 0.5 to 0.7 minutes (receipts), 1 run for each commit.
    - `make bench-micro STEP=idempotent` on `4,12`: unknown, 5 to 20 minutes, 1 to 2 runs.
    - `make bench-micro STEP=idempotent-lookup`: unknown, 10 to 30 minutes, 0 to 1 run.
    - R3 (`recovery,recovery-notify,idempotent`): unknown, 20 to 58 minutes, 0 to 1 run.
    - `make check`: about 11 minutes (issue #27 comments), only with the harness variant.
  - AI work: 250k to 400k tokens.

| Resource | Configured limit | Expected peak                | Observed use |
| -------- | ---------------- | ---------------------------- | ------------ |
| CPU      | `4,12`, no quota | 1 logical CPU                | unknown      |
| RAM      | 1 GiB            | below 1 GiB                  | unknown      |
| Storage  | none             | below 1 GiB                  | unknown      |
| Time     | 45 or 75 minutes | 5 to 20 minutes for each run | unknown      |
| I/O      | none             | unknown                      | unknown      |

Notes:

- The plain append also took 3.6 times as long (835 µs against 234 µs). The host, the CPU
  model and the load differ, so only the ratio compares across the two runs.
- The commit of run b (`45c8ffe`) is not in the repository (issue #8). If the ratio stays
  above 1 on reserved CPUs, read the history of the idempotent check in `sql/` and `lineage/`
  for the change.
