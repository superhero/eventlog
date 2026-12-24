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
  - Process time: about 20 minutes, and one run that is unknown.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - Smoke: unknown, 1 run.
  - AI work: 300k to 600k tokens.

| Resource | Configured limit              | Expected peak  | Observed use |
| -------- | ----------------------------- | -------------- | ------------ |
| CPU      | `4-6`, no quota               | 3 logical CPUs | unknown      |
| RAM      | 1 GiB                         | 1 GiB          | unknown      |
| Storage  | none                          | 1 GiB          | unknown      |
| Time     | 125 minutes (adapter timeout) | unknown        | unknown      |
| I/O      | none                          | unknown        | unknown      |

- The runs use the CPU reservation of SOP 0019.
