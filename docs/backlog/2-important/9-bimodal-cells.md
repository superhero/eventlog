As the developer of this project, I want to know why three cells switch between two costs
at 1 writer, so that the quick runs flag only real regressions.

Now `publish-single-group`, `publish-fanout` and `publish-patterns-10000` take about 0.83
or about 1.24 ms of database CPU for each event. Both quick runs flag them against the
full run.

- **Source:** [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Started:** 2026-12-22
- **Next step:** Run the three cells at 1 writer several times, and compare the plans and
  statements of a fast and a slow run.
- **Done when:** RFC 0036 (OL3) records what switches between the two modes, and the quick
  runs no longer flag the cells for that cause.
- **Estimate:** 2 days.
  - 4 hours: run the cells with `make bench PROFILE=quick ONLY=<cells>`, alone on the
    machine.
  - 6 hours: compare the plans and statements, and find the cause.
  - 4 hours: make a fix or explain the flag, and run the cells again.
  - 2 hours: record the result in RFC 0036.
