# RFC 0041: Failures in the server log

2026-11-28 · Developer and Claude Code · Outcome: accepted, built

Replaces the failure table of RFC 0006. Resolves RFC 0036 FC6.

## Problem

- Each failed write is stored twice: PostgreSQL writes the error to the server log by
  default (`log_min_messages`, `log_min_error_statement`), and the entry points also
  insert it into `event_failures`.
- The insert must survive the rollback that the raise causes, so it goes through `dblink`,
  in a new connection for each failure. That costs about 5.6 ms of server time, limits the
  record to 83–156 failures per second, and uses one of 8 connection slots (RFC 0006).
- A `COMMIT` in the procedure is no alternative: PostgreSQL does not allow it in a
  `SECURITY DEFINER` procedure, or inside the caller's transaction.

## Decision (developer, 2026-11-28)

- A failed write raises its error to the client, and the server log is the record. On RDS,
  the log goes to CloudWatch Logs.
- Remove `dblink`, the loopback server, the `failure_recorder` role, `event_failures`,
  `failure_insert`, `failure_raise` and `failure_record_and_raise`.
- The entry points keep the retry of a deadlock or lock timeout (ADR B01). They are renamed
  from `…_with_failure_logging` to `…_with_retry`. Nothing is deployed, so no client
  breaks.
- The log keeps its default content: the error and the statement text, with no parameter
  values. The event body can hold personal data. The error message names the subject, the
  event name and the version.
- Clients no longer get a `failure_id`. They handle the error as any PostgreSQL error.

## Changes to do

| Where      | Change                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sql/`     | Remove the extension, the server, the role, the table and the three procedures. The kernel gets smaller (RFC 0037).                                    |
| `lineage/` | The 5 entry points, changed in place (ADR A03): retry, then raise. The kernel entry point the same.                                                    |
| ADR        | A07 superseded. B03 revised: the server log is the record.                                                                                             |
| SOP        | 0002 and 0009 without the failure record.                                                                                                              |
| QA         | Remove `qa/failure-loopback-ssl.js` and the failure parts of the other scripts. The `append-failing` workload measures the failure path again.         |
| Tests      | Remove `tests/pgtap/failure-recording.sql` and `tests/failure-diagnostics.feature`, or keep the scenarios that test the raise. Update the other tests. |
| RFC        | 0006 and 0036 FC6 point here.                                                                                                                          |

## Changes (2026-11-28)

- The six entry points are renamed to `…_with_retry`. The lineage files keep their numbers.
  Each one catches only a deadlock or lock timeout, retries it up to three times, then
  re-raises it with `RAISE;`. Every other error reaches the caller unchanged.
- Removed: the `dblink` extension, the loopback server, the `failure_recorder` role,
  `event_failures`, `failure_insert`, `failure_raise` and `failure_record_and_raise`.
- Removed QA: `qa/failure-loopback-ssl.js`, and the plpgsql_check filter for
  `failure_insert` (`qa/plpgsql-findings.js` and its test).
- `tests/pgtap/failure-recording.sql` is replaced by `tests/pgtap/write-retry.sql`. It checks
  the retry, the raised diagnostics, and that no failure table, extension or login exists.
  The other tests check the raised SQLSTATE instead of the record.
- `failure-diagnostics.feature` now specifies the raise. The other features have no
  failure record steps.
- The `append-failing` workload counts the raised `no schema for` errors. Its report field
  is now `failures_per_second`.
- ADR A07 is superseded, ADR B03 is revised, and SOPs 0002, 0009, 0011 and 0013 are updated.

## Open

- The QA database got its pg_cron jobs running only after a configuration reload. The TLS
  probe used to reload it and hid this. The index probe now reloads it. Check whether a
  database that creates the extension in a running server, as on RDS, has the same
  problem.
- Measure the failure path after the change with `append-failing`. The expected gain is
  large, about 5.6 ms of server time for each failure.

## Result (2026-11-28)

`make bench PROFILE=capacity ONLY=append-failing`, A is `main` (`ee16983`), B this branch.

| Writers | A, failures/s | B, failures/s | A, p95   | B, p95       |
| ------- | ------------- | ------------- | -------- | ------------ |
| 1       | 185–188       | 3,831–3,925   | 49–55 ms | 0.26–0.29 ms |
| 2       | 73–81         | 3,464–3,583   | 93 ms    | 0.34–0.35 ms |
| 4       | 60–62         | 1,913–2,152   | 103 ms   | 0.68–0.73 ms |

The failure path is 20–48 times faster, far outside the margin. A failure now costs about
the same as a successful append.

## pg_cron after a late CREATE EXTENSION (researched 2026-11-28)

In QA, the index builder job ran only after `pg_reload_conf()`. Not confirmed elsewhere:

- The pg_cron and RDS documentation do not describe it. On RDS, AWS advises a reboot when
  the launcher does not run.
- No community report matches it with a known cause.
- The pg_cron source (`main`) says that no reload is needed. `cron.schedule` sends a
  relcache invalidation at commit, and the launcher then reloads its job list. A reload
  forces the same refresh. A narrow race between the snapshot and the lock in
  `LoadCronJobList` can lose the invalidation, but it does not explain a repeatable
  symptom.

Left for the RDS probes. Check there: `cron.database_name` against the database of the
extension, that the `cron.schedule` transaction commits, the launcher log line
`cron job N starting`, and whether the job runs without a reload.

Sources: [pg_cron](https://github.com/citusdata/pg_cron),
[pg_cron.c](https://github.com/citusdata/pg_cron/blob/main/src/pg_cron.c),
[pg_cron issue 61](https://github.com/citusdata/pg_cron/issues/61),
[Crunchy Data pg_cron documentation](https://access.crunchydata.com/documentation/pg_cron/latest/pdf/pg_cron.pdf),
[RDS pg_cron](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL_pg_cron.html),
[AWS re:Post, pg_cron issues](https://repost.aws/knowledge-center/rds-postgresql-pgcron-issues).
