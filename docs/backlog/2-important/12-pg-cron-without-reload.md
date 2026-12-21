As an operator, I want the pg_cron jobs to run without a configuration reload, so that the
index builder and the other system jobs run on a new RDS database.

Now a QA database runs the jobs with no reload, in 8 of 8 runs, also under load (RFC 0041,
2026-12-21). The index probe has no reload. RDS is not checked: it also creates the extension
in a server that runs, and it has pg_cron 1.6.7, which can lose a change of the jobs after a
reset of the launcher.

- **Source:** [RFC 0041](../../canon/rfc/0041-failures-in-the-server-log.md), "pg_cron with no
  reload"
- **Stopped:** 2026-12-21, the RDS check needs the approval of `rds-probes`.
- **Blocked by:**
  - `rds-probes`
- **Next step:** Do the RDS check of RFC 0041, "RDS check (not done)", on the instance of the
  RDS probes.
- **Done when:** RFC 0041 records whether a job runs without a reload, locally and on RDS,
  and the probe has no reload, or RFC 0041 records why the reload stays.
- **Estimate:**
  - Process time: about 30 minutes on RDS, unknown, 1 setup of a new database.
    - The QA part is done: `make check-integration` 13 runs of about 2 minutes, and
      `make check` 1 run (2026-12-21).
  - AI work: 50k to 100k tokens for the RDS part.
