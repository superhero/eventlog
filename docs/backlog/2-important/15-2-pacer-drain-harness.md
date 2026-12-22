As the developer of this project, I want the due-drain harness to compare designs of the
pacer, so that the prototypes of event-driven pacing have one method.

Now `qa/due-drain.js` runs only main, waits for the runs of pg_cron, and records no time-only
cell.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Rule for the
  prototypes" and "Evidence plan"
- **Blocks:**
  - `continuation-prototype`
  - `timer-prototypes`
  - `pacer-drain-comparison`
- **Next step:** Add a design switch, a start signal and the three timings to
  `qa/due-drain.js`, with unit tests in `qa/due-drain.test.js`.
- **Done when:** the harness has the design switch, the start signal, the three timings, the
  strict window self-check, the paced cell, the time-only cells and the new validity row,
  with their numbers in RFC 0035 before the first smoke of the comparison,
  with unit tests. `make help` and SOP 0006 name them. `make check` passes, and a smoke of
  each new cell with the design `main` passes its gate.
- **Estimate:**
  - Process time: about 20 minutes, and the smokes, which are unknown.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
  - AI work: 200k to 400k tokens.

| Resource | Configured limit              | Expected peak  | Observed use |
| -------- | ----------------------------- | -------------- | ------------ |
| CPU      | `4-6`, no quota               | 3 logical CPUs | unknown      |
| RAM      | 1 GiB                         | 1 GiB          | unknown      |
| Storage  | none                          | 1 GiB          | unknown      |
| Time     | 125 minutes (adapter timeout) | unknown        | unknown      |
| I/O      | none                          | unknown        | unknown      |

- The runs use the CPU reservation of SOP 0019.
