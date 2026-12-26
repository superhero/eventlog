As an operator, I want the backpressure limits to cost little, so that a group with limits keeps most
of its throughput.

A group with all six limits and 100 ongoing events uses 1.65 times the time for each event, and limit
L3 of RFC 0069 is 1.50. A group with no limits is not affected (1.02).

- **Source:** [RFC 0069](../../canon/rfc/0069-lifecycle-measurements-and-backpressure-limits.md),
  "Result on sds-01" and question 7; issue [#26](https://github.com/superhero/eventlog/issues/26)
- **Blocks:**
  - `backpressure-prefetch-benchmark`
- **Next step:** Find the parts of the extra cost: the update of the limits row, each count, and the
  assignment pass of the finalization. Then compare the counts with fewer reads and stored counters
  in the `bench-micro` step `backpressure-limits`.
- **Done when:** RFC 0069 records the cost of each part and the selected design, and
  `limited_over_before` is at most 1.50, or RFC 0069 records why no design meets it.
- **Estimate:**
  - Process time: the `bench-micro` step takes 5 minutes on sds-01, 4 runs.
  - AI work: 200k to 500k tokens.

| Resource | Configured limit          | Expected peak | Observed use |
| -------- | ------------------------- | ------------- | ------------ |
| CPU      | database `4,12`, no quota | 1 logical CPU | unknown      |
| RAM      | database 1 GiB            | below 1 GiB   | unknown      |
| Storage  | none                      | below 1 GiB   | unknown      |
| Time     | none                      | 5 minutes     | unknown      |
| I/O      | none                      | unknown       | unknown      |
