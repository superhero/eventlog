# Prerequisites

This chapter tells you what must exist before the setup runs: the instance, its server
parameters, its extensions and the setup administrator.

## The instance

- **Engine:** PostgreSQL 18.
  - The system is tested on PostgreSQL 18.6.
- **Platform:** a PostgreSQL instance with the version, server parameters and extensions
  of this chapter.
  - The system is built to be compatible with Amazon RDS for PostgreSQL.
  - RDS is not a dependency. The system does not use a feature that only RDS has.
  - Because of this intent, the system does not support a custom engine build, a patch or
    a changed compile-time parameter. The correction of plv8 is the one exception (see
    "Extensions").
- **Databases with the system:** one for each instance.
  - pg_cron runs its jobs in only one database of an instance. The system needs two pg_cron
    jobs: the index builder and the pacer.
  - Thus a second database with the system on the same instance does not get these pg_cron
    jobs.
  - For two systems, use two instances.
- **`statement_timeout` on the database:** not set.
  - A timeout cancels a concurrent index build.

Create one empty event database for the log of all events, for example `events`.

## Server parameters

Set these parameters before the setup runs. On RDS, set them in the parameter group of the
instance. The container image of the system sets the same values in `postgresql.conf`.

- **`shared_preload_libraries`:** includes `pg_stat_statements` and `pg_cron`.
  - The two extensions work only when the server preloads them.
  - A change needs a restart of the server. On RDS, change the parameter group, then
    reboot the instance.
- **`pg_stat_statements.track`:** `all`.
  - The statistics must include the statements in procedures and triggers. The default
    is `top`.
- **`cron.database_name`:** the name of the event database.
  - pg_cron runs its jobs only in this database.
- **`cron.use_background_workers`:** `on`.
  - A pg_cron job then runs in a background worker, without a client connection.
  - The pg_cron jobs run as the log owner, the role that owns the objects of the system.
    No client can log in as the log owner. Thus a pg_cron job cannot run without a
    background worker.
- **`cron.max_running_jobs`:** `5`.
  - The index builder and the pacer run for a long time. A concurrent index build adds a
    third pg_cron job.
  - If the index builder fails during a build, the build continues. The next build adds a
    fourth pg_cron job.
  - The connection watcher runs all the time: the job starts a run each minute, and the
    run loops until the end of the minute. It adds a fifth pg_cron job.

These parameters keep their default values:

- **`max_worker_processes`:** `8`.
  - This value is the maximum number of background workers that the server runs at the
    same time.
  - pg_cron uses one background worker for its scheduler. Each pg_cron job that runs uses
    one more background worker.
  - Thus pg_cron uses up to 6 background workers: the scheduler and 5 pg_cron jobs.
  - Other functions of the server, for example parallel queries, use the remaining
    background workers.
  - If you decrease the value, keep at least 6 background workers for pg_cron.
- **`max_locks_per_transaction`:** `64`.
  - The number of aggregates does not change the number of locks of an append or a read.
  - The registration of a new aggregate takes about 12 locks until its transaction ends. With the
    default values, one transaction can register 450 new aggregates. With 500, it fails with
    "out of shared memory". Use smaller batches.
- **`cron.log_run`:** `on`.
  - The index builder reads the status of each pg_cron job run.
- **`log_min_messages` and `log_min_error_statement`:** the PostgreSQL defaults.
  - The server log is the record of each failed write.

The setup does not need these parameters:

- **`jit`:** the system sets `jit = off` on the routines that run with the rights of the
  log owner.
  - The routines run short queries. For a short query, JIT compilation (compilation to
    machine code at run time) takes more time than it saves.
- **TCP keepalives and `tcp_user_timeout`:** the setup sets them on the database
  (see chapter 2, "Setup").

To check the parameters, connect to the event database and run each statement:

- `SHOW shared_preload_libraries;`
  - The result includes `pg_stat_statements` and `pg_cron`.
- `SHOW pg_stat_statements.track;`
  - The result is `all`.
- `SHOW cron.database_name;`
  - The result is the name of the event database.
- `SHOW cron.use_background_workers;`
  - The result is `on`.
- `SHOW cron.max_running_jobs;`
  - The result is `5`.

## Threads and memory of a connection

Use these values to size the instance and `max_connections`. V8, the JavaScript engine of
plv8, starts threads in each server process that runs plv8 code.

- **Threads:** a server process that ran plv8 code has 1 + min(max(CPUs - 1, 1), 16) threads.
  - This is 4 threads on 4 CPUs, 16 threads on 16 CPUs, and 17 threads at most.
  - A server process that ran no plv8 code has 1 thread.
  - The CPUs are the online CPUs of the host, on RDS the vCPUs of the instance class. A CPU
    quota or a CPU list of a container does not change the count.
  - plv8 3.2.4 has no parameter that changes the count. The parameter `plv8.v8_flags` with
    `--single-threaded` does not change it.
  - The threads stay until the connection ends.
  - The count is not measured on RDS.

> [!WARNING]
> If a thread cannot start, the server process stops (abort) with `Check failed: Start()`
> and signal 6. Then PostgreSQL ends all connections and restarts the server processes.

- **Limit of threads and processes:** a platform can limit the threads and processes of the
  server, for example the PID limit of a container. Permit at least (`max_connections` +
  `max_worker_processes`) times that count, and the other server processes.
- **Memory:** a connection that wrote one event of one contract uses at least about 5 MiB more
  than a new connection. This value includes the kernel memory of the threads.
  - The private memory of the server process grows by about 4.1 MiB on 4 CPUs and 4.2 MiB on
    16 CPUs. plv8 alone adds about 1.9 MiB and 2.0 MiB.
  - The memory grows with each contract that the connection validates, and with use. A
    connection in long use is not measured.
  - The JavaScript memory of a connection stops at `plv8.memory_limit` (256 MB by default).
  - These values are from 2026-12-22, with PostgreSQL 18.6 and plv8 3.2.4. They are not
    measured on RDS.

## Extensions

The packages of these four extensions must be installed on the instance. On RDS, they are
already installed. The setup then enables each extension in the event database, with
`CREATE EXTENSION`.

> [!WARNING]
> If an extension is already enabled in the database, the setup fails.

- **`plv8`:** functions and triggers in JavaScript, for example the validation of event
  contracts.
  - Version: 3.2.4, with a correction. The container image has it.
  - Preload: no.
- **`pg_stat_statements`:** statistics for each statement, to find slow queries.
  - Version: the version of the engine.
  - Preload: yes.
- **`ltree`:** used to route each event to the consumer groups that subscribe to it.
  - Version: 1.3.
  - Preload: no.
- **`pg_cron`:** used to run jobs on a job schedule.
  - Version: 1.6.7.
  - Preload: yes.

Rules for the versions:

- The versions are the versions that RDS for PostgreSQL 18 supplies.
- The plv8 of RDS does not have the correction. Without it, a connection keeps memory for each
  event, until it closes. Support for RDS waits for a plv8 with the correction.
- The system is tested only with these versions.
- The system needs only these four extensions.

To check that the four extensions are installed, connect to the event database:

```sql
SELECT name
FROM pg_available_extensions
WHERE name IN ('plv8', 'pg_stat_statements', 'ltree', 'pg_cron');
```

The result has four rows.

## The setup administrator

The setup administrator is the role that runs the setup. Only the first part of the
kernel runs with its rights. This part creates the log owner, the role `owner_log`. Then
the setup switches to the log owner for the rest of the setup.

The log owner owns all objects of the system. The entry points and the pg_cron jobs run
with the rights of the log owner. The log owner cannot change anything outside the event
database. Chapter 2, "Setup", tells more about the log owner.

The first part of the kernel needs more privilege than a usual database owner has. The
setup administrator must be able to do these operations:

- **Enable the four extensions.**
  - Privilege: superuser, or `rds_superuser` on RDS. A usual database owner cannot enable
    `pg_cron` and `pg_stat_statements`.
- **Create the schema of the validators and the schema of the partitions of the
  aggregates, each owned by the log owner.**
  - Privilege: `CREATE` on the database.
- **Give the log owner access to the schema `public`.**
  - Privilege: ownership of the database. The owner of the database owns the schema
    `public`.
- **Create the permission roles and the log owner.**
  - Privilege: `CREATEROLE`.
- **Revoke the access of `PUBLIC` (all roles) to the schema `cron`, and give the log owner
  access to it.**
  - Privilege: the rights of the owner of the schema `cron`.
- **Give the log owner the right to delete rows of the table `cron.job_run_details`.**
  - Privilege: the rights of the owner of the table `cron.job_run_details`.
- **Give the log owner the right to run the function `cron.alter_job`.**
  - Privilege: the rights of the owner of the function.
  - A setting of the kind `SCHEDULE` changes the interval of a system job with it (RFC 0058,
    ADR A12). pg_cron lets the log owner change only its own jobs.
- **Revoke the right of `PUBLIC` to run the functions of the extensions in the schema
  `public`.**
  - Privilege: the rights of the owner of these functions.
- **Give the log owner the right to run the functions of `ltree`.**
  - Privilege: the rights of the owner of these functions.
- **Create the schema `log_administrator`, with a function that returns the start time of
  each connection to the event database.**
  - Privilege: `CREATE` on the database, and the privileges of `pg_read_all_stats`, through
    a membership with `INHERIT`.
  - The system uses the function to identify each connection, and to find the closed
    connections. The log owner can only call the function.
  - Without the privileges of `pg_read_all_stats`, the setup stops.
- **Set parameters on the database.**
  - Privilege: ownership of the database.

> [!WARNING]
> If the setup administrator does not have one of these privileges, the setup stops. A
> grant or a revoke without its privilege gives only a warning, but a later check or step
> stops the setup.

Which role to use:

- **On RDS:** use the main user of the instance, which is a member of `rds_superuser`.
  - The server parameter `createrole_self_grant` must not include `inherit`. Otherwise the
    main user gets the rights of the log owner, and the setup stops.
- **When not on RDS:** use a superuser.

To check the setup administrator, connect to the event database as the setup
administrator:

```sql
SELECT
  r.rolcreaterole AS creates_roles,
  has_database_privilege(current_database(), 'CREATE') AS creates_schemas,
  pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS reads_connections,
  pg_has_role(current_user, d.datdba, 'USAGE') AS owns_database
FROM pg_roles AS r, pg_database AS d
WHERE r.rolname = current_user
  AND d.datname = current_database();
```

Each column must be true.
