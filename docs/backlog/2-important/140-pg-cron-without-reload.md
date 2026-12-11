As an operator, I want the pg_cron jobs to run without a configuration reload, so that the
index builder and the other system jobs run on a new RDS database.

Now the QA database runs no pg_cron job until `pg_reload_conf()`. The probe
`qa/concurrent-indexes.js` reloads the configuration to hide this. RDS also creates the
extension in a server that already runs, so it can have the same problem.

- **Source:** [RFC 0041](../../canon/rfc/0041-failures-in-the-server-log.md)
- **Next step:** Remove the reload from the probe, and find the cause in a local database.
- **Done when:** RFC 0041 records whether a job runs without a reload, locally and on RDS,
  and the probe has no reload, or RFC 0041 records why the reload stays.
- **Estimate:** 1 day.
  - 1 hour: run the probe without the reload, and read the launcher log.
  - 4 hours: check the four points below, and find the cause.
  - 2 hours: make a fix, and run `make check`.
  - 1 hour: record the result in RFC 0041.

Check these points (RFC 0041): `cron.database_name` against the database of the extension,
that the `cron.schedule` transaction commits, the launcher log line `cron job N starting`,
and whether the job runs without a reload. The pg_cron source says that no reload is
necessary. Do the RDS check on the instance of the RDS probes.
