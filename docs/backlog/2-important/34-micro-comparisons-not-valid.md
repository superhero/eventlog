As the developer of this project, I want a valid control for the three micro comparisons that
were not valid in two runs, so that each step of `make bench-micro` has a result.

Now three comparisons of the full micro run have a control outside 0.98 to 1.02 in two runs
(RFC 0070, "Outcome"): `pace-window` at 10 rows (1.111 and 1.198), the single append of
`event-id` (1.024 and 1.032), and the assignment statistics of `event-id-reads` at 10 million
events (0.918 and 0.975). More evidence in the same reports: the assignment statistics at
1 million events gave BIGINT over UUID 1.15 and then 2.46, with a UUID median of 211.6 ms and
then 102.3 ms. The event statistics at 10 million events gave 1.16 and then 1.01.

- **Source:** [RFC 0070](../../canon/rfc/0070-full-micro-run-on-reserved-cpus.md), "Outcome"
- **Next step:** Find in the raw rounds of the six reports why each control moves (the order
  of the designs, a cache state, a plan change, or the neighbors), and write a change of the
  method in RFC 0070 before a new run.
- **Done when:** RFC 0070 gives, for each of the three comparisons, a valid control from a run
  on reserved CPUs, or the reason that the comparison cannot have one with this method.
- **Estimate:**
  - Process time: about 30 minutes, and runs that are unknown.
    - `make bench-micro STEP=pace-window` on sds-01: 6 minutes (RFC 0070), 1 to 2 runs.
    - `make check`: about 12 minutes (2026-12-22), 1 run if the method changes.
  - AI work: 200k to 400k tokens.

| Resource | Configured limit | Expected peak  | Observed use |
| -------- | ---------------- | -------------- | ------------ |
| CPU      | `4,12`, no quota | 2 logical CPUs | unknown      |
| RAM      | 1 GiB            | 1 GiB          | unknown      |
| Storage  | none             | 6 GiB          | unknown      |
| Time     | 150 minutes      | 6 minutes      | unknown      |
| I/O      | none             | unknown        | unknown      |

The `NUMERIC` key retires the steps `event-id` and `event-id-reads` (RFC 0056). After its merge,
only `pace-window` can run, and RFC 0070 records that reason for the other two comparisons.
