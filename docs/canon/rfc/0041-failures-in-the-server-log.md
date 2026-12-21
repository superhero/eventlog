# RFC 0041: Failures in the server log

2026-11-28 to 2026-12-21 · Developer and Claude Code · Outcome: accepted, built; pg_cron runs
the jobs with no reload in QA (2026-12-21), the RDS check waits for the RDS probes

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
  problem. Answered for QA on 2026-12-21: the jobs run with no reload (see "pg_cron with no
  reload"). The RDS check stays open.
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

## pg_cron with no reload (2026-12-21, issue #27)

The premise of 2026-11-28 is out of date. In QA today, pg_cron runs the jobs after the setup
with no configuration reload. The reload in the index probe did nothing, and it is removed.

### The four points

- **`cron.database_name`:** it is the database of the extension. `qa/integration.js` asserts
  it before each run.
- **The `cron.schedule` transaction commits:** `build/init/9-lineage.sql` is one transaction,
  and the jobs exist after it.
- **The launcher log line:** `cron job 1 starting` comes in each run of the experiment below.
- **A job runs with no reload:** yes, in each of the 8 runs below, and in each saved run of
  `make chaos`, which never reloads.

### Local and QA

- The Compose database starts again after the init scripts. Its launcher reads the jobs at
  the start, so it cannot show the problem.
- A QA container and RDS create the extension and the jobs in a server that runs. The QA
  container is thus the case of RDS.

### Possible cause in pg_cron 1.6.7

The source shows one way to lose a change of the jobs. No run showed it.

- A backend that falls behind in the invalidation queue (4096 messages) gets a reset
  (`sinvaladt.c`). The reset calls each relcache callback with `InvalidOid`.
- The callback of pg_cron 1.6.7 ignores `InvalidOid` when it knows the OID of `cron.job`
  (`job_metadata.c`, `InvalidateJobCacheCallback`). Thus the launcher keeps its old job list.
- Upstream commit `f6771508` (pull request 406) also accepts `InvalidOid`. It is in 1.6.8,
  not in 1.6.7.
- A reload sets the cache of the launcher to not valid directly (`pg_cron.c`), so it always
  repairs the state. This agrees with the symptom of 2026-11-28.
- The cause of the symptom of 2026-11-28 is not found. The experiment cannot test the setup
  of that date. The lineage commit of today has 2,778 messages, so a reset from it alone is
  not possible today.

### Experiment

A temporary patch of `qa/integration.js` (not committed) started the server with
`cron.log_min_messages = debug4`, counted the invalidation messages of the setup with
`pg_waldump`, and waited for the first run row of `index builder` before any change of a job.
Each run was `make check-integration ONLY=validator-cache-key` on the workstation (4 CPUs).
The "idle" runs had the load of other sessions.

| Run             | Load at the start | Lineage commit, messages | Resets     | First run after the commit |
| --------------- | ----------------- | ------------------------ | ---------- | -------------------------- |
| Idle 1          | 6.2               | 2,778                    | 0          | 9.998 s                    |
| Idle 2          | 4.3               | 2,778                    | 0          | 9.991 s                    |
| Idle 3          | 6.2               | 2,778                    | 0          | 10.001 s                   |
| Load 1          | 12.2              | 2,778                    | 0          | 10.001 s                   |
| Load 2          | 17.6              | 2,778                    | 0          | 9.994 s                    |
| Load 3          | 20.7              | 2,778                    | 0          | 9.993 s                    |
| Load, no DEBUG4 | 18.7              | 2,778                    | not logged | 9.993 s                    |

- The whole setup has 97 commits with 7,209 messages. The largest commit is the lineage,
  with 2,778 messages. This is below the 4,096 of the queue, so one commit alone cannot reset
  the launcher.
- `pg_waldump` stopped at the end of the WAL in 2 of the 8 runs. In Load 1 it read the whole
  commit record. In the run of `concurrent-indexes` it did not, and it counted 2,644
  messages.
- `make check-integration ONLY=concurrent-indexes` passed with the reload removed, under the
  same load (17.9 at the start). Its first run of `index builder` came 10.006 s after the
  commit of the lineage.
- Decision rule, set before the runs: no reset and a run row in each run means that the cause
  is not reproduced, and no workaround is added. That applies.

### Changes

- `qa/concurrent-indexes.js` does not reload the configuration.
- New probe `qa/jobs-after-setup.js`. Each integration run waits for the first run row of
  `index builder` before it changes a job, and fails if no row comes in 60 s, or if the
  configuration was loaded after the start of the server. It adds about 10 s to each run of
  `make check-integration`.
- `qa/due-drain.js` keeps its fallback reload and the report field `pacer_reloaded`, because
  the cause above can occur on a host that is busy for a long time. Its comment names the
  cause. Three saved reports have `pacer_reloaded: false`.

### Options if a reset occurs

- **A:** after the lineage, the owner calls `cron.alter_job (jobid, active => active)` for
  each job in a second transaction. This sends the invalidation again.
- **B:** a reload as the last setup step. It repairs the state with no use of the
  invalidation queue. It needs the right to call `pg_reload_conf()`.
- **C:** the lineage in smaller transactions. This prevents the reset only for the setup.
- **D:** pg_cron 1.6.8. It corrects the callback. It waits for an RDS release.
- **E:** no change, and a reboot only if the jobs do not run after the setup.

A repair must not depend on an invalidation that can commit before the launcher reads the
reset. A also has that limit. Only D removes the cause.
B repairs the state with no use of the invalidation queue.

**Recommendation (Claude Code):** E now, because no run showed a reset. Take D when RDS has
pg_cron 1.6.8. Take B if the RDS check shows a lost job and the main user can reload.

### Risk at run time

The same cause can lose a later change: a `cron.schedule` or `cron.unschedule` of a build
job, or a `cron.alter_job` from a setting (lineage 0184). Each needs a reset of the launcher,
which needs about 4,096 messages while the launcher waits.

The lineage commit uses 2,778 of the about 4,032 messages that can come before a reset. When
it comes near 4,096, the loss becomes probable in the setup, and `qa/jobs-after-setup.js` then
fails.

### RDS check (not done)

No RDS work is done: the RDS probes need an approval, because an instance costs money.

- The RDS release notes (read 2026-12-21) list pg_cron 1.6.7 for PostgreSQL 18.1 to 18.7, and
  1.6.8 only for 19.0 Preview.
- `extversion` shows only `1.6`, so the check must be by behavior.
- Check: `SHOW cron.database_name` against the database of the extension. Set
  `cron.log_min_messages = debug4` in the parameter group before the setup. Run the setup in
  the running instance, look for `cache state reset`, and wait for the first run row of
  `index builder` with no reboot and no reload.
- Find whether the main user can call `pg_reload_conf()`. The RDS page of pg_cron does not say.

### Cost

- Process time: about 31 minutes. The 8 runs of the experiment with `make check-integration`,
  about 1.8 minutes each (14 minutes), `make check` 1 run (13 minutes), and `make format` 2
  runs.
- AI work: about 600k tokens: the plan 252k, the implementation 296k, and the review about
  50k.

Sources: [pg_cron 1.6.7](https://github.com/citusdata/pg_cron/tree/v1.6.7),
[pg_cron pull request 406](https://github.com/citusdata/pg_cron/pull/406),
[PostgreSQL `sinvaladt.c`](https://github.com/postgres/postgres/blob/REL_18_STABLE/src/backend/storage/ipc/sinvaladt.c),
[RDS PostgreSQL extensions](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html).
