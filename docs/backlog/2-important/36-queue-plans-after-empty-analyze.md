As an operator, I want the queue statements to keep their index plans when a queue grows
from empty, so that the cost of each event does not grow with the queue until autovacuum
analyzes it.

In the capacity seeds, `consumer_queues` was analyzed while it was empty. With these
statistics, the consumer choice (lineage 0027), the confirmation and the checks of closed
connections (for example lineage 0057, 0073 and 0179) read the whole queue with sequential
scans. An ANALYZE gives index plans: `publish-fanout` was 26 % to 32 % faster, the two other
queue cells 7 % to 19 %. Production can have the same state after a queue was empty at its
last analyze. This is not measured in production.

Evidence (2026-12-23, RFC 0065, "Pilot at the new seeds"): with the seeds of `be607c8`,
`lifecycle-independent` is slower at 4 to 16 writers (`K` 405.2 against 471.3 commits/s; CPU
time for each event at 16 writers 4,657 µs, before 3,772 µs). One window of 15 s, so a lead.

- **Source:** [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md), "OL3: options for
  the fix (2026-12-23)"; [RFC 0073](../../canon/rfc/0073-queue-plans-after-an-empty-analyze.md):
  the cause, the statements, the decision, the build and the benchmark limits
- **Started:** 2026-12-25
- **Next step:** Run the benchmark of RFC 0073, "Benchmark: method and limits", on sds-01 with no
  other benchmark, and judge it by Q1 to Q6.
- **Done when:** a measurement with a queue analyzed while empty shows that the queue
  statements use index plans, and no cell costs more than without the change.
- **Estimate:**
  - Process time: about 35 minutes for the four runs. The seeds and the two smokes: unknown.
  - AI work: 100k to 200k tokens.

| Resource | Configured limit                         | Expected peak                 | Observed use |
| -------- | ---------------------------------------- | ----------------------------- | ------------ |
| CPU      | database `4,12`, runner `5,13`, no quota | 2 logical CPUs and 1 CPU      | unknown      |
| RAM      | database 1 GiB, runner 2 GiB             | below 1 GiB                   | unknown      |
| Storage  | none                                     | two new volumes: unknown      | unknown      |
| Time     | 40 minutes for each run                  | 9 minutes for each run        | unknown      |
| I/O      | none                                     | one WAL flush for each commit | unknown      |

Note: option A of RFC 0036, OL3 (`be607c8`), removes this state from the seeds of three cells
only. RFC 0073 names the cells that still start with it.
