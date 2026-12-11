# RFC 0049: An owner without cluster rights

2026-12-02 · Developer and Claude Code · Outcome: accepted, built

## Problem

- A structure event runs its definition in the trigger `on_derived_behavior`
  (`sql/4-triggers.sql`), with the rights of the owner of the entry points.
- The setup created each object as the role that ran it. On RDS that is the main user, a
  member of `rds_superuser`.
- So a login with `deriver_log` could append a structure event whose definition runs with
  the rights of `rds_superuser`: create a role, grant `rds_superuser`, or reach other
  databases. A deriver must have the rights of the owner in this database only (ADR B04,
  ADR C04).

## Review (Claude Code, fable, 2026-12-02)

- The owner of the objects is the only boundary that holds:
  - A `SET ROLE` in the trigger does not hold, because the definition can start with
    `RESET ROLE`.
  - A trigger function of a weak role is not enough, because the entry points stay with the
    strong role.
- The owner must be a LOGIN role. pg_cron runs each job as the role that scheduled it, and
  a role without LOGIN cannot start a session.
- The owner has no CREATE on the database, because that right creates schemas and trusted
  extensions. So the administrator creates the validator schema, for the log owner (second
  round).
- The kernel revokes the routines of the extensions from PUBLIC. The subscriptions use
  ltree, so the owner gets EXECUTE on the routines of ltree.
- The owner needs USAGE on schema `cron` and DELETE on `cron.job_run_details`. The row
  security of pg_cron limits both to the jobs of the owner.
- The owner needs `pg_read_all_stats`, because the online check and the closed-connection
  check run as the owner.

## Decisions (developer, 2026-12-02)

- The log owner is `owner_log`.
- The setup tries `GRANT pg_read_all_stats`, then `GRANT pg_monitor`, and stops when neither
  is possible. The reason given was that the RDS main user has no ADMIN option on
  `pg_read_all_stats`. The AWS documents do not say this. The connection function replaced
  this decision (see below).
- The setup administrator is a member of `owner_log`, with SET and without INHERIT. A
  deriver can create a trigger that runs as each role that writes to a table. So after the
  setup, the setup administrator never writes to the tables. Only QA does.
- QA runs the setup as a stand-in for the RDS main user in this change.

## Built (2026-12-02)

- **Setup administrator** (`sql/0-roles.sql`, `sql/1-*.sql`): the roles and `owner_log`, the
  extensions and their grants, the validator schema, the grant of the statistics role, and
  the keepalive defaults.
- **Log owner:** each other kernel file starts with `SET ROLE owner_log`. `build.js` puts
  the same statement in the bundles of the validators, and `SET LOCAL ROLE owner_log` in the
  lineage.
  `sql/7` revokes the routines that the log owner owns.
- **Replay:** `qa/replay-structure.js` replays as the log owner, so the objects and the jobs
  of both databases belong to the log owner.
- **QA stand-in:** `make check-integration` runs the setup as `qa_main`: not a superuser, with
  CREATEROLE, CREATEDB, `pg_monitor` with the ADMIN option, and the owner of the database.
  Only `sql/1-extensions.sql` runs as the superuser, because the extensions need
  `rds_superuser` on RDS. The stand-in gets `pg_monitor`, because it cannot grant
  `pg_read_all_stats`.
- **Test:** `tests/pgtap/owner.sql`, as it is after the second round:
  - The log owner owns each validator, the schema of the validators, each job, and each
    table, index, sequence, view and routine of the system that is not part of an extension.
  - It is not a superuser, has no CREATEROLE, CREATEDB, BYPASSRLS, REPLICATION or CREATE on
    the database, no client can log in as it, and it is in no permission role.
  - A structure event fails with SQLSTATE 42501 if it creates a role, gives the log owner
    CREATEROLE, gives a table to a permission role
    (`ALTER TABLE schedules OWNER TO writer_log`),
    grants a permission role to the log owner or the log owner to a permission role,
    grants a built-in role, creates a schema or an extension, or changes a setting of the
    database (`tests/access-control.feature`).
  - After `SET ROLE owner_log`, `RESET ROLE` and `SET ROLE NONE` in a definition fail with
    the message `cannot set parameter "role" within security-definer function`, and
    `concurrent_indexes_build` fails.

## Review of the build (Claude Code, fable, 2026-12-02)

- Each role can change its own password, also without CREATEROLE. So a structure event could
  give the log owner a password, and a client could then log in as the log owner. The log
  owner now has `CONNECTION LIMIT 0` and `VALID UNTIL '1970-01-01'`. Only a role with
  CREATEROLE can change them. The connection limit does not apply to the background
  workers of pg_cron, which `cron.use_background_workers = on` uses. `qa/write-api.js`
  sets a password and checks that the login fails.
- `concurrent_indexes_build` schedules the definition of a deriver as a job of the role that
  calls it. It now runs only as the log owner, so a setup administrator who calls it by hand
  cannot run that definition with more rights.
- `tests/pgtap/owner.sql` also checks the membership of the setup administrator (SET, no
  INHERIT), that the log owner cannot grant itself, and that it cannot schedule a job in
  another database.
- The setup and a replay insert as the setup administrator, after `SET ROLE owner_log`. So a
  definition could run `RESET ROLE` and get the rights of the setup administrator.
  `on_derived_behavior` is now SECURITY DEFINER, and PostgreSQL refuses `SET ROLE` and
  `RESET ROLE` in it. `tests/pgtap/owner.sql` checks both statements (commit `0869f26`).

## Review of the build, second round (Claude Code, 2026-12-02)

- **Replay (B1):** `qa/replay-structure.js` replays in a session of `owner_log` itself. For
  this, QA gives the log owner a password, no connection limit and no expiry, in its
  container only. So the session user is the log owner, and `RESET ROLE` has no other role
  to return to. A deployment has no replay path.
- **Connect rule:** after the setup, the setup administrator does not connect to the event
  database. A structure event can create a trigger, a row security policy or a function in
  `public` that runs with the rights of the role that connects. The setup administrator
  still creates logins and grants roles, from another database, because roles belong to
  the cluster. This replaces the rule that it never writes to the tables.
- **Index builder:** `concurrent_indexes_build` checks `SESSION_USER`, not `CURRENT_USER`. So
  it runs only in a session of the log owner, which is the pg_cron job of the index
  builder. A setup administrator after `SET ROLE owner_log` cannot run it.
- **Membership:** `sql/0-roles.sql` stops the setup if a setup administrator that is not a
  superuser inherits `owner_log`, for example through `createrole_self_grant`. With that
  inheritance, it has the rights of the log owner without `SET ROLE`.
- **Extension grants:** a GRANT or a REVOKE without its privilege gives only a warning. So
  `sql/1-extensions.sql` ends with a check that stops the setup if PUBLIC can use the schema
  `cron` or call a routine in `public`, or if the log owner cannot call the routines of
  ltree, use the schema `cron` or delete from `cron.job_run_details`.
- **Schema owner:** `sql/1-schemas.sql` creates the validator schema with
  `AUTHORIZATION owner_log`. The log owner owns each object of the system, this schema too.
- **Default privileges:** `sql/2-tables-and-indexes.sql` runs
  `ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC` as the log owner. So
  each routine of the log owner is private from its creation, also a routine of a
  structure event.
- **Tests:** `tests/pgtap/owner.sql` checks the owner of the validator schema, that a
  structure event cannot give a table to a permission role, the exact message of the
  `SET ROLE` and `RESET ROLE` checks, and that the setup administrator cannot run the index
  builder.
- **Lint:** `qa/kernel-owner.js` reads `sql/` only. It fails if a kernel file other than
  `sql/0-*` and `sql/1-*` does not start with `SET ROLE owner_log;`, or switches the role a
  second time. It also fails if a file `sql/0-*` or `sql/1-*` switches the role. `build.js`
  writes the switch into the files that it generates.
- **Owner test:** `ALTER TABLE log OWNER TO writer_log` fails with SQLSTATE 55006, because
  the log is in use. So the test gives the table `schedules` to a permission role.
- **Commit:** `0cb60d0`, with the connection function below.

Not done:

- No `search_path` on the role of the setup administrator. The QA harnesses query with
  unqualified names as the superuser.
- No read entry points for the checks after the setup. That is new scope.
- No test for the branch of the setup that grants `pg_read_all_stats` directly. The
  connection function removed this branch.

## The connection function (developer decision, 2026-12-02)

- **Problem:** with `pg_read_all_stats` or `pg_monitor`, each deriver reads the activity and
  the query text of each session of the instance. With `pg_monitor`, also all settings.
- **Decision:** a function of the setup administrator replaces the grant. The developer
  chose it, because it solves the problem without the grant.
- **Built:**
  - `sql/1-activity.sql` creates the schema `log_administrator` and the function
    `log_administrator.connection_starts (backend_pid INTEGER)`. Both belong to the setup
    administrator. Only the log owner has USAGE on the schema and EXECUTE on the function.
  - The function is SECURITY DEFINER, with `search_path = pg_catalog, pg_temp` and only
    qualified names. It returns only the process ID and the start time of the connections
    to this database, and of the server processes without a database, for example the
    checkpointer. QA uses those processes as stand-in connections. A NULL process ID
    returns each of them.
  - `connections_identify` (0065), `consumers_is_online` (0068), `connections_current`
    (0069) and `consumer_queues_release_closed` (0073) call it. 0065 and 0069 also need it
    for the connection of the caller, because they run as the log owner. Only 0102 reads
    `pg_stat_activity` directly, because it reads only the pg_cron workers of the log owner.
  - The log owner gets no statistics role. `sql/1-settings.sql` holds only the keepalive
    settings.
  - The setup stops if the setup administrator does not have the privileges of
    `pg_read_all_stats`, through a membership with INHERIT. The ADMIN option is not needed.
  - The QA stand-in `qa_main` gets `pg_monitor`, without the ADMIN option.
- **Cost:** the function adds about 3.5 µs (13 to 15 %) to each closed-connection check,
  measured alone. In a whole publication, which takes about 1.8 ms, the difference is not
  measurable (`make bench-micro STEP=closed-check`, commit `711acfa`).
- **Exception:** the schema `log_administrator` and its function are the only objects of the
  system that the log owner does not own. The log owner cannot create objects in the
  schema, so it cannot change what the function finds.
- **Open:** AWS documents that `rds_superuser` sees all connections in `pg_stat_activity`.
  It does not name `pg_read_all_stats`. No live instance confirmed that the RDS main user
  passes the check of the setup.

## What the owner still can do

- In this database: drop or change the log, and grant rights on its objects to any role.
- In the cluster: nothing. It reads the connections of other logins only through the
  connection function.

## Not done

- The other harnesses (`tests/sdk`, capacity, microbench, replay) run the setup as the
  superuser. One stand-in run is enough to prove the grants.
- No live RDS instance confirmed the grants, that the main user passes the check of the
  connection function, or that pg_cron uses background workers there, which the
  connection limit of the owner needs (open task: RDS probes).

## RDS documentation (Claude Code, 2026-12-02)

- **pg_cron background workers:** the RDS pg_cron page lists
  `cron.use_background_workers` as "Use background workers instead of client sessions.
  You can't modify this value." It also says that background workers run the maintenance
  jobs. The Aurora parameter reference gives the default `on`. So the connection limit of
  the log owner does not stop the jobs. A live `SHOW cron.use_background_workers` still
  confirms it.
  - <https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL_pg_cron.html>
  - <https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/AuroraPostgreSQL.Reference.ParameterGroups.html>
- **`createrole_self_grant`:** the PostgreSQL 18 default is an empty string, which disables
  the feature. AWS documents no RDS value. If an instance includes `inherit`, the check in
  `sql/0-roles.sql` stops the setup.
  - <https://www.postgresql.org/docs/18/runtime-config-client.html>
- **Still open for a live instance:** that the main user passes the check in
  `sql/1-activity.sql`.
