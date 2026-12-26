As the developer of this project, I want a valid control for `pace-window` at 10 rows, so that
each step of `make bench-micro` has a result.

Now its control is outside 0.98 to 1.02 in two runs (1.111 and 1.198). The cause is found on the
workstation: the jobs of pg_cron and autovacuum change the state of the pace rows between the
rounds. The method is changed. No run on reserved CPUs has the new method yet. The other two
comparisons of this item are retired with their steps (RFC 0056), and RFC 0070 records that.

- **Source:** [RFC 0070](../../canon/rfc/0070-full-micro-run-on-reserved-cpus.md), "Change of the
  method of pace-window"
- **Started:** 2026-12-26
- **Next step:** Run `pace-window` on sds-01 with the CPUs `4,12` and no other run. Read the result
  with the table of RFC 0070, "Next run, and what each result proves".
- **Done when:** RFC 0070 gives a valid control for `pace-window` at 10 rows from a run on reserved
  CPUs, or the reason that the comparison cannot have one with this method.
- **Estimate:**
  - Process time: 6 to 12 minutes.
    - `make bench-micro STEP=pace-window` on sds-01: 6 minutes (RFC 0070), 1 to 2 runs.
  - AI work: 20k to 50k tokens.

| Resource | Configured limit | Expected peak  | Observed use |
| -------- | ---------------- | -------------- | ------------ |
| CPU      | `4,12`, no quota | 2 logical CPUs | unknown      |
| RAM      | 1 GiB            | 1 GiB          | unknown      |
| Storage  | none             | 6 GiB          | unknown      |
| Time     | 150 minutes      | 6 minutes      | unknown      |
| I/O      | none             | unknown        | unknown      |
