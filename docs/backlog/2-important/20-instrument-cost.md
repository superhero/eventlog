As the developer of this project, I want the cost of each benchmark instrument measured, so
that each run uses the least intrusive evidence that is sufficient.

Now the harness reads the cgroup counters on the host (`host`), in the database (`sql`) or in
the container (`exec`), and records the collector and the duration of each read (issue #17).
No run measured what each collector, the event loop monitor or `pg_stat_statements` costs.
sds-01 has no `perf` and no `turbostat`, and `perf_event_paranoid` is 2.

Two parts of `qa/microbench.js` do not follow the method yet:

- The registration step starts its own container (`registrationStep`), alone or in a full
  run. With `STEP=registration` alone, the run has no preflight, no start gate, no isolation
  label, no environment record and no OOM rule. In a full run, the records of the main
  container do not cover the container of the step.
- One helper reads `cpu.stat` with `docker exec` at the edges of a measured span, and other
  steps read `cpu.stat` with `pg_read_file` in the measured database.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "Not measured" and
  "What stays open"; [RFC 0072](../../canon/rfc/0072-instrument-cost.md)
- **Stopped:** 2026-12-22, the process time of the cycle reached its limit (SOP 0020)
- **Next step:** Continue stage 1 of RFC 0072 with the two steps `instrument-idle` and
  `instrument-busy` in `qa/microbench.js`, with `NEIGHBOR`, `BUDGET` for the two steps, the
  `Makefile`, `make help`, `tests/make/make.feature` and SOP 0006. They use the rules of
  `qa/instrument-cost.js`. The span counters, the forced collector, the end check of the
  neighbors and the registration step are done. Then the gate samples of `7,15` and the smokes
  on sds-01.
- **Done when:**
  - The RFC gives the paired difference and its spread for each collector in each cell, and
    the benchmark SOP names the collector that each run must use.
  - The registration step has the preflight, the gate, the label, the environment record
    and the OOM rule of the other steps, alone and in a full run.
  - Each read at the edge of a measured span uses that collector, or the RFC shows that its
    cost is below the limit.
  - The record gives the frequency and the thermal counters in the measured span, not only
    at its edges.
  - The record gives the other work on the database cores as a computed difference.
- **Estimate:**
  - Process time: about 3.5 to 5 hours serial, in 3 cycles of SOP 0020 (RFC 0072). The runs
    of the item go one at a time on `7,15`, so the elapsed time is about the same.
    - `make format`, `make lint`, `make check`: about 16 minutes together (RFC 0061, RFC 0064),
      4 times.
    - Adapter, `registration`: 156 s (RFC 0070, entry 10), 1 run. `validation,registration`:
      about 191 s (RFC 0070), 1 run.
    - Adapter, smoke of two runs at once: about 10 minutes (`attempt-checkpoint`, 551 s,
      RFC 0070), 1 time.
    - Adapter, pilot: `instrument-idle` about 40 minutes (19 rows of 126 s),
      `instrument-busy` about 17 minutes (37 rows of 27 s). Calculated, 1 run each.
    - Adapter, measured: `instrument-idle` about 27 minutes, `instrument-busy` about
      14 minutes. Calculated, 1 run each and at most 2 more each.
    - Adapter, `job-interval`: 852 s (RFC 0070, entry 13), 1 run.
  - AI work: 300k to 500k tokens.

| Resource | Configured limit                                       | Expected peak                       | Observed use |
| -------- | ------------------------------------------------------ | ----------------------------------- | ------------ |
| CPU      | `7,15`, no quota; `6,14` for the neighbor of the pilot | 2 logical CPUs (4 in the pilot)     | unknown      |
| RAM      | 1 GiB for each database, 2 GiB for each runner         | 1 GiB (2 GiB in the pilot)          | unknown      |
| Storage  | none                                                   | 1 GiB (2 GiB in the pilot)          | unknown      |
| Time     | 125 minutes for each adapter run                       | 40 minutes for one run              | unknown      |
| I/O      | none                                                   | unknown; the pilot neighbor commits | unknown      |

- `perf stat` needs a root install and a lower `perf_event_paranoid`. Get the approval of the
  developer first.
- A failure to find a difference is not a proof that the cost is small. Report the result as
  inconclusive when the spread is larger than the limit.
