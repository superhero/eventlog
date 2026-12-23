As the developer of this project, I want to know why three cells switch between two costs
at 1 writer, so that the quick runs flag only real regressions.

In the M5 reports of 2026-11-28 and 2026-11-29, `publish-single-group`, `publish-fanout` and
`publish-patterns-10000` took about 0.83 or about 1.24 ms of database CPU for each event, and
both quick runs flagged them against the full run. These values are history only. On sds-01
at `86844aa`, only `publish-fanout` switches: in the window that is open about 67.6 s after
the start of a run, in 3 of 20 runs. The two other cells do not switch (RFC 0036, "OL3:
result of the repeat of stage 1 and of the pair at the quota").

Option A (`be607c8`) gave the seeds the statistics of a queue with work, but autovacuum
removed them from the templates after the build. The item is open again (RFC 0036, "OL3:
revision of 2026-12-23, item 9 open again").

- **Source:** [RFC 0036](../../canon/rfc/0036-review-of-all-branches.md),
  [issue #27](https://github.com/superhero/eventlog/issues/27)
- **Started:** 2026-12-23
- **Next step:** Move the commits of the branch `ol3-narrow-statistics` to `main`. Then run
  the smoke, the pair at B and stage 5 alone on sds-01 at the commit on `main`, by the rules of
  "OL3: revision of 2026-12-23, item 9 open again". If they pass, close the item, and make the
  capacity reference by RFC 0061 (R2 to R5).
- **Done when:** RFC 0036 (OL3) records what switches between the two modes, the seeds keep
  the statistics of a queue with work until each copy (no sample with
  `seed_statistics_lost`), and the quick runs no longer flag the cells for that cause.
- **Estimate:**
  - Process time: the smoke, 8 runs of the pair and stage 5, about 35 minutes serial (stage 4
    and 5 records: 34 to 88 s for each run, the reference 274 s). The capacity reference P
    and R: about 62 and 43 minutes (RFC 0061). `make format`, `make lint` and `make check`:
    about 16 minutes.
  - AI work: 300k to 500k tokens for each cycle. Used: unknown.
