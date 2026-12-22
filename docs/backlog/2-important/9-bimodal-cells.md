As the developer of this project, I want to know why three cells switch between two costs
at 1 writer, so that the quick runs flag only real regressions.

Now `publish-single-group`, `publish-fanout` and `publish-patterns-10000` take about 0.83
or about 1.24 ms of database CPU for each event. Both quick runs flag them against the
full run.

- **Source:** [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Started:** 2026-12-22
- **Next step:** Run the smoke `ol3-smoke-offset-2` and stages 1 to 3 on the pair `6,14`
  from a clean worktree at the run commit (RFC 0036, "OL3: run commit").
- **Done when:** RFC 0036 (OL3) records what switches between the two modes, and the quick
  runs no longer flag the cells for that cause.
- **Estimate:** 2 days.
  - 4 hours: run the cells through the adapter on the reserved pair `6,14` (RFC 0036,
    "OL3: revision of 2026-12-22, before the first run").
  - 6 hours: compare the plans and statements, and find the cause.
  - 4 hours: make a fix or explain the flag, and run the cells again.
  - 2 hours: record the result in RFC 0036.
  - Process time: about 2.5 hours serial for the runs of stages 1 to 3 and 5, and the
    resource table, in the revision. Stage 4: not known before the decision.
  - AI work: 300k to 500k tokens.
