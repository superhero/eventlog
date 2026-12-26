As an administrator, I want the read of the paces to show the real peak of the assignments, so
that a burst across two seconds is not hidden.

Now `statistics_read_paces` counts the queue rows in fixed windows. It misses a peak across
two windows, and each released or recovered assignment, because the row keeps only its last
assignment time.

- **Source:** [RFC 0069](../../canon/rfc/0069-lifecycle-measurements-and-backpressure-limits.md),
  "Finding: the admin read of the paces"; issue [#24](https://github.com/superhero/eventlog/issues/24)
- **Started:** 2026-12-26
- **Next step:** Measure the cost of option B of question 9 of RFC 0069, then build it.
- **Done when:** RFC 0069 records the decision. If the read changes, pgTAP proves a peak of 101
  for 60 assignments at 990 ms and 41 at 1,010 ms, and that a released and reassigned queued
  event counts two times.
- **Estimate:**
  - Process time: about 23 minutes.
    - `make check`: about 690 s (RFC 0066), 2 runs.
  - AI work: 80k to 160k tokens.
