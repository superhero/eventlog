As the developer of this project, I want to know why three cells switch between two costs
at 1 writer, so that the quick runs flag only real regressions.

In the M5 reports of 2026-11-28 and 2026-11-29, `publish-single-group`, `publish-fanout` and
`publish-patterns-10000` took about 0.83 or about 1.24 ms of database CPU for each event, and
both quick runs flagged them against the full run. These values are history only. On sds-01 at
`86844aa`, only `publish-fanout` switches, and only in a rare window. The two other cells do
not switch (RFC 0036, "OL3: result of the repeat of stage 1 and of the pair at the quota").

- **Source:** [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md)
- **Started:** 2026-12-23
- **Next step:** When sds-01 has no other run, run the smoke, stage 4 and stage 5 alone on
  `6,14`, with A at the commit before the change and B at the change (RFC 0036, "OL3:
  decision, option A, and the revision of stage 4", "OL3: the change of option A").
- **Done when:** RFC 0036 (OL3) records what switches between the two modes, and the quick
  runs no longer flag the cells for that cause.
- **Estimate:**
  - Process time: about 2.5 hours serial for the runs of stages 1 to 3 and 5 (RFC 0036, "OL3:
    revision of 2026-12-22, before the first run"). Measured: 34 reports of stages 1 to 3 in
    2795 s, 30 to 100 s each ("OL3: result of the smoke and stages 1 to 3"). The repeat of
    stage 1 and the pair at the quota: 18 reports from 09:21 to 09:56 UTC, 83 to 86 s each
    ("OL3: result of the repeat of stage 1 and of the pair at the quota"). The rest: stage 4
    (23 runs, about 40 minutes) and stage 5 (about 20 minutes), both alone, and the new seeds
    (unknown).
  - AI work: 300k to 500k tokens for each cycle. Used: unknown.
