As the developer of this project, I want to know why three cells switch between two costs
at 1 writer, so that the quick runs flag only real regressions.

Now `publish-single-group`, `publish-fanout` and `publish-patterns-10000` take about 0.83
or about 1.24 ms of database CPU for each event. Both quick runs flag them against the
full run.

- **Source:** [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Started:** 2026-12-23
- **Next step:** Run stage 1 one more time (`ol3-r-13` and later) on `6,14` at the run commit
  `86844aa`, and judge L3. Then run the pair at the quota for `publish-single-group` and
  `publish-patterns-10000`, and write the options for the fix (RFC 0036, "OL3: result of the
  smoke and stages 1 to 3", "Where the work continues").
- **Done when:** RFC 0036 (OL3) records what switches between the two modes, and the quick
  runs no longer flag the cells for that cause.
- **Estimate:**
  - Process time: about 2.5 hours serial for the runs of stages 1 to 3 and 5 (RFC 0036, "OL3:
    revision of 2026-12-22, before the first run"). Measured: 34 reports of stages 1 to 3 in
    2795 s, 30 to 100 s each ("OL3: result of the smoke and stages 1 to 3"). The rest: 10 to
    13 runs of stage 1, 8 runs at the quota, stage 5. Stage 4: not known before the decision.
  - AI work: 300k to 500k tokens for each cycle. Used: unknown.
