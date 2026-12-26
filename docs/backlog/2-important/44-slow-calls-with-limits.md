As the developer of this project, I want to know why some calls took 0.3 s to 0.6 s longer in the
prefetch benchmark, so that I know that the backpressure limits do not cause it.

- **Source:** [RFC 0069](../../canon/rfc/0069-lifecycle-measurements-and-backpressure-limits.md),
  "Slow rounds": 3 of 210 cells, each with limits and a processing time of 200 ms.
- **Next step:** Repeat `prefetch-slow-drain` and `prefetch-slow-open` on sds-01. Each prefetch cell
  now records the waits of its slow calls. The command and the rules are in RFC 0069, "Slow calls".
- **Done when:** RFC 0069 tells the wait that a slow call has, and if a design with no limits has it
  too. If the limits cause it, a new item has the correction.
- **Estimate:**
  - Process time: about 22 minutes for each run, at most 3 runs.
  - AI work: 40k to 80k tokens.

| Resource | Configured limit     | Expected peak | Observed use |
| -------- | -------------------- | ------------- | ------------ |
| CPU      | `4,12`, no quota     | 1 logical CPU | unknown      |
| RAM      | 1 GiB                | 200 MiB       | unknown      |
| Storage  | none                 | 1 GiB         | unknown      |
| Time     | 2 hours for each run | 22 minutes    | unknown      |
| I/O      | none                 | 2 GiB written | unknown      |
