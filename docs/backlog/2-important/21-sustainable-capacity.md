As the developer of this project, I want to measure the sustainable capacity of the event log,
so that a capacity claim has a known workload and known criteria.

Now `make bench` runs a closed loop with 1 to 4 writers and windows of 15 s at most. A result
cannot show if the database or the generator was the limit. RFC 0065 defines the four rates,
the open-loop workload and the steady-state criteria, but no criterion has a value.

- **Source:** [RFC 0065](../../canon/rfc/0065-sustainable-capacity.md),
  [issue #13](https://github.com/superhero/eventlog/issues/13)
- **Blocks:**
  - `cpu-and-ram-profiles`
- **Next step:** Add the open-loop workload to `qa/capacity.js`, run a pilot, and propose a
  value for each steady-state criterion.
- **Done when:** each criterion has a value that is committed before the first measured run,
  and one report gives the four rates and a lower bound or the limit of the run.
- **Estimate:**
  - Process time: 30 minutes, and runs that are unknown.
    - `make check`: about 10 minutes (RFC 0064), 3 runs.
    - The pilot: unknown, 1 run.
    - The measured runs: unknown. One window is unknown until the duration criterion is set.
  - AI work: 400k to 800k tokens: the open-loop generator, more than 4 writers, the
    criteria and the record.

| Resource | Configured limit    | Expected peak | Observed use |
| -------- | ------------------- | ------------- | ------------ |
| CPU      | unknown             | unknown       | unknown      |
| RAM      | unknown             | unknown       | unknown      |
| Storage  | none                | unknown       | unknown      |
| Time     | 7200 s for each run | unknown       | unknown      |
| I/O      | none                | unknown       | unknown      |

Notes:

- Keep the closed loop for the cost of each operation. With more than 4 writers, give each
  writer its own aggregate, because the four fixed aggregates add contention.
- Measure the headroom of the generator, and use more generator processes if it is the limit.
- The CPU and RAM sizes come from the reserved-CPU reference (question M8 of RFC 0061).
