As an operator, I want a due backlog to drain quickly after downtime also with few free
consumers, so that the due work is not late for hours.

Now each pacer round sleeps 0.1 s (`pg_sleep(0.1)` in
`lineage/0142-consumer-queues-pace.sql`). Part B of RFC 0035 measured about 8 events each
second for each free consumer: 10,000 rows with one consumer took 20 minutes, and 100,000 rows
take about 3.4 hours (computed). The developer did not decide if the design changes. The runs
of 2026-12-12 and 2026-12-13 are not accepted or rejected. The decision of 2026-12-13 rejected
only method change 14 and a new run of cell 100000x10.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Result of the
  measured runs (2026-12-12)" and "Result of part A after change 13 (2026-12-13)"
- **Next step:** Ask the developer to decide on the pacer round and on the runs of 2026-12-12
  and 2026-12-13.
- **Done when:** RFC 0035 records the decision on the pacer round and on those runs. If the
  design changes, a part B drain of cell 10000x1 on reserved CPUs records the new rate.
- **Estimate:**
  - Process time: about 40 minutes if the design changes, else none.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - `make bench-micro STEP=due-drain-pacer CELLS=10000x1 CPUSET=4-6 CGROUP_PARENT=bench.slice`:
      about 20 minutes (1219 s in run B of 2026-12-12), 1 run.
  - AI work: 20k to 40k tokens for the decision only; 150k to 300k tokens with a design
    change.

| Resource | Configured limit | Expected peak  | Observed use               |
| -------- | ---------------- | -------------- | -------------------------- |
| CPU      | `4-6`, no quota  | 3 logical CPUs | unknown                    |
| RAM      | 1 GiB            | 1 GiB          | unknown                    |
| Storage  | none             | 1 GiB          | unknown                    |
| Time     | none             | 20 minutes     | 1219 s (run B, 2026-12-12) |
| I/O      | none             | unknown        | unknown                    |

The item `remaining-settings` also lists the sleep of the pacer round. Decide the round first,
so that a setting does not get a value that the design removes.
