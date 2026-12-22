As the developer of this project, I want prototypes of the timer designs T1, T2 and L, so
that time-only work is assigned at its due time with no fixed poll.

Now the pacer sleeps 100 ms after each round, and runs 55 s in each minute.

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
  - AI work: 400k to 800k tokens.

The rule "the capacity is blocked" uses the gates of today. The gates of issues #25 and #26
join when they exist.
