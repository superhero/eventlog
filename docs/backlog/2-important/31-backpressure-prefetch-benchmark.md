As the developer of this project, I want to measure the effect of the prefetch of a consumer,
so that the defaults of the backpressure limits come from evidence.

Now the benchmark client runs the callbacks of each consumer one after another, so no
workload processes four queued events of one consumer at the same time.

- **Source:** [RFC 0069](../../canon/rfc/0069-lifecycle-measurements-and-backpressure-limits.md);
  issue [#26](https://github.com/superhero/eventlog/issues/26)
- **Blocked by:**
  - `backpressure-stored-counters`
- **Next step:** Add a lifecycle workload with one consumer that processes four queued events
  at the same time.
- **Done when:** RFC 0069 has, for short, slow and mixed processing times and for an unfinished
  limit of 4 and no unfinished limit: the throughput, the use of the workers, the queue delay,
  the peak unfinished count and the database CPU for each event. No enabled hard limit is
  exceeded, and a paced group at 100 in each second has no window above the pace. The limits
  of the comparison are set before the runs.
- **Estimate:**
  - Process time: unknown. A pilot of each configuration gives the first value.
    - `make bench PROFILE=capacity ONLY=<workload>`: unknown, 6 runs.
  - AI work: 300k to 600k tokens.

| Resource | Configured limit | Expected peak | Observed use |
| -------- | ---------------- | ------------- | ------------ |
| CPU      | 0.5 CPU          | 0.5 CPU       | unknown      |
| RAM      | 1 GiB            | 1 GiB         | unknown      |
| Storage  | none             | unknown       | unknown      |
| Time     | none             | unknown       | unknown      |
| I/O      | none             | unknown       | unknown      |
