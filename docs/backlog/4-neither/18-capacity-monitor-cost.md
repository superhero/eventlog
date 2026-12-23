As the developer of this project, I want the cost of the event loop monitors and of
`pg_stat_statements` in the capacity and latency runs measured, so that each capacity run uses the
least intrusive evidence that is sufficient.

Now `qa/capacity.js` resets `pg_stat_statements` before each measurement and reads the top
statements after it. The extension also records each statement in the measured span. The load
generator runs an event loop monitor (`monitorEventLoopDelay`, resolution 10 ms) in each
window. `qa/latency.js` also runs an event loop monitor (resolution 1 ms) in each window. Item
`instrument-cost` (RFC 0072) measured only the reads of the cgroup counters.

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Not measured";
  [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "Not measured"
- **Next step:** Write the cells, the states and the limit, as RFC 0072 does: one capacity
  workload, with and without each instrument, in a balanced order, on `4,12`.
- **Done when:** An RFC gives the paired difference and its spread for each instrument, in
  CPU for each event and in the p95, and SOP 0006 says when a run uses each instrument.
- **Estimate:**
  - Process time: about 3 to 5 hours, from RFC 0072 (rules, a pilot and measured runs).
  - AI work: 200k to 400k tokens.

| Resource | Configured limit                 | Expected peak                 | Observed use |
| -------- | -------------------------------- | ----------------------------- | ------------ |
| CPU      | `4,12`, no quota; generator pair | 2 logical CPUs, and generator | unknown      |
| RAM      | 1 GiB database, 2 GiB runner     | 1 GiB                         | unknown      |
| Storage  | none                             | 2 GiB (seed template)         | unknown      |
| Time     | 125 minutes for each adapter run | 60 minutes for one run        | unknown      |
| I/O      | none                             | the commits of the workload   | unknown      |

- The seed version is a hash of `seedTemplate` and `aggregatePartitions` in `qa/capacity.js`.
  A change to them builds new seeds.
