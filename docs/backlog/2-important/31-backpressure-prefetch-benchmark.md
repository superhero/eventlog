As the developer of this project, I want to measure the effect of the prefetch of a consumer,
so that the defaults of the backpressure limits come from evidence.

The workloads, the report and the rules are built. No run on sds-01 exists yet, so question 8 of
the RFC has no answer.

- **Source:** [RFC 0069](../../canon/rfc/0069-lifecycle-measurements-and-backpressure-limits.md);
  issue [#26](https://github.com/superhero/eventlog/issues/26)
- **Started:** 2026-12-26
- **Next step:** Run the three commands of RFC 0069, "Defaults of the limits", on sds-01. Then apply
  the decision table with `make bench-compare MODE=prefetch`, and record the result in the RFC.
- **Done when:** RFC 0069 has, for short, slow and mixed processing times and for an unfinished
  limit of 4 and no unfinished limit: the throughput, the use of the workers, the queue delay,
  the peak unfinished count and the database CPU for each event. No enabled hard limit is
  exceeded, and a paced group at 100 in each second has no window above the pace. The limits
  of the comparison are set before the runs.
- **Estimate:**
  - Process time: about 1 hour 45 minutes, one run after the other. Calculated from the windows and
    the time of the local cells.
    - The run with a backlog: 40 minutes.
    - The run with an open loop: 55 minutes.
    - The run with the pace: 10 minutes.
  - AI work: 50k to 100k tokens for the runs and their record.

| Resource | Configured limit     | Expected peak  | Observed use |
| -------- | -------------------- | -------------- | ------------ |
| CPU      | `4,12`, no quota     | 2 logical CPUs | unknown      |
| RAM      | 1 GiB                | 1 GiB          | unknown      |
| Storage  | none                 | 1 GiB          | unknown      |
| Time     | 2 hours for each run | 55 minutes     | unknown      |
| I/O      | none                 | unknown        | unknown      |
