As the developer of this project, I want the cause of the two levels of `job-interval` found,
so that a net share of a job state is a valid result after the change of the edge reads.

Now the check run of RFC 0072 (receipt `0122c8c5`, at `feef42e`) has two levels: from row 4 to
row 8, the absolute share of each state is about two times that of rows 1 and 2. The control is
valid, because the level changes between rows, not in a row. The net medians are about two
times those of RFC 0070: `alter_job` 0.077 % against 0.037 %, `fixed_skip` 0.798 % against
0.384 % of one core. The largest net row of `fixed_skip` is 0.90 %, near the removal limit of
1 % ([RFC 0058](../../canon/rfc/0058-central-configuration.md), "Upper limits"). The run of
RFC 0070 at `dcca694` had one such row too (`fixed_skip`, row 8, 0.856 % absolute). So the
statement "net shares cross the change of the edge reads" is true by design only.

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Check run (stage 4,
  2026-12-23)" and "Change of the edge reads (stage 4, 2026-12-23)"
- **Started:** 2026-12-26
- **Next step:** Run `job-interval` on sds-01 with the CPUs `4,12` and no other run. The step now
  reads the frequency of each window. Read the verdict of `fixed_skip` in `job_interval.levels`
  with the table of RFC 0072, "Levels of job-interval". The smokes are in RFC 0072, "Smokes after
  the change of the edge reads".
- **Done when:** RFC 0072 gives the cause of the two levels, or shows that a run on reserved
  CPUs with sds-01 alone has one level;
  and each step of the list above has a smoke with no error after `feef42e`.
- **Estimate:**
  - Process time: 14 to 28 minutes.
    - `make bench-micro STEP=job-interval` on sds-01: 14 minutes (RFC 0070), 1 to 2 runs.
  - AI work: 20k to 50k tokens.

| Resource | Configured limit                 | Expected peak  | Observed use |
| -------- | -------------------------------- | -------------- | ------------ |
| CPU      | `4,12`, no quota                 | 2 logical CPUs | unknown      |
| RAM      | 1 GiB                            | 1 GiB          | unknown      |
| Storage  | none                             | 6 GiB          | unknown      |
| Time     | 125 minutes for each adapter run | 60 minutes     | unknown      |
| I/O      | none                             | unknown        | unknown      |
