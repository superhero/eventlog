# RFC 0031: Indexes on populated tables

2026-11-23 · Developer and Claude Code · Outcome: accepted (option B), consumer design
2026-11-25, built 2026-11-25

Follows RFC 0021.

## Problem

- A structure event runs its definition inside the append's transaction (ADR B04).
- `CREATE INDEX` blocks inserts, updates and deletes on the table until the transaction
  commits. On a table with millions of rows, the build takes minutes, and all writes to
  the table wait.
- `CREATE INDEX CONCURRENTLY` does not block writes, but PostgreSQL does not allow it in a
  transaction. `DROP INDEX` has the same problem.
- Before the first deployment, this has no effect, because each table is empty when its
  index event runs. After it, an index such as `consumers_online` (RFC 0027) on a full
  table blocks writes.

## Options

| Option                          | How                                                                                    | Result                                                                                                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Synchronous call through dblink | The projection runs the concurrent build on a second connection, and waits             | Not possible. The build waits for each older transaction to end, which includes the append. The append waits for the build. Both wait until `statement_timeout`. |
| A. `dblink_send_query`          | The projection starts the build, and does not wait                                     | A rolled-back append still builds the index. The build depends on the caller's session.                                                                          |
| B. A pg_cron job                | The projection schedules the build. The job runs after the commit, in its own process. | **Chosen** (developer). A rollback also removes the job. pg_cron is necessary for scheduled work too (RFC 0035, branch `pacing-and-schedules`).                  |

## Design

1. **Events.** An index file for a populated table uses the kind
   `index created concurrently` or `index dropped concurrently`. The definition holds the
   `CONCURRENTLY` statement.
2. **Projection.** It does not run the definition. It schedules a pg_cron job whose
   command is the definition, with `IF NOT EXISTS` or `IF EXISTS`. The job is part of the
   append's transaction.
3. **The job runs once.** pg_cron has no one-off job. So the job has an interval, and is
   removed when its first run ends (point 4). pg_cron never runs two instances of one job
   at a time, so a long build does not start twice.
4. **The result is an event, without a poll.** pg_cron writes each run to
   `cron.job_run_details`, and sets its status when the run ends. A trigger on that table
   reacts to the end of a build job:
   - valid index, or index gone: it appends "concurrent index succeeded";
   - failed run, or an index that is not valid: it appends "concurrent index failed", with
     pg_cron's message;
   - in both cases, it removes the job.

   Both events have the subject "derived behavior" and the body `{name, kind}`, plus
   `message` for a failure. "index dropped" is already a structure kind, so the result
   events have other names.
5. **An invalid index stays.** A failed concurrent build leaves an invalid index, which
   costs time on each write. "concurrent index failed" makes it visible. A person decides what
   to do, for example drop it and append the event again.
6. **Replay and a new database.** The same path. The tables are empty or small, so the
   build is fast. A replay waits for "concurrent index succeeded" before it continues.
7. **Rule (SOP 0011):** after the first deployment, a new index on a table with data uses
   the concurrent kind. An index on a new, empty table can still use `index created`.

## Prerequisites (shared with RFC 0035)

- pg_cron in `shared_preload_libraries`. On RDS, a parameter group change and a reboot.
  Locally, the `Dockerfile` and `compose.yaml`.
- `cron.database_name` is the event database, because pg_cron is installed in one database
  of a cluster. Then the projection can schedule a job in its own transaction.
- SOP 0008 (adding an extension) and SOP 0012 if a package is necessary.

## To verify with a test

These are from the documentation or from reading, not from a run:

1. A synchronous concurrent build through dblink hangs (the reason that option B exists).
2. `cron.schedule` in a transaction that rolls back schedules nothing.
3. A pg_cron job can run `CREATE INDEX CONCURRENTLY` as its only statement.
4. A trigger on `cron.job_run_details` runs when pg_cron sets the status, and can append an
   event as the owner. pg_cron owns the table, so the owner of the event stream needs the
   right to create the trigger. On RDS, check that the main user has it.
5. During the build, inserts into the table do not wait.

## Build plan

| #   | Where                                                | Change                                                                                               |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | `Dockerfile`, `compose.yaml`, `sql/0-extensions.sql` | pg_cron, `shared_preload_libraries`, `cron.database_name`. SOP 0008.                                 |
| 2   | `tests/pgtap/`, `qa/` probe                          | The checks in "To verify" 1 to 5, before the design depends on them.                                 |
| 3   | `build.js`                                           | Accept event names of three words.                                                                   |
| 4   | `sql/9-init.sql`                                     | Contracts: "concurrent index succeeded" and "concurrent index failed". Only the system appends them. |
| 5   | `sql/4-triggers.sql`                                 | `on_derived_behavior`: schedule the job for the two new kinds.                                       |
| 6   | `sql/`                                               | The trigger on `cron.job_run_details`, and its function.                                             |
| 7   | `qa/replay-structure.js`                             | Wait for "concurrent index succeeded" before the next event.                                         |
| 8   | Docs                                                 | SOP 0011: the rule in point 7. ADR B04: indexes on populated tables. RFC 0021 refers here.           |
| 9   | `tests/*.feature`                                    | Scenarios for both kinds, the failure, the rollback, and the replay.                                 |

## Revised design (2026-11-25)

RFC 0036 found nine issues (CI1–CI9). This design replaces "Design" points 1–6 and the
names in "Open questions". The prerequisites, the probes and the build plan stay, with the
changes below.

1. **Events.** A request is not a result, so the names say what happened:
   - `concurrent index scheduled`: `{name, action, definition}`, where `action` is `create`
     or `drop`;
   - `concurrent index succeeded`: `{name, scheduled_event_id}`;
   - `concurrent index failed`: `{name, scheduled_event_id, message}`.
2. **Projections.**
   - "scheduled" checks the definition and schedules a pg_cron job, in the append's
     transaction. A rollback removes the job.
   - "succeeded" removes the job. For `create`, it then runs the definition without
     `CONCURRENTLY` and with `IF NOT EXISTS`. Live, the index exists, so this does nothing.
     In a replay, this builds the index.
   - "failed" removes the job, and changes nothing else.
3. **Result.** A trigger on `cron.job_run_details` reacts to the end of a run of such a job.
   It appends "succeeded" or "failed", unless the stream already has a result for that
   "scheduled" event. Each error in the trigger is caught and logged as a warning, with a
   short `lock_timeout`. Then the job stays, runs again (it is idempotent), and the trigger
   tries again.
4. **Replay.** A replay runs in one transaction and does not wait. "scheduled" schedules a
   job, and the stored result removes it in the same transaction. "succeeded" builds the
   index without `CONCURRENTLY`, which is safe because no other writer uses the new
   database. A replay never appends a second result.
5. **One pending change per index.** "scheduled" is rejected while the same index name has
   a job without a result. Thus the changes of one index run in event order.

| #   | Finding                                                                | Decision                                                                                                                                                                                                                                                            |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI1 | The structure trigger runs and checks each "derived behavior" event    | The structure trigger runs only for the structure kinds. The three new events have their own projections.                                                                                                                                                           |
| CI2 | A replay in one transaction cannot wait for a build                    | The stored result builds the index without `CONCURRENTLY` (point 4)                                                                                                                                                                                                 |
| CI3 | A replay copies the result events, and its job appends a second result | The trigger appends no result when one exists for that "scheduled" event. In a replay, the stored result removes the job before it runs.                                                                                                                            |
| CI4 | Two jobs on one index can run out of event order                       | One pending change per index (point 5)                                                                                                                                                                                                                              |
| CI5 | A job runs any statement as the owner                                  | Only the owner can append to "derived behavior" (system subject). "scheduled" accepts one statement only: `CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS <name> ON …` or `DROP INDEX CONCURRENTLY IF EXISTS <name>`, with the name of the body and no other `;`. |
| CI6 | The result trigger runs in the pg_cron launcher                        | Background workers (CI9), so the trigger runs in the job's worker. The trigger catches each error and does not wait long (point 3). Probe 4 checks which process runs it.                                                                                           |
| CI7 | A long build can run twice and report twice                            | A second run does nothing (`IF NOT EXISTS`, `IF EXISTS`), and the trigger reports only once (point 3)                                                                                                                                                               |
| CI8 | No contracts or guards for the new kinds                               | Contracts for the three events in `sql/9-init.sql`. The system subject guard keeps them from writers and publishers.                                                                                                                                                |
| CI9 | Job connections, background workers and the package pin                | `cron.use_background_workers = on`, so jobs need no login or password. Jobs run as the owner. pg_cron is pinned to the RDS version (SOP 0008).                                                                                                                      |

Two probes are added to "To verify": 6. With background workers, the worker, not the
launcher, writes the end of a run to `cron.job_run_details`. 7. A pg_cron job cannot run
two statements, so a definition with a second statement fails.

## Design review (2026-11-25, fable, high effort)

Checked against the pg_cron source (`main`), PostgreSQL 18 and the AWS RDS docs.

| #   | Severity | Finding                                                                                                                                                                                                                                                                         |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | High     | The launcher writes each `cron.job_run_details` row, also with background workers, as the bootstrap superuser (`rdsadmin` on RDS). So the result trigger runs in the launcher: a wait stops every job, and an error restarts the launcher. CI6 and CI9 rest on a false premise. |
| F2  | High     | `CREATE INDEX IF NOT EXISTS` takes a `ShareLock` before it checks, so the "succeeded" projection blocks writers live. It must check `pg_index` first.                                                                                                                           |
| F3  | High     | pg_cron writes the end of a run before the worker commits. The trigger can see an index that is not valid yet, and record a false failure.                                                                                                                                      |
| F4  | Medium   | A launcher restart marks running builds "failed", but they continue.                                                                                                                                                                                                            |
| F5  | High     | A deriver can append a false result, because only writers and publishers are guarded.                                                                                                                                                                                           |
| F6  | Medium   | `cron.schedule` with a job name replaces an existing job, so a name does not enforce one pending change.                                                                                                                                                                        |
| F7  | Medium   | `cron.unschedule` fails if the job is gone, so a removed job blocks the index forever.                                                                                                                                                                                          |
| F8  | Medium   | The job repeats on its schedule until the result is recorded. This is a retry loop.                                                                                                                                                                                             |
| F9  | Medium   | Unverified: whether RDS fires a user trigger in its launcher, and as which user. Only a probe on RDS shows it.                                                                                                                                                                  |
| F10 | Low      | The result events carry the launcher's session user and add a connection event.                                                                                                                                                                                                 |
| F11 | Medium   | A replay needs pg_cron in the kernel and the same database name in all environments.                                                                                                                                                                                            |
| F12 | Low      | A failed build leaves an invalid index, which a replay does not create.                                                                                                                                                                                                         |
| F13 | Low      | A deadlock between the launcher and an appender of the same job name, unless the F6 check comes first.                                                                                                                                                                          |
| F14 | Low      | The trigger fires several times for each run.                                                                                                                                                                                                                                   |
| F15 | Low      | A `statement_timeout` on the owner cancels the build.                                                                                                                                                                                                                           |
| F16 | Low      | With `cron.log_run = off`, no results are written, and jobs run forever.                                                                                                                                                                                                        |

RDS for PostgreSQL 18 ships pg_cron 1.6.7, and `cron.use_background_workers` cannot be
changed there.

## Consumer design (2026-11-25, developer)

The design review (F1–F16) showed that a trigger on `cron.job_run_details` runs in the
pg_cron launcher. PostgreSQL has no hook after a commit or a rollback, and a synchronous
build deadlocks on the append's snapshot. This design replaces "Revised design" and the
result trigger. The index builder is a consumer, and pg_cron starts it.

1. **Events.** `concurrent index scheduled` `{name, action, definition}`, where `action` is
   `create` or `drop`. Then `concurrent index succeeded` `{name, scheduled_event_id}` or
   `concurrent index failed` `{name, scheduled_event_id, message}`. Only the system appends
   them: the append entry point rejects all three.
2. **Queue.** The entry point `concurrent_indexes_schedule` appends "scheduled" and queues
   it for the group `index builder`, with "event queued", as a publication does. The
   projection only checks the definition (G1). The structure trigger ignores the three
   events (CI1).
3. **One run is one consumer.** A pg_cron job runs `CALL concurrent_indexes_build ()`. The
   run's connection is the consumer, for the whole cycle:
   1. It returns at once when the group has no row that is not finalized and not a dead
      letter (G2), and no build job is left from a dead letter. Thus an idle run appends
      no connection or consumer events (developer).
   2. It registers in the group, and gets the oldest waiting event.
   3. It confirms the event, schedules a one-time pg_cron job with the statement, and
      commits. pg_cron runs the statement as the owner, so no extra login is needed (G3,
      developer: option B).
   4. It commits before each check, and sleeps between checks, so its own snapshot never
      blocks the build (Q1). It never waits for the build inside a statement.
   5. When the build job's run has ended, it reads the result from `pg_index` and
      `cron.job_run_details`, appends the result, finalizes the event, removes the build
      job and its run rows, and unregisters.
4. **Polling.** The run checks the build every few seconds, and the builder job runs every
   10 seconds. The developer accepts polling for this case.
5. **Order.** pg_cron never runs two runs of one job at once, so builds run one at a time,
   in queue order (CI4).
6. **Crash.** If the run's connection closes during a build, its confirmed work is a dead
   letter (RFC 0029). The next run removes the build job of a dead letter when its run has
   ended, and appends nothing. A person decides. To record an index that the build made,
   schedule the same statement again: it does nothing, and "succeeded" follows. To remove
   an invalid index, schedule a drop. Never change an index by hand (F12, G6). A build job runs its
   statement again until it is removed. That is safe: `IF NOT EXISTS` and `IF EXISTS` make it
   do nothing, and the result is read from `pg_index`, not from the job status.
7. **Replay.** "succeeded" builds the index without `CONCURRENTLY` when `pg_index` lacks
   it, and does nothing live (F2). The replay does not wait.
8. **The builder job** is a structure event: `job scheduled` runs `cron.schedule`, and
   `job unscheduled` runs `cron.unschedule`. Thus a replay schedules it too (ADR B04).
9. **One event database per cluster** (ADR A12). pg_cron works in one database of a
   cluster, so each event database gets its own container. `cron.database_name` names it.
   The capacity benchmark builds its template with pg_cron in it, then restarts with
   pg_cron in the admin database, so its runs do not include the builder. The
   microbenchmark keeps the idle builder in its database.
10. **Settings.** pg_cron 1.6.7, built from source (the RDS version; PGDG has only 1.6.8),
    background workers, and `cron.log_run = on`, because the builder reads the run status.
    The builder removes the run rows of its build jobs, and its own run rows after one
    minute (G8). The owner and the database
    have no `statement_timeout` (F15, G5).

## Review of the consumer design (2026-11-25, fable, high effort)

| #   | Severity | Finding                                                               | Handling                                                                    |
| --- | -------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| G1  | High     | A projection that queues makes a replay queue again, and fail         | The entry point queues (point 2)                                            |
| G2  | High     | "Nothing waits" misses work of a run that crashed before it confirmed | The check counts each unfinished row (point 3.1)                            |
| G3  | Medium   | A dblink build needs a login with owner rights, uncertain on RDS      | pg_cron runs the build as the owner (point 3.3)                             |
| G4  | Medium   | A build continues after the run dies                                  | No dblink. The build job runs on, and its result stays in pg_cron (point 6) |
| G5  | Medium   | `statement_timeout` covers the whole run                              | No timeout on the owner or the database (point 10)                          |
| G6  | Medium   | A failed build leaves the catalog and the stream apart                | Drop by event (point 6)                                                     |
| G7  | Low      | A cron schedule queues one run for each minute of a build             | An interval schedule queues at most one (point 4)                           |
| G8  | Low      | `cron.log_run` rows are never removed                                 | The builder removes the rows of its build jobs                              |
| G9  | Low      | Lock order in the result transaction                                  | Subject lock, then group lock, as in the entry point                        |
| G10 | Low      | Build details                                                         | The structure trigger, three-word names, the guards, private routines       |

## Who schedules a build (2026-11-25, developer)

Review finding H7: only the owner could schedule a build. Scheduling is a capability of its
own, so it has its own role, `indexer_event_stream`, which can be granted to any login (ADR
C04). The role runs `concurrent_indexes_schedule_with_failure_logging`, an owner-rights entry
point that records failures, as the other entry points do. The definition check limits it to
one index statement for the named index. The build runs as the owner, so the role can index
each table that the owner has, and use each immutable function in an index expression.

## Benchmark (2026-11-25)

A-B-A, capacity profile, check variant, 3 repetitions. A is main (d4b6c41), B is this build.
Host load was 1.4 to 3.5. Reports: `.agents/benchmarks/capacity/rfc0031-*.json`. The runs
do not include the builder: pg_cron is in the admin database during the runs.

| Workload             | Writers   | A3 ev/s            | B3 ev/s            | A4 ev/s            |
| -------------------- | --------- | ------------------ | ------------------ | ------------------ |
| append-distinct      | 1 / 2 / 4 | 3400 / 3526 / 2413 | 3258 / 3280 / 2192 | 3245 / 3518 / 2423 |
| publish-single-group | 1 / 2 / 4 | 422 / 305 / 354    | 419 / 319 / 373    | 424 / 320 / 364    |
| publish-fanout       | 1 / 2 / 4 | 95 / 80 / 90       | 93 / 77 / 85       | 91 / 79 / 82       |

Publication is within the spread of A. Plain appends are 7 to 9 % slower with 2 and 4
writers, in each of three B runs. The pg_cron preload alone, the new trigger and the append
check are not the cause (runs C, D, E). The cause was not searched further: the feature has
a cost, and no other design to compare (developer).

## Open questions

None. "Consumer design" replaces the result trigger.

## Review

RFC 0036 found nine design issues (CI1–CI9). "Revised design" decides each one. Probes 4,
6 and 7 must pass before the build depends on them.

## Security fix (2026-12-08, RFC 0057 review R2)

The builder took any work of its group and gave `definition` of the body to pg_cron, which
ran it as `owner_log`. A client could subscribe the group `index builder` to its own event,
so a login with `publisher_log` could run any SQL as `owner_log`, around `indexer_log`
(ADR C04). A client consumer of the group could also take its work. The fix:

- The group `index builder` is reserved for the system. A subscription registration and
  `consumers_register_with_retry` refuse its normalized name with SQLSTATE 42501.
- The builder takes only "concurrent index scheduled" of `system derived behavior`. Other
  work becomes a dead letter at once, unconfirmed and not run, so the dead-letter list shows
  it.

Tests: `tests/pgtap/index-builder-group.sql`, `tests/access-control.feature`.

### The client use of the group (2026-12-16)

The backlog item `index-builder-group` asked if a client can use the group. The rule above
is the decision: RFC 0057, "Design", has it as review R2, and the developer accepted that
design on 2026-12-09. Chapter 5 of the handbook states it ("Index builder"). No RFC records
an open question about the queue order. Thus the `Done when` of the item is true, and SOP
0020 removed the item.

### An index definition can show a stored value (2026-12-25)

Decided by Claude Code. The developer did not review it.

- **Finding (RFC 0056, "Result of question 7"):** an index expression that fails gives the value
  of a row in its error, for example `((channel::INTEGER))` on `connections`. The builder stores
  the error in `concurrent index failed`. A login with `indexer_log` and with `reader_log` or
  `reader_aggregate` can thus read a value that its roles do not give: a notification channel, or
  an event body. The statement gave the channel when the log owner ran it. The full path through
  pg_cron was not tested.
- **Decision:** accept it, and document it. `indexer_log` is a role for an operator that has the
  trust of the log owner. Do not give it to an application.
- **Not selected:** permit only columns in a definition, and do not store the text of the error.
  This stops each expression index and each partial index, and an operator then cannot see why a
  build failed.
