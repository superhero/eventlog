As the developer of this project, I want a prototype of design C1, so that a transition that
frees capacity can assign due work with no wait for the pacer.

Now a confirmation assigns no due work, because it gives no clock (`lineage/0060:12`).

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Options" and
  "Evidence plan"
- **Blocked by:**
  - `pacer-drain-harness`
- **Blocks:**
  - `pacer-drain-comparison`
- **Next step:** Write one pgTAP assertion that a confirmation leaves passed due work with no
  assignment, then write design C1 as a file for the benchmark only.
- **Done when:** the checks of the evidence plan for part 1 pass in the database of the step,
  and a smoke of 1000x1 passes.
- **Estimate:**
  - Process time: about 20 minutes.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
  - AI work: 300k to 600k tokens.
