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
  "What stays open"
- **Next step:** Write the stages, the materiality limit and the cells in an RFC: first the
  `host` collector against `sql` and `exec` in one CPU-bound and one idle step, then
  `perf stat` for the frequency only if the counters are not sufficient.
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
  - Process time: unknown. A pilot of each cell gives the first value.
    - `make bench-micro STEP=job-interval`: about 14 minutes (SOP 0006), 3 runs.
    - `make bench-micro STEP=validation`: about 1 minute, 3 runs.
  - AI work: 100k to 200k tokens.

| Resource | Configured limit | Expected peak  | Observed use |
| -------- | ---------------- | -------------- | ------------ |
| CPU      | `4,12`, no quota | 2 logical CPUs | unknown      |
| RAM      | 1 GiB            | 1 GiB          | unknown      |
| Storage  | none             | 1 GiB          | unknown      |
| Time     | none             | unknown        | unknown      |
| I/O      | none             | unknown        | unknown      |

- `perf stat` needs a root install and a lower `perf_event_paranoid`. Get the approval of the
  developer first.
- A failure to find a difference is not a proof that the cost is small. Report the result as
  inconclusive when the spread is larger than the limit.
