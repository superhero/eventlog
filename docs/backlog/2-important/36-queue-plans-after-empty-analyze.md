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
  the fix (2026-12-23)"
- **Next step:** Write an RFC for option C: list the queue statements that read
  `consumer_queues`, move the statement of lineage 0057 into a small function (as lineage
  0150), and set the rules of a measurement before the run.
- **Done when:** a measurement with a queue analyzed while empty shows that the queue
  statements use index plans, and no cell costs more than without the change.
- **Estimate:**
  - Process time: unknown. `make check` about 12 minutes (RFC 0061), 2 runs. The benchmark
    runs: unknown before the RFC.
  - AI work: 300k to 500k tokens.

| Resource | Configured limit                         | Expected peak                 | Observed use |
| -------- | ---------------------------------------- | ----------------------------- | ------------ |
| CPU      | database `6,14`, no quota, runner 2 CPUs | 2 logical CPUs and 1 CPU      | unknown      |
| RAM      | database 1 GiB, runner 2 GiB             | below 1 GiB                   | unknown      |
| Storage  | none                                     | one new set of seeds          | unknown      |
| Time     | 20 minutes for each run                  | unknown                       | unknown      |
| I/O      | none                                     | one WAL flush for each commit | unknown      |

Note: option A of RFC 0036, OL3 (`be607c8`), removes this state from the capacity seeds.
Thus a measurement for this item needs a seed that is analyzed while its queue is empty, as
at `68c712b`, the commit before option A.
