As the developer of this project, I want the start gate of the benchmarks on reserved CPUs to
have a limit from a pilot, so that a run starts only on idle reserved CPUs.

Now SOP 0019 gives the procedure, the evidence and the rules, and ADR A09 names the environment
record (issue #18). The memory mark has its rule (issue #16). The start gate reads the busy
share of each reserved CPU and its siblings, but `GATE_LIMIT` in `qa/environment.js` is `null`,
so the gate only records.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "Session of
  2026-12-12: outcome"
- **Next step:** On sds-01, with the CPUs reserved and no benchmark container, record about
  1 minute of gate samples, as SOP 0019, "Setting the gate limit", says.
- **Done when:** `GATE_LIMIT` has a value from the pilot, committed before the first run that
  it judges, and RFC 0061 records the samples.
- **Estimate:**
  - Process time: about 12 minutes.
    - The gate pilot on sds-01: about 1 minute of samples for each state, 2 states (the
      plan of issue #18).
    - `make check`: about 10 minutes (RFC 0064), 1 run.
  - AI work: 30k to 60k tokens.

| Resource | Configured limit | Expected peak | Observed use |
| -------- | ---------------- | ------------- | ------------ |
| CPU      | `4,12`, no quota | less than 1 % | unknown      |
| RAM      | none             | 50 MiB        | unknown      |
| Storage  | none             | none          | unknown      |
| Time     | none             | 2 minutes     | unknown      |
| I/O      | none             | none          | unknown      |
