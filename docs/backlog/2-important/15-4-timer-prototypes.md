As the developer of this project, I want prototypes of the timer designs T1, T2 and L, so
that time-only work is assigned at its due time with no fixed poll.

T1 is built (2026-12-28): the pacer sleeps until the next time that can give it work, at most
100 ms. T2 and L are not built. They matter only if 100 ms is too late for an event that is due
immediately.

- **Source:** [RFC 0035](../../canon/rfc/0035-pacing-and-scheduled-work.md), "Options" and
  "Evidence plan"
- **Blocked by:**
  - `pacer-drain-harness`
- **Blocks:**
  - `pacer-drain-comparison`
- **Next step:** Write the query of the next wake-up as code for the benchmark only.
- **Done when:** the query of the next wake-up, T1, T2 and the reference L each pass their
  checks and a smoke of the time-only cells.
- **Estimate:**
  - Process time: about 20 minutes, and the smokes, which are unknown.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - Smoke: unknown, 1 run.
  - AI work: 400k to 800k tokens.

| Resource | Configured limit              | Expected peak  | Observed use |
| -------- | ----------------------------- | -------------- | ------------ |
| CPU      | `4-6`, no quota               | 3 logical CPUs | unknown      |
| RAM      | 1 GiB                         | 1 GiB          | unknown      |
| Storage  | none                          | 1 GiB          | unknown      |
| Time     | 125 minutes (adapter timeout) | unknown        | unknown      |
| I/O      | none                          | unknown        | unknown      |

- The runs use the CPU reservation of SOP 0019.

The rule "the capacity is blocked" uses the gates of today. The gates of issues #25 and #26
join when they exist.
