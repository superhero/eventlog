# RFC 0058: Central configuration

2026-12-09 to 2026-12-25 · Developer and Claude Code · Outcome: first version built
(2026-12-09); benchmarks measured (2026-12-11); the local database reset (2026-12-16); build
settings and runtime settings decided (2026-12-21, issue #22), the design decided by Claude Code
(2026-12-24); the hot-path build settings, the other values and the upgrade step built
(2026-12-25), three values of the pacer wait

## Proposal

The developer proposes one configuration file for the values of system behavior. A make
target reads the file and applies it to the database ("configuration file digestion").
Now these values are constants in the routines, the jobs, the table defaults and the image.

## Inventory (at `45c8ffe` plus the working tree of 2026-12-09)

### Candidates for layer (a), database settings

| Value                           | Now                                                                                                                        | Where                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Connection watcher interval     | `every => '1 second'` in the job command (RFC 0057, run e); at least 100 ms, or the watcher refuses it with SQLSTATE 22023 | `lineage/0181`, minimum in `lineage/0180`                                    |
| Connection watcher run length   | to second 59 of the minute (must end before the next minute)                                                               | `lineage/0180`                                                               |
| Watcher run-log retention       | `10 minutes`                                                                                                               | `lineage/0180`                                                               |
| Index builder interval          | `10 seconds`                                                                                                               | `lineage/0103:7`                                                             |
| Index build job interval        | `10 seconds`                                                                                                               | `lineage/0102:160`                                                           |
| Index builder wait poll         | `pg_sleep(2)`                                                                                                              | `lineage/0102:168`, `lineage/0102:242`                                       |
| Index builder run-log retention | `1 minute`                                                                                                                 | `lineage/0102:80`                                                            |
| Pacer job schedule              | `* * * * *` (each minute)                                                                                                  | `lineage/0143:6`                                                             |
| Pacer run length                | `55 seconds` (must be shorter than the schedule)                                                                           | `lineage/0142:19`                                                            |
| Pacer round sleep               | `pg_sleep(0.1)`                                                                                                            | `lineage/0142:110`                                                           |
| Pacer schedules in each round   | `LIMIT 100`                                                                                                                | `lineage/0142:62`                                                            |
| Pacer backoff of failures       | `LEAST (10, 0.1 * 2 ^ failures)` s                                                                                         | `lineage/0190` (since 2026-12-17)                                            |
| Pacer run-log retention         | `1 hour`                                                                                                                   | `lineage/0142:48`                                                            |
| Default recovery mode           | `ACK_RECOVERY`                                                                                                             | `lineage/0009:18`, `lineage/0013:12`, `lineage/0177:28`                      |
| Default recovery limit          | `3`                                                                                                                        | `lineage/0009:19`, `lineage/0013:12`, `lineage/0177:32`                      |
| Event body limit                | `1048576` bytes                                                                                                            | `lineage/0003:12`                                                            |
| Batch size limit                | `1000` items                                                                                                               | `lineage/0154:29`, `lineage/0155:34`, `lineage/0156:33`                      |
| Write retry: attempts and pause | `3`, `0.01 * attempt` s                                                                                                    | 13 `_with_retry` files, for example `lineage/0008:148`, `lineage/0008:154`   |
| TCP keepalives and user timeout | `30`, `10`, `3`, `60000`                                                                                                   | `sql/1-settings.sql:8-11` (`ALTER DATABASE SET`, by the setup administrator) |

### Not settings (fixed by PostgreSQL, a contract or the caller)

| Value                                                                          | Where                                                     | Why not a setting                                |
| ------------------------------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------ |
| Notification payload below `8000` bytes                                        | `lineage/0044:17`, `lineage/0075:46`, `lineage/0176:18`   | A limit of PostgreSQL `NOTIFY`.                  |
| Recovery limit range `1` to `1000`                                             | `sql/9-init.sql:62`, `lineage/0009:30`                    | Part of an immutable contract (ADR D02).         |
| Pace range: `1000` events, `86400` s                                           | `sql/9-init.sql:269-270`                                  | Part of a contract.                              |
| Login profile lengths                                                          | `sql/9-init.sql:625-628`                                  | Part of a contract.                              |
| Row limit `1` to `10000`, default `100` (`25`, `1000` for the aggregate reads) | `lineage/0043:33` and 7 other read routines               | A parameter of the caller.                       |
| Statistics windows (`7`, `14` days, `8` weeks)                                 | `lineage/0164:9`, `0165:8`, `0166:11`, `0167:9`, `0168:8` | A parameter of the caller.                       |
| JIT off, sort off in reads                                                     | `sql/4-triggers.sql:518`, `lineage/0043:24` and others    | Plan choices (RFC 0040, RFC 0042), not behavior. |
| Pace tolerance `1 millisecond`                                                 | `lineage/0057:131`, `lineage/0141:42`                     | A rounding guard.                                |

No routine in `sql/` or `lineage/` sets `statement_timeout`, `lock_timeout` or
`idle_in_transaction_session_timeout`. The portal has its own constants, for example the
pool idle time (`src/portal/server/sessions.ts:35`). They are out of scope.

### Layer (b), server parameters

| Parameter                     | Value                               | Where                             |
| ----------------------------- | ----------------------------------- | --------------------------------- |
| `shared_preload_libraries`    | `pg_stat_statements,pg_cron`        | `Dockerfile:56`                   |
| `pg_stat_statements.track`    | `all`                               | `Dockerfile:56`                   |
| `cron.database_name`          | `events` (must match `POSTGRES_DB`) | `Dockerfile:57`, `compose.yaml:8` |
| `cron.use_background_workers` | `on`                                | `Dockerfile:57`                   |
| `cron.max_running_jobs`       | `5`                                 | `Dockerfile:57`                   |

On RDS, the parameter group sets these, not the database (ADR A02, ADR A12).

## Layers

| Layer                     | What                                                        | Changes                               | Owner                         |
| ------------------------- | ----------------------------------------------------------- | ------------------------------------- | ----------------------------- |
| (a) Database settings     | The candidates above                                        | At run time, with no restart          | `make config` (this RFC)      |
| (b) Server parameters     | `Dockerfile:56-57`                                          | A restart, or the RDS parameter group | Image and infrastructure code |
| (c) Settings of an entity | Recovery mode and limit of a subscription, paces, schedules | Events, as now                        | No change                     |

## Proposed design for layer (a)

1. **The files.** All config files are in the project root (developer, 2026-12-09):
   - `config.default.json` is the only config file in git. It holds the generic values, and
     it is the only source of the defaults. `build.js` writes them into the init SQL.
   - `config.schema.json` gives the type, the range and the description of each key, for
     example `connection_watcher.interval_ms`.
   - Each user makes a `config.{env}.json`, `config.{env}.yaml` or `config.{env}.ini`. Git
     ignores these files. If more than one format exists for one environment, the target
     stops with an error. The name of an environment must match `[a-z0-9-]+`.
   - An INI section is the first part of a key, for example `[connection_watcher]` with
     `interval = 1 second`. The keys have two levels only, so INI holds each of them.
   - INI values and environment variables are text. The schema type converts them, so the
     same rules apply to each source.
2. **The environment variables.** Each key also has an environment variable: the key path in
   upper case, with the prefix `EVENTLOG_` (the product name is `eventlog`, developer
   2026-12-09), for example `EVENTLOG_CONNECTION_WATCHER_INTERVAL_MS`. A value comes from the
   first source that has it (developer, 2026-12-09, option A):
   1. the environment variable;
   2. the file `config.{env}.*`;
   3. `config.default.json`.
3. **The target.** `make config ENV=<env>` (default `local`) gets each value from these
   sources, validates it against the schema, and reads `system_settings`. Then it appends
   one event for each value that differs. One batch, so the change is
   atomic (RFC 0052). The same values give no events. A key that is removed from the file
   gets its default again (question 3).
4. **The script.** `./config` in the root changes its arguments to make variables and runs
   `make config`, for example `./config --env=staging` runs `make config ENV=staging`. It
   has no logic of its own. ADR A04 and SOP 0007 get this exception: a root script is
   permitted if it only runs a make target.
5. **The wizard.** `./config init --env=<env>` (`make config-init ENV=<env>`) asks one
   question on stdio for each key. The question text is the description from the schema.
   An empty input takes the environment variable, or, if it is not set, the default. The
   wizard validates each answer, asks again after an incorrect value, and writes
   `config.{env}.json`.
6. **The event.** Aggregate `system setting`, root the key, and one event for each key, for
   example "connection watcher interval changed", with the body `{setting, value}`, and also
   `job` for a key of the kind `SCHEDULE`. The contract of each event fixes the key and the
   job with `const`, and allows only the type and range of the value, never text that becomes
   SQL (question 4 and question 6). Thus the body of one event cannot change another key or
   another job.
7. **The projection.** A trigger writes the value into `system_settings (setting PRIMARY
   KEY, value JSONB, event_id)`. The setup appends the value of each key, so each key has a
   row. A routine that reads a key without a row gets an error, not a silent default.
8. **The reads.** Each routine reads its value from `system_settings` (or a cache, see the
   benchmark plan) in place of its constant.
9. **The jobs.** A setting that is the interval of a pg_cron job reschedules it in the
   projection, with `cron.alter_job`. A value used inside a run, such as the pacer run
   length, is read by the procedure at the start of the run.

### Why events and not a plain table

- **ADR B01.** All state other than the log comes from events. A plain table is a second
  source of truth.
- **Audit.** The log records who changed a setting, when, and from which connection (ADR
  B05).
- **Replay (ADR B02).** A replay applies each change at its place in the log. A projection
  never reads a setting, because a replay can run after a later change: the append reads the
  setting and stores the value in the event body (review round 6). The cron jobs of a replay
  match the source, as QA checks now (ADR A12).
- **History in the portal.** The timeline of the root shows each change (RFC 0055).

### Role rights (ADR C04)

- A new permission role, `writer_setting`, may append the events of the aggregate `system
  setting`. No other role may append them.
- It is not `deriver_log`. A setting changes a value, not the structure.
- The projection runs as the log owner, because it alters jobs of the log owner. So the
  contract must allow only typed values: a text value that pg_cron runs would repeat the gap
  of RFC 0057, review R2.
- `make config` connects with a login that has this role. On RDS, the operator runs it
  from a machine that reaches the database.

### Constraints between settings

Some values depend on each other: the run length of the watcher and of the pacer must be
shorter than their schedule. A JSON Schema cannot compare two keys. The target or the
projection must check them.

## Framework for a new setting

The goal is a framework, not a full list (developer, 2026-12-09). The inventory above is the
baseline. A later change adds a setting with the steps below, and with no new design.

### What the schema holds

Each key in `config.schema.json` has:

| Field          | Example                                                      | Use                                                                        |
| -------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Type and range | an integer, from `100` to `59000` milliseconds               | Validation of each source, and of the event                                |
| Description    | "How often the watcher looks for closed connections."        | The wizard question, the editor help and the settings page of the handbook |
| Kind           | `CALL`, `RUN`, `SCHEDULE`, `SERVER`, `DATABASE` or `PROCESS` | How the value applies (table below)                                        |

The default is in `config.default.json`. The environment variable comes from the key, so the
schema does not hold it.

| Kind       | How the value applies                                                                                                                      | Example                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| `CALL`     | A routine reads it in each call.                                                                                                           | Body limit, recovery default       |
| `RUN`      | A procedure reads it at the start of each run.                                                                                             | Pacer run length, watcher interval |
| `SCHEDULE` | The projection changes the pg_cron job with `cron.alter_job`.                                                                              | Index builder interval             |
| `SERVER`   | `make images` writes it at build time. It is not in the database.                                                                          | `cron.max_running_jobs`            |
| `PROCESS`  | A program reads it when it starts. It is never in the database.                                                                            | Database connection, portal port   |
| `DATABASE` | The build writes `ALTER DATABASE SET` into the init SQL, which the setup administrator runs. A change needs the setup administrator again. | TCP keepalives (question 5)        |

### Keys of the kind `PROCESS` (developer, 2026-12-09)

Some keys are not used inside the database, for example the connection to the database.
Proposal:

- **Programs.** `make config`, the portal and the QA tools read these keys with one shared
  loader, with the same order of sources. The SDK reads no config: the application gives
  it a connection.
- **Names (developer, 2026-12-09).** Each variable is `EVENTLOG_` and the key path in upper
  case. No key keeps a name without this prefix. Each PostgreSQL setting is in the section
  `pg`, so its variable starts with `EVENTLOG_PG_`:

  | Key                                                        | Variable                                             | Now                  |
  | ---------------------------------------------------------- | ---------------------------------------------------- | -------------------- |
  | `pg.host`                                                  | `EVENTLOG_PG_HOST`                                   | `PGHOST`             |
  | `pg.port`                                                  | `EVENTLOG_PG_PORT`                                   | `PGPORT`             |
  | `pg.database`                                              | `EVENTLOG_PG_DATABASE` (default `eventlog`)          | `PGDATABASE`         |
  | `pg.login`                                                 | `EVENTLOG_PG_LOGIN`                                  | `PGUSER`             |
  | `pg.password`                                              | `EVENTLOG_PG_PASSWORD`                               | `PGPASSWORD`         |
  | `pg.sslmode`                                               | `EVENTLOG_PG_SSLMODE`                                | `PGSSLMODE`          |
  | `pg.sslrootcert`                                           | `EVENTLOG_PG_SSLROOTCERT`                            | `PGSSLROOTCERT`      |
  | `pg.url`                                                   | `EVENTLOG_PG_URL`                                    | `DATABASE_URL`       |
  | `pg.setup_login`                                           | `EVENTLOG_PG_SETUP_LOGIN` (default `eventlog_admin`) | `POSTGRES_USER`      |
  | `pg.setup_password`                                        | `EVENTLOG_PG_SETUP_PASSWORD`                         | `POSTGRES_PASSWORD`  |
  | `pg.tcp_keepalives_idle` and the other keepalives          | `EVENTLOG_PG_TCP_KEEPALIVES_IDLE`                    | `sql/1-settings.sql` |
  | `pg.cron_max_running_jobs` and the other server parameters | `EVENTLOG_PG_CRON_MAX_RUNNING_JOBS`                  | `Dockerfile:57`      |
  | `portal.port` and the other portal keys                    | `EVENTLOG_PORTAL_PORT`                               | `PORTAL_PORT`        |

  The keys use the term "login" of the ADRs (ADR C04), not "user", so `pg.login` and
  `pg.password` match `pg.setup_login` and `pg.setup_password`. A key has two levels at most
  (section and name), so an INI file holds each key. The loader gives the connection values
  to node-postgres. A make target that runs `psql` sets the `PG*` variables of libpq from the
  `EVENTLOG_PG_*` values, so libpq gets them too.
- **Secrets (developer, 2026-12-09).** The user selects where a secret, such as the
  password, is stored. Each secret key accepts:
  - the value in a config file or in its variable (`EVENTLOG_PG_PASSWORD`);
  - a reference to a file that holds the value: `{"file": "/run/secrets/db-password"}` in a
    config file, or the variable with the suffix `_FILE` (`EVENTLOG_PG_PASSWORD_FILE`), as the
    official PostgreSQL image does;
  - for the connection, also the password file of libpq (`~/.pgpass`).
  A key with `secret: true` is never printed. The wizard asks for it with no echo, or for
  the path of its file.
- **Order.** `make config` reads the connection keys first, then connects, then applies the
  other keys.

### The database name (developer, 2026-12-09)

The name `events` is fixed in four places: `compose.yaml:8` (`POSTGRES_DB`) and its health
check, `Dockerfile:57` (`cron.database_name`), and the targets `portal-up` and `psql` of the
`Makefile` (`PGDATABASE=events`, `-d events`, now `eventlog`). The setup login `eventlog_admin` is
fixed in `compose.yaml` and the `Makefile` too.

Proposal:

- One key `pg.database` (variable `EVENTLOG_PG_DATABASE`, default `eventlog`, developer
  2026-12-09) gives all four values.
  `cron.database_name` is not a separate key: pg_cron runs its jobs only in the database that
  it names, so the build takes the value of `pg.database`.
- One key `pg.setup_login` (variable `EVENTLOG_PG_SETUP_LOGIN`, default `eventlog_admin`) for the
  setup login of the local container.
- The password of the local container (`POSTGRES_PASSWORD: events` in `compose.yaml`) is the
  secret key `pg.setup_password`, with the same sources as each secret.
- On RDS, the parameter group sets `cron.database_name`. `make config` compares it with
  `current_database()` and reports a difference: then pg_cron runs no job of the log.

### What the build makes from the schema

`build.js` reads the schema and makes:

- one contract for each key (question 6), with the exact type and range of that key;
- the init SQL with the defaults;
- the `Dockerfile` lines of the `SERVER` keys;
- the settings page of the handbook.

Thus the schema is the only list of the settings. A new key gives a new contract from the
build, with no hand-written SQL. The contracts of the other keys do not change.

### Steps to add a setting

1. Add the key to `config.schema.json`, with its type, range, description and kind.
2. Add its default to `config.default.json`.
3. In the routine, replace the constant with a read of the setting.
4. Run `make check`. A lint check makes sure that each key has a default, that each default
   has a key, and that each key that a routine reads is in the schema.
5. If the key is of the kind `CALL` on a write path, run `make bench-micro STEP=setting-read`.

These steps become an SOP when the framework is built.

### First build

The first build proves each kind with one or two keys. The other candidates follow with the
steps above.

| Kind       | Keys of the first build                       |
| ---------- | --------------------------------------------- |
| `CALL`     | Default recovery mode and limit               |
| `RUN`      | Connection watcher interval, pacer run length |
| `SCHEDULE` | Index builder interval                        |
| `SERVER`   | `cron.max_running_jobs`                       |

The hot-path values (body limit, batch limit, write retry) waited for the `setting-read`
benchmark. It chose a table lookup ("Benchmark results (2026-12-11)").

> [!NOTE]
> 2026-12-21: the hot-path values are build settings now, with no lookup in a call. See
> "Build settings and runtime settings (2026-12-21)".

### More candidates from a new scan (2026-12-09)

The scan of `sql/` and `lineage/` found no other values than the inventory. One candidate
is new: the highest row limit of the read routines (`10000` in 8 routines, for example
`lineage/0043:33`). The caller gives the row limit, but the highest value protects the
server, so it can become a setting of the kind `CALL`.

### Options for the remaining values (2026-12-16)

The hot-path values have their own item. For each other value, there are two options: a key
with the steps above, or a constant with a reason in this RFC.

| Value                                                                             | Key                                                                                                                                                                                                                                                                                               | Constant: the reason                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Watcher job schedule (`* * * * *`, `lineage/0181`)                                | `SCHEDULE`, with a constraint on the run length                                                                                                                                                                                                                                                   | Each run ends at second 59 of its minute, so the schedule and the run length must change together. The interval key already sets how often the watcher looks.                                                                                                                                                         |
| Watcher run length (to second 59)                                                 | `RUN`, with a range below the job schedule                                                                                                                                                                                                                                                        | The run already ends at the last possible second before the next run. A key can only add a gap with no watcher.                                                                                                                                                                                                       |
| Index build job interval (`10 seconds`)                                           | Read `index_builder.interval_seconds`, or a new `RUN` key, when the build job is made. `SCHEDULE` is not possible: the projection changes only a job with a fixed name (`lineage/0184`), and the build job has the name `index build <event_id>` and exists only during a build (`lineage/0102`). | A retry interval of one build. It is internal, and the index builder removes the job with `cron.unschedule` after the build.                                                                                                                                                                                          |
| Index builder wait poll (`pg_sleep(2)`)                                           | `RUN`                                                                                                                                                                                                                                                                                             | An internal poll. It changes no behavior that an operator sees.                                                                                                                                                                                                                                                       |
| Pacer job schedule (`* * * * *`)                                                  | `SCHEDULE`, with a constraint on the run length                                                                                                                                                                                                                                                   | The run length key already sets the time of each pacer run, and the run length must stay shorter than the schedule.                                                                                                                                                                                                   |
| Pacer round sleep (`pg_sleep(0.1)`)                                               | `RUN`                                                                                                                                                                                                                                                                                             | Waits for the decision of `pacer-drain-with-few-consumers`.                                                                                                                                                                                                                                                           |
| Pacer schedules in each round (`100`)                                             | `RUN`                                                                                                                                                                                                                                                                                             | A design value of RFC 0035: at most 100 schedules in each round. It limits the work of one round.                                                                                                                                                                                                                     |
| Pacer back-off (`LEAST (10, 0.1 * 2 ^ n)`)                                        | Two `RUN` keys: the base and the highest pause                                                                                                                                                                                                                                                    | An algorithm, not a value to tune. Since 2026-12-17 it is the function `consumer_queues_pace_pause` (`lineage/0190`), which pgTAP `pacer.sql` proves, and the probe `qa/pacer-back-off.js` depends on it.                                                                                                             |
| Run-log retention: watcher `10 minutes`, index builder `1 minute`, pacer `1 hour` | `RUN`, one key for each job, or one shared key                                                                                                                                                                                                                                                    | Housekeeping of `cron.job_run_details`.                                                                                                                                                                                                                                                                               |
| Highest row limit (`10000`, 8 read routines)                                      | `CALL`: a lookup in each read. The lookup costs about 16.6 µs and is equally fit with a constant ("Benchmark results (2026-12-11)").                                                                                                                                                              | The highest value protects the server, and a constant does this also. The portal reads the consumers with `rowLimit: 10000` (`src/portal/server/api.ts:202`), and the handbook gives the range 1 to 10000 (`docs/manual/handbook/04-read-from-projections.md:225`). A key with a lower value breaks that portal call. |

**Recommendation:** keep all of these values as constants, with the reasons above. Add a key
later with "Steps to add a setting" when an operator needs to change one. The pacer round
sleep gets a new review after the decision of `pacer-drain-with-few-consumers`. The highest
row limit stays `10000`, as a constant.

This recommendation departs from "First build" ("The other candidates follow with the steps
above"). It agrees with answer 1 and "Framework for a new setting": the inventory is a
baseline, not a full list. If the developer accepts it, "First build" changes.

> [!NOTE]
> 2026-12-21: the developer did not accept "all stay constants". Each policy value becomes a
> build setting or a runtime setting (issue #22). See "Build settings and runtime settings
> (2026-12-21)".

## Layer (b)

The config files list the server parameters in a separate section. `make images` writes the
`Dockerfile` lines from them at build time (question 8), as `./configure` does before `make`
in other projects. The infrastructure code reads the same section for the RDS parameter
group. `make config` cannot set them, and on RDS nothing in the database can (ADR A02). The
target compares the values with `SHOW` and reports a difference, with no change.

## Options

| Option                                  | Pros                                                                              | Cons                                                                                                                                                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. GUC: `ALTER DATABASE SET eventlog.x` | Native. `current_setting` is cheap. Works on RDS.                                 | A caller can `SET event_streams.x` in its session and change the behavior of an entry point (ADR C02). Only new sessions see a change. No audit, no replay. Needs the database owner or the setup administrator, not the log owner. |
| B. Plain table                          | Simple. One indexed read. Changes at once.                                        | Not derived from events (ADR B01). No audit, no history, no replay.                                                                                                                                                                 |
| C. Event and projection (proposed)      | Audit, replay and history (ADR B01, B02). Rights by role (ADR C04). Works on RDS. | A new contract, trigger, role and table. A read on the hot path costs a lookup or needs a cache.                                                                                                                                    |
| D. File read at build time              | Zero cost at run time: the values stay constants.                                 | A change needs a new database (ADR A03) or a structure event that replaces each routine, by `deriver_log`. No change at run time. RDS does not use the image, so the build output must carry the values.                            |

Option D is near to now: `lineage/0003` says to change the body limit with a structure event
that replaces the function. A mix is possible: C for most settings, D for the hot-path
values if the benchmark shows a cost.

## Benchmark plan (SOP 0006, ADR A09)

One benchmark for each decision. Limits are set before the run and are provisional. The
control is from 0.98 to 1.02.

| Decision                                       | Step (`make bench-micro STEP=...`)                                   | Designs                                                                                          | Limit                                                  |
| ---------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Read on the hot path (body limit, batch limit) | `setting-read`: one append and a batch of 100                        | Constant (now); table lookup in each call; session cache with a version check; `current_setting` | Lineage over the constant at most 1.02, median ratio   |
| Cache of a session                             | `setting-cache`: the read alone, after a change in another session   | Version check in each call; check by time; no check                                              | Recorded; the change must be seen in the next call     |
| Read in a job run                              | `watcher-setting`: an idle watcher run (as run W2 b of RFC 0057)     | Constant; table lookup                                                                           | At most 10 µs more for each run                        |
| Interval change                                | `job-interval`: CPU of the database container (as run d of RFC 0057) | `cron.alter_job`; a fixed 1 s job that skips runs                                                | Recorded; a skipped run still starts a pg_cron process |
| Retry pause                                    | `setting-retry`: one conflicting append                              | Constant; table lookup                                                                           | Recorded; only the retry path pays                     |

Then the overall run (`make bench PROFILE=capacity`) of the chosen design against now,
when the hot-path settings are built.
Judge on the isolated steps first (ADR A09).

### Benchmark runs: limits, set before the run (2026-12-11)

These limits replace the column "Limit" above. The developer asked on 2026-12-11 that a
benchmark compare the designs, and that a limit only remove a design that is too slow.

**Host.** sds-01 (Intel i7-11700KF, 16 threads), through the swarm adapter
(`node .agents/qa/swarm.js micro <step> <name>`). The database has 0.5 CPU and 1 GiB. A run
starts only when the 1-minute load of sds-01 is below 8, half of its threads. sds-01 has a
steady load of 5 to 10 from other services, so the control decides if a run is valid. The report
records the host and the load. The microseconds are not compared with the runs of RFC 0057,
which ran on another host.

**Sizes.** 5 rounds of warm-up and 40 rounds, in a balanced order. A round of
`watcher-setting` is 30000 idle rounds, of `setting-cache` 500000 reads, and of
`setting-retry` 200000 conflicts, so that a round lasts many CPU quota periods of 100 ms.
`setting-read` keeps 2000 appends and 50 batches of 100. `job-interval` has 8 rows of 20 s
windows after one row of warm-up.

**Validity.** A ratio step is valid when the median of its control over the reference is
from 0.98 to 1.02; for `setting-read`, in each part. `job-interval` is valid when the share
of its control, less the paused share of the same row, has a median from -0.10 % to +0.10 %
of one core, and each window has the expected runs: `alter_job` 1 to 3, `fixed_skip` 19 to
21, `paused` and `control` 0. A step gets at most 3 runs. The first valid run is the result.
Each run gets a row in the results, also a run that is not valid.

**Comparison.** Only designs in one run are compared. A design is better than another only
when the difference of their medians over the reference is larger than the p25 to p75 of the
control over the reference. Otherwise the two are equally fit, and the simpler design is
chosen: the lookup before the cache. `guc` is a reference only (ADR C02).

**Upper limits.** A design is removed when it is too slow against a real time of the same
path:

| Step              | A design is removed when                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `watcher-setting` | The read adds more than 50 % of the idle round of the constant in the same run (`setting_minus_constant_median_us` over `constant_median_us`)         |
| `setting-read`    | Its median over the constant is above 1.50, in one part or both: the read adds more than 50 % of the append that it guards                            |
| `setting-cache`   | It does not see the change in the next call, or one read takes more than 50 % of the median append of the constant in `setting-read` on the same host |
| `setting-retry`   | The lookup adds more than 5 ms to a conflict, 50 % of the pause of 10 ms that follows it                                                              |
| `job-interval`    | Its share, less the paused share, is above 1 % of one core, the limit of the jobs of the connection watcher (RFC 0057, run e)                         |

### Benchmark results (2026-12-11)

Each step ran once on sds-01 through the swarm adapter, at commit `ca7d393` (`job-interval`
at `12ef28e`). Each run is valid, so each is the result. The reports are
`micro/rfc0058-<step>-a.json`. "Spread" is the p25 to p75 of the control over the reference.
The times in µs are wall times at 0.5 CPU on sds-01, with the quota pauses.

| Step                       | Control / reference, median (spread)      | Design: median over the reference (p25–p75), added time                             | Upper limit                   | Result                                      |
| -------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------- |
| `watcher-setting`          | 0.995 (0.917–1.045)                       | lookup 1.242 (1.145–1.306): +28.6 µs on an idle round of 116 µs                     | +50 %: the lookup adds 24.6 % | Lookup is dearer, and fit                   |
| `setting-retry`            | 1.004 (0.858–1.107)                       | lookup 3.63 (3.27–3.84): +16.6 µs for each conflict                                 | +5 ms                         | Lookup fit                                  |
| `setting-cache`            | 0.996 (0.974–1.019)                       | time 0.292, none 0.162; version check 16.2 µs for each read                         | Seen in the next call; 451 µs | Only the version check sees the change. Fit |
| `setting-read`, one append | 1.017 (0.938–1.079)                       | lookup 1.062 (0.986–1.126), cache 1.047 (1.011–1.119), guc 0.991                    | 1.50                          | All equally fit                             |
| `setting-read`, batch 100  | 0.995 (0.956–1.027)                       | lookup 0.995 (0.959–1.057), cache 1.021 (0.957–1.062), guc 0.999                    | 1.50                          | All equally fit                             |
| `job-interval`             | -0.007 % (-0.089 to +0.021 %) of one core | alter_job +0.091 % (0.048–0.137 %), fixed_skip +0.838 % (0.523–0.972 %) of one core | 1 % of one core               | `cron.alter_job` is cheaper; both fit       |

- **Hot path (`setting-read`):** the lookup and the cache are equally fit with the constant,
  in both parts: the difference of their medians (at most 0.062) is less than the spread of
  the control (0.141 and 0.071). So the simpler design is chosen: **the table lookup in each
  call.** The cache with a version check is not needed. The run cannot show a difference
  below the control spread (14 % for one append, 7 % for the batch). The read alone costs
  about 16.6 µs (`setting-retry`), so the expected cost is about 2 % of one append on this
  host, and this run cannot measure it. The lookup does not pass the former limit of 1.02 on
  the append (1.062); the developer replaced that limit before the run. Note of 2026-12-21:
  the developer made the hot-path values build settings (issue #22), so no call reads them.
  The 16.6 µs stays the measured cost of one read of a runtime setting.
- **`setting-cache`:** the check by time and no check do not see a change in the next call,
  so they are removed. The lookup above makes a cache unnecessary. A note only, because the
  times come from different runs: the version check (16.2 µs) and the lookup (16.6 µs in
  `setting-retry`) both read one table row, so a cache with a version row cannot be cheaper
  than the lookup.
- **Job run (`watcher-setting`):** the lookup adds 28.6 µs to an idle watcher round. It is
  dearer than the constant (the difference, 0.242, is more than the spread, 0.128), and below
  its upper limit. `connections_watch` reads the setting one time at the start of a run
  (`lineage/0180`), and the job starts one run each minute (`lineage/0181`), so the cost is
  28.6 µs each minute, about 0.00005 % of one core. The step reads it in each round only
  because its runs have no duration.
- **Retry pause (`setting-retry`):** the lookup adds 16.6 µs to a conflict, against a pause
  of 10 ms or more. Only the retry path pays.
- **Interval change (`job-interval`):** a fixed job at 1 second that skips its runs costs
  0.75 % of one core more than a job at 10 seconds that `cron.alter_job` sets: about 8 ms of
  CPU for each of the 18 more pg_cron starts in 20 s (RFC 0057 gave about 10 ms on the M5).
  The `alter_job` share (+0.091 %) is inside the control spread (0.110 %), so the factor
  between the two is not exact. Each window had the expected runs (alter_job 2, fixed_skip
  20, paused and control 0). So **`cron.alter_job`** is chosen. `fixed_skip` is fit, near its
  limit: 2 of 8 windows were above 1 % (1.03 and 1.28 %).
- The paused database container used 12.23 to 12.35 % of one core in all 8 rows, with no job
  running. It is the base of each row and is subtracted. RFC 0057, run e, recorded 11.7 to
  12.2 % on the M5, so it is a steady cost of the container, not of sds-01. Note of
  2026-12-12: the cause is the health check of the container library. With no health check
  the paused share is 0.12 % (RFC 0061, "Session of 2026-12-12: outcome").
- Host load (1 minute) was below 1 at the start of each run, except `setting-cache` (7.0). Its
  control is valid. The load at the end of `setting-retry` was 8.2.
- The first run of `job-interval` measured all windows and then failed on its cleanup: the
  driver sent the job ID as text, so `cron.unschedule (TEXT)` looked for a job named `4`. It
  wrote no report (a technical error, fixed in `12ef28e`). Its windows (log in
  `.agents/logs/runs/s58-job-interval-run1-worker.log`): control -0.061 % (-0.109 to
  +0.050 %), alter_job +0.106 %, fixed_skip +0.946 % (p75 1.004 %) of one core, runs 0, 2
  and 20. It agrees with the rerun.

## Open questions for the developer

1. Which candidates become settings? All, or only the job intervals, the pacer values and
   the recovery defaults? **Answer (developer, 2026-12-09):** the inventory is the baseline.
   The important part is a framework to add settings later (see "Framework for a new
   setting"). **Answer (developer, 2026-12-21, issue #22):** each policy value is central,
   also when it changes rarely. It is a build setting by default, or a runtime setting (see
   "Build settings and runtime settings (2026-12-21)").
2. A changed recovery default: does it apply to existing subscriptions? Now the projection
   stores the default in the row (`lineage/0013:12`). To follow the setting, the row must
   store NULL for "default". **Answer (developer, 2026-12-09):** no. A default applies when a
   subscription is registered. An existing subscription keeps its stored value, as now. No
   change to the projection.
3. A key removed from the file: does `make config` set the default again, or leave the
   value? **Answer (developer, 2026-12-09):** the default again.
4. The name of the role, the aggregate and the event (ADR F01, SOP 0014). Proposal: the
   aggregate `system setting` (as `system contract` and `system login`), the root is the
   key, one event for each key such as "connection watcher interval changed", and the role
   `writer_setting` (as `writer_profile`). **Answer (developer, 2026-12-09):** agreed.
5. The TCP keepalives are database GUCs now (`sql/1-settings.sql`). Do they move to the file,
   applied by the setup administrator, or stay? **Answer (developer, 2026-12-09):** they move
   to the config file, as keys of the kind `DATABASE`.
6. One contract with all settings, or one contract for each setting? A new setting changes
   the contract (ADR D02, D05). **Answer (developer and Claude Code, 2026-12-09):** one
   contract for each setting. A new key adds a contract, and does not give a new version of
   a shared contract. A change of one range changes only the contract of that key. Each
   contract has the exact type of its value, so the value that pg_cron runs is always typed
   (RFC 0057, review R2). The build makes all contracts, so the count costs no hand work.
7. Does the file go into git with production values, or does each environment have its own
   file? **Answer (developer, 2026-12-09):** only `config.default.json` is in git. Each user
   makes `config.{env}.*` with the wizard, and git ignores it.
8. Does layer (b) generate the `Dockerfile` lines from the file, or only list them?
   **Answer (developer, 2026-12-09):** `make images` generates them at build time.

## Built: the first version (2026-12-09)

Built in the worktree of the branch `rename-event-log`, before `make check` could run. The
voice suite used the machine, so no build, check or benchmark ran yet.

| Part                                                                    | Where                                                                                                                                                                               |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema and defaults                                                     | `config.schema.json`, `config.default.json`                                                                                                                                         |
| Loader: sources, JSON, YAML and INI, secrets, conversion                | `src/config/settings.js` (types in `settings.d.ts`)                                                                                                                                 |
| Commands: apply, wizard, get, env                                       | `src/config/cli.js`, `make config`, `make config-init`, `./config`                                                                                                                  |
| Build: contracts, first values, `ALTER DATABASE SET`, server parameters | `build.js`, `build/init/1-settings.sql`, `build/postgresql.conf`, `Dockerfile`                                                                                                      |
| Role, projection, entry point, reads                                    | `sql/0-roles.sql` (`writer_setting`), lineage 0182 to 0188                                                                                                                          |
| Routines that read a setting                                            | lineage 0153 and 0008, the append, and 0177, the closure (recovery defaults), 0180 and 0181 (watcher interval), 0142 (pacer run length), and the job of 0103 through the projection |
| Portal and tests                                                        | `src/portal/server/config.ts` and `sessions.ts`, `tests/portal`                                                                                                                     |
| Lint and tests                                                          | `qa/settings.js`, `qa/settings.test.js`, `tests/pgtap/system-settings.sql`, `tests/system-settings.feature`                                                                         |
| Benchmark steps                                                         | `watcher-setting`, `setting-read`, `setting-cache`, `job-interval` and `setting-retry` in `qa/microbench.js`                                                                        |
| SDK and portal tests                                                    | `tests/sdk/settings.feature`, `tests/portal/config.feature`                                                                                                                         |
| Docs                                                                    | ADR A04, SOP 0007, SOP 0016, the glossary, handbook 02                                                                                                                              |

Decisions of the build:

- **Typed integers with a unit, not intervals.** `connection_watcher.interval_ms`,
  `pacer.run_length_seconds` and `index_builder.interval_seconds` are integers. JSON Schema
  can check the range of an integer, and the projection gives pg_cron only an integer.
- **The event name leaves out the unit**: "connection watcher interval changed".
- **The setup appends the contracts and the first values** at the end of the lineage, in the
  same transaction, so no job runs without its settings. The structure replay replays the
  aggregate `system setting` too.
- **The append resolves the recovery defaults.** The append of "consumer group subscription
  registered" writes `recovery.default_mode` and `recovery.default_limit` into a body that
  does not give them. The projection reads only the body, so a replay gives each
  subscription the values of its registration (ADR B02, review round 6).
- **`consumer_group_recovery` is PL/pgSQL now.** A SQL function checks its body when it is
  created, and the settings come later in the lineage.
- **The column defaults of `consumer_groups` stay**, only for a direct insert by a test.
- **The defaults of `pg.sslmode` and the local environment.** The default is `prefer`, as in
  libpq. The local container has no TLS, so the schema gives `pg.sslmode` the field
  `x-local-default: disable`. The loader uses it when a caller or `EVENTLOG_ENV` names the
  environment `local`, and no variable and no config file sets the mode (review rounds 2
  and 3).
- **The local setup password.** Without `pg.setup_password`, `make up` generates one and
  keeps it in `.local/setup-password`, which git ignores. The container uses it only when it
  makes a new database. In the local environment without `pg.login`, `make config` connects as
  the setup login with it. Elsewhere `pg.login` or `pg.url` must name a login with
  `writer_setting`.
- **An empty variable is not set**, as the portal did before.
- **The image build reads resolved values, not config files.** `make all` writes
  `build/config.build.json` with the values of the build: no secret and no `PROCESS` key except
  `pg.database`. The `Dockerfile` copies only this file, the schema and the defaults, and
  `.dockerignore` keeps each other `config.*` file out of the build context. Thus the
  variables of the host apply to the image too, and a secret in a config file never enters
  the image build.

### Review round 1 (fable, high effort, 2026-12-09)

The review read the code only, because no build could run. It found 2 high, 4 medium and 4 low
findings. All are fixed, but not checked yet.

| #   | Finding                                                                                                                           | Fix                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | `qa/integration.js` gave the database `events` to `qa_main`                                                                       | `eventlog`                                                                                                                                                                                                                                                                                                                                                                          |
| H2  | `tests/portal/logins.ts` granted CONNECT on the database `events`                                                                 | `eventlog`                                                                                                                                                                                                                                                                                                                                                                          |
| M1  | The QA build read the config of the developer: a changed default broke pgTAP, and a changed `pg.database` broke each QA container | New target `qa-build`. The environment `defaults` reads only `config.default.json`, with no file and no variable. Each QA target and `images-qa` use it. `make images` builds the application image with `ENV`, then the QA image with the defaults. `make up` and `make reset` build with `ENV` again before they use `build/`. The CLI refuses `defaults` for `apply` and `init`. |
| M2  | `make config` read `cron.database_name` with `current_setting`, which fails for a login that is not a superuser, after the commit | The report reads `pg_settings` and says "cannot read" for a parameter that the login cannot see. A report error never fails the command after the commit (`reportParameters` in the loader).                                                                                                                                                                                        |
| M3  | The portal did not read `pg.url`                                                                                                  | The portal takes the host, the port and the database from `pg.url` (`urlTarget`), never its login or password. `pg.url` replaces `pg.host`, `pg.port` and `pg.database`, as for `make config`.                                                                                                                                                                                      |
| M4  | `make portal-up` turned off TLS in each environment                                                                               | `$(LOCAL_TLS)`, so only `ENV=local` has no TLS by default                                                                                                                                                                                                                                                                                                                           |
| L1  | An error message could show a secret value                                                                                        | The problem of a secret key never shows the value                                                                                                                                                                                                                                                                                                                                   |
| L2  | The `SETTINGS` macro hid a config error                                                                                           | The output goes into a shell variable first, so an error stops the recipe                                                                                                                                                                                                                                                                                                           |
| L3  | The cache key of the seeded bench volume left out the settings                                                                    | The key includes the schema, the defaults and `build/config.build.json`                                                                                                                                                                                                                                                                                                             |
| L4  | The handbook gave twelve permission roles                                                                                         | Thirteen                                                                                                                                                                                                                                                                                                                                                                            |

The config commands now have their own tests, `tests/config/config.feature` (RFC 0059).

### Review round 2 (fable, high effort, 2026-12-09)

The review read the code only. It found 2 high, 2 medium and 3 low findings. All are fixed, but
not checked yet.

| #   | Finding                                                                                                                                                                                       | Fix                                                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | Two steps of `tests/config` had the same text, so quickpickle stopped 3 scenarios with "Ambiguous step"                                                                                       | The assertions say "the file ... now sets ..."                                                                                                                             |
| H2  | On a terminal, the wizard showed each typed character of a secret: a replaced `_writeToOutput` has no effect on `readline/promises`. The test used a pipe, so it passed for the wrong reason. | The wizard gives readline an output stream that drops all text while it asks for a secret. A new scenario runs the wizard as on a terminal (the test option `--terminal`). |
| M1  | The tests kept `ENV` and `MAKEFLAGS` of a calling make, so `make check ENV=staging` changed a plan                                                                                            | The tests remove `ENV`, `MAKEFLAGS`, `MFLAGS` and `MAKELEVEL`. A plan adds `MAKEFLAGS=n` again.                                                                            |
| M2  | `ENV` is also the start file of `sh` (POSIX), so an exported `ENV` broke each target                                                                                                          | make takes `ENV` only from the command line, then from `EVENTLOG_ENV`, else `local`. A scenario shows that an exported `ENV` changes no plan.                              |
| L1  | A parse error of a config file quoted the text near the error, which can be a secret                                                                                                          | The error gives only the file and the line: "line N is not valid JSON", YAML or INI                                                                                        |
| L2  | `$(LOCAL_TLS)` set the TLS mode with a variable, so `pg.sslmode` in `config.local.json` had no effect                                                                                         | The macro is removed. The loader uses `x-local-default` only when no variable and no file sets the mode.                                                                   |
| L3  | The wizard kept the mode of a file that it replaced, so a secret could be readable by others                                                                                                  | The wizard sets the mode `0600` after each write                                                                                                                           |

The developer also decided that the kinds of a setting follow SOP 0017: `CALL`, `RUN`,
`SCHEDULE`, `SERVER`, `DATABASE` and `PROCESS`.

### Review round 3 (fable, high effort, 2026-12-09)

The review read the code only. It found 1 high, 2 medium and 3 low findings. All are fixed, but
not checked yet.

| #   | Finding                                                                                                  | Fix                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | With no `EVENTLOG_ENV`, the loader used `local`, so `x-local-default` turned off TLS in the portal image | `x-local-default` applies only when a caller (`--env local`) or `EVENTLOG_ENV=local` names the environment. With no name, the loader still reads `config.local.*`, but `pg.sslmode` stays `prefer`. The Makefile always gives the name. New scenarios for the portal and for `get`. |
| M1  | A YAML warning quotes the source line, for example for an unknown tag                                    | The loader reads YAML with `logLevel: 'error'`. A scenario with `password: !vault ...` checks that the output has no secret.                                                                                                                                                        |
| M2  | readline kept the typed answers in its history                                                           | `historySize: 0`                                                                                                                                                                                                                                                                    |
| L1  | The muted stream of the wizard could hold a write until its callback                                     | It decides at the time of each write, and calls its callback at once                                                                                                                                                                                                                |
| L2  | The wizard made a replaced file private only after it wrote the secret                                   | It makes an existing file private before the write                                                                                                                                                                                                                                  |
| L3  | SOP 0017 was not followed for the kinds                                                                  | The glossary has the term "Setting kind" with each value. A lint test refuses `x-kind: call`. The pgTAP description uses the upper-case kinds.                                                                                                                                      |

Open: the hot-path values (body limit, batch limit, write retry). The benchmark steps ran on
2026-12-11 and chose a table lookup in each call ("Benchmark results (2026-12-11)"). Note of
2026-12-21: they are build settings now, with no lookup (issue #22).

Notes on the benchmark steps, written before a run:

- `setting-read` and `setting-cache` read a stand-in key, `qa_micro.body_limit`, which the step
  inserts into `system_settings` and deletes after it. The batch reads the limit once for each
  item, as the check of each event does.
- The session cache keeps its value in session variables, and compares a version row in each
  call. A rollback undoes a `set_config` of its transaction, so each procedure fills the cache
  and commits before it measures.
- `setting-cache` records, for each design, whether it sees a change of another session in its
  next call. Only a design that does is a candidate.
- `setting-retry` measures the conflict handler and the read of the pause, with no sleep. The
  sleep of 10 ms or more is the same in each design.
- `job-interval` pauses the other jobs, and measures the CPU share of the container in windows
  of 20 seconds, as run d of RFC 0057 did.

### Review round 4 (fable, high effort, 2026-12-09)

The review read the code only. It found 1 high and 2 medium findings. All are fixed, but not
checked yet.

| #   | Finding                                                                                                                                  | Fix                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| H1  | `package.json` asked for `yaml` 2.8.1, and the lock file had no root entry for it, so `npm ci` stops                                     | `package.json` asks for 2.9.1, the version that the lock file has. `make depend-update` must still write the root entry (SOP 0012). |
| M1  | `loadSettings ({ env: environment.EVENTLOG_ENV })` gives `undefined` to an optional property, which `exactOptionalPropertyTypes` refuses | The portal gives only `environment`. The loader reads `EVENTLOG_ENV` from it.                                                       |
| M2  | The CI workflow built the QA image with no `build/config.build.json`                                                                     | The workflow runs `make qa-build` after `make depend`                                                                               |

### Review round 5 (fable, high effort, 2026-12-09)

The review read the code only. It found 4 low findings. Three are fixed, but not checked yet.

| #   | Finding                                                                         | Fix                                                                                                                                        |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| L1  | `config get` printed a secret key                                               | `get` refuses a key with `x-secret`. Only `env` prints a secret, for the shell of a make target. A scenario checks it.                     |
| L2  | The portal gave an IPv6 host of `pg.url` with its brackets, for example `[::1]` | `urlTarget` removes the brackets. A scenario reads `postgres://[::1]:5432/eventlog`.                                                       |
| L3  | Eight places refer to RFC 0059, which is not on this branch                     | No change: RFC 0059 comes with the merge of the branch `make-target-tests`.                                                                |
| L4  | The role checks did not list `writer_setting`                                   | `tests/pgtap/admin-reads.sql` checks it too. `tests/access-control.feature` lists thirteen roles, with the capability of `writer_setting`. |

### First `make check` (2026-12-09)

The first `make check` after review round 5 failed: the projection of a setting of the kind
`SCHEDULE` calls `cron.alter_job`, and pg_cron does not grant it to public. The fix:
`sql/1-extensions.sql` grants EXECUTE on `cron.alter_job` to `owner_log`, and the setup checks
the grant (ADR A12). Then `make format`, `make lint` and `make check` passed: pgTAP 1071, SDK
44 and config 27 tests.

### Review round 6 (fable, high effort, 2026-12-09)

The review read the code only. It found 2 medium and 2 low findings. All are fixed, but not
checked yet.

| #   | Finding                                                                                                                          | Fix                                                                                                                                                                                                                                                                                                                    |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | The projection of a subscription read the recovery defaults, so a replay after a change of a default gave other values (ADR B02) | The append (`log_insert_checked` and its inline copy in `log_insert_with_retry`) writes `recovery.default_mode` and `recovery.default_limit` into a body that does not give them. The projection reads only the body. A pgTAP test checks the body. The texts that said "a replay gets the same values" are corrected. |
| M2  | An ssl parameter in `pg.url` could change TLS in a different way for `make config` (libpq rules of node-postgres) and the portal | The loader refuses a `pg.url` with a parameter that starts with `ssl`, and tells to use `pg.sslmode` and `pg.sslrootcert`. The description of `pg.url` says so. A scenario for the config commands and one for the portal.                                                                                             |
| L1  | ADR A12 and this RFC did not record the grant of `cron.alter_job`                                                                | ADR A12 has the grant and its limit. This RFC records the first `make check`.                                                                                                                                                                                                                                          |
| L2  | The setup check had one message for ltree, the schema `cron` and `cron.alter_job`                                                | A separate check says "owner_log cannot call cron.alter_job, which a setting of the kind SCHEDULE needs (RFC 0058)".                                                                                                                                                                                                   |

### Review round 7 (fable, high effort, 2026-12-09)

After round 6, `make check` passed: pgTAP 1072, SDK 44 and config 28 tests. The review read the
code. It found 1 medium and 4 low findings. All are fixed, but not checked yet.

| #   | Finding                                                                                                                                                                                            | Fix                                                                                                                                                                                                                                                                                                                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | The index builder took its recovery mode from `recovery.default_mode`, so a change of the default changed the builder                                                                              | `consumer_group_recovery` gives the group "index builder" a fixed `ACK_RECOVERY`, as it gives a fixed NULL limit. A pgTAP test changes the default mode and checks the builder.                                                                                                                                              |
| L1  | The loader and the portal read `pg.url` with the WHATWG URL parser, and node-postgres reads it with its own parser, so the `@/` form and the query parameters `host` and `port` gave other targets | One function, `urlTarget` in the loader, reads `pg.url` with `pg-connection-string`, the parser of node-postgres. The loader and the portal use it. It refuses a value that the parser does not accept, and the query parameters that start with `ssl`, and `host` and `port`. Scenarios for the `@/` form and for `?host=`. |
| L2  | The handbook did not list the grant of `cron.alter_job`                                                                                                                                            | Chapter 1 has the grant and its privilege                                                                                                                                                                                                                                                                                    |
| L3  | SOP 0016 did not say that a projection never reads a setting                                                                                                                                       | Step 4 says it, with ADR B02                                                                                                                                                                                                                                                                                                 |
| L4  | Three texts still said that the projection reads the defaults                                                                                                                                      | `lineage/0009`, the "Built" table of this RFC and `qa/replay-structure.js` are corrected                                                                                                                                                                                                                                     |

### Review round 8 (fable, high effort, 2026-12-09)

After round 7, `make check` passed: pgTAP 1073, SDK 44 and config 29 tests. The review found 2
low findings. Both are fixed, but not checked yet.

| #   | Finding                                                                                                                                                                                            | Fix                                                                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | `connectionOptions` gave `pg.url` to node-postgres as a connection string. node-postgres takes a missing port from `PGPORT`, and the portal uses 5432, so the two could connect to different ports | With `pg.url`, the options get the host, the port and the database from `urlTarget`, and the login and the password from the parser of node-postgres. A scenario sets `PGPORT=5433` and checks that a `pg.url` with no port connects to 5432. |
| L2  | `pg-connection-string` and `yaml` were runtime dependencies with no entry in RFC 0025                                                                                                              | Both are in `devDependencies`, because only the CLI, `build.js` and the portal bundle use them. RFC 0025 lists them. A lint check fails when `pg` resolves another `pg-connection-string` than the pin.                                       |

**The choice of the parsers.** `pg.url` is read with `pg-connection-string`, the parser of
node-postgres, so each part of the system reads a URL as the client that connects reads it.
The `yaml` package reads the YAML format. The INI format has a small parser of our own, with
no dependency.

### Review round 9 (fable, high effort, 2026-12-09)

After round 8, `make check` and `make check-portal` passed: pgTAP 1073, SDK 44, config 30 and
portal 46 tests. The review found 4 low findings. All are fixed, but not checked yet.

| #   | Finding                                                                                                                                      | Fix                                                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | RFC 0025 gave `pg-connection-string` and `yaml` the kind QA, but they go into the portal bundle and `make config`                            | The kind is build. `build.js` is a user of `pg-connection-string`.                                                                                                                                                            |
| L2  | SOP 0012 did not search `src/config/` and `src/portal/` before a removal, and did not say how to update `pg`                                 | Removal step 1 searches both folders. A new review step says: when you update `pg`, set the pin of `pg-connection-string` to the version that `pg` resolves, or `make lint` fails.                                            |
| L3  | The lock check read the pin only from `devDependencies`, and passed with no pin or with a range                                              | The check reads the pin from `dependencies` or `devDependencies`. It reports a missing pin and a pin that is not an exact version. Unit tests cover the three cases.                                                          |
| L4  | `urlTarget` refused only the ssl, host and port parameters. Another parameter, such as `options`, can change the connection of node-postgres | `urlTarget` refuses each query parameter other than `user` and `password`, with the same message. A config scenario covers `options` and `application_name`. The `pg.url` description in `config.schema.json` tells the rule. |

### Review round 10 (fable, high effort, 2026-12-09)

After round 9, `make check` passed: pgTAP 1073, SDK 44, config 31 and portal 46 tests. The
review found 3 low findings. All are fixed, but not checked yet.

| #   | Finding                                                                                                                                        | Fix                                                                                                                                                                                                                                                                                                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | The `urlTarget` message named each refused query key. A raw `?` in a password starts the query, so the message could show part of the password | The message names a key only when it is a key of the fixed list in `urlTarget`. For each other key, it says "another query parameter". A config scenario uses `postgres://app:12?Xy9z@db.example/eventlog` and checks that the command does not print `Xy9z`. Round 13 replaced this: the message never names a key. |
| L2  | SOP 0012 did not search `tests/` and the `scripts` of `package.json` before a removal, and validated only with `make check`                    | Step 1 also searches `tests/` and the `scripts` of `package.json`. Step 4 also runs `make check-portal` when `tests/portal/` used the package, and `make chaos` when `tests/chaos/` used it.                                                                                                                         |
| L3  | With no pin, the lock check said "the pin undefined"                                                                                           | With no pin, the message says that there is no pin.                                                                                                                                                                                                                                                                  |

### Review round 11 (fable, high effort, 2026-12-09)

After round 10, `make check` and `make check-portal` passed: pgTAP 1073, SDK 44, config 32 and
portal 46 tests. The review found 4 low findings. All are fixed, but not checked yet.

| #   | Finding                                                                                                       | Fix                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | The wizard checked only the schema, so it accepted a `pg.url` that the loader refuses                         | `valueProblem` in `settings.js` checks the schema, then the target of `pg.url`. The loader and the wizard use it, also for an empty answer that takes the variable. A wizard scenario gives a refused `pg.url`: the wizard prints "Try again." and does not show the URL.                                                                                                                 |
| L2  | With a raw `?` in the password, the part after it can be a keyword, such as `host`, and the message showed it | When the query has an `@`, the message names no key: "pg.url has a query parameter other than user and password, or a raw ? in the login or the password. Percent-encode ? as %3F". A scenario uses `postgres://app:qa1?host&qa2@db.example/eventlog` and checks that the command does not print `qa1`, `host` or `qa2`. Round 13 replaced this: the message is always one fixed message. |
| L3  | The fixed list of keys in `urlTarget` did not have all libpq and node-postgres keywords                       | The list has `ssl_min_protocol_version`, `ssl_max_protocol_version`, `requirepeer`, `servicefile`, `sslkeylogfile`, `scram_client_key`, `scram_server_key`, the `oauth_*` keywords and `binary`. The round-10 text says "a key of the fixed list in `urlTarget`". Round 13 removed the list.                                                                                              |
| L4  | RFC 0025 gave `pg` the kind QA, but `make config` and the portal bundle use it                                | The kind is build. The users are `make config` (`src/config/cli.js`), the admin portal bundle, integration and benchmark.                                                                                                                                                                                                                                                                 |

### Review round 12 (fable, high effort, 2026-12-09)

After round 11, `make check` and `make check-portal` passed: pgTAP 1073, SDK 44, config 34 and
portal 46 tests. The review found 2 low findings. Both are fixed, but not checked yet.

| #   | Finding                                                                                                                 | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | A regression of round 11: `urlTarget` refused each query with an `@`, also `?user=qa&password=p@ss`                     | Only the keys refuse a URL: a key other than `user` and `password`, as before round 11. The `@` changes only the message: when a URL is refused and its query has an `@`, the message names no key. The message also tells to percent-encode `@` as `%40` in a query value. A scenario accepts `?user=qa&password=qa-secret@x`. A scenario with `app:qa1/qa2?host&qa3@` checks that the output does not show `host` or the other parts of the password. The round-11 scenarios with a raw `?` in the password still apply. |
| L2  | A variable with the wrong type stopped the wizard before the question, and the loader message did not name the variable | The wizard keeps the raw text as the fallback, and an empty answer gets the problem and "Try again.". The loader adds `(from <source>)` to the message of the conversion, which shows no secret value. A wizard scenario and a loader scenario set `EVENTLOG_PACER_RUN_LENGTH_SECONDS=soon`.                                                                                                                                                                                                                               |

### Review round 13 (fable, high effort, 2026-12-09)

After round 12, the pgTAP and SDK tests passed (SDK 44). The config tests passed 37 of 38.
"A variable with the wrong type names the variable" failed: `config env` loads only the
PROCESS keys, so it did not convert `pacer.run_length_seconds`. The scenario now runs
`config get pacer.run_length_seconds`, which loads that key through the loader. The review
found 1 low finding. It is fixed, but not checked yet.

| #   | Finding                                                                                                                                                   | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | The loader removes a `#` fragment before it reads the query, so the fragment hid the `@`. `postgres://app:qa1?host#qa2@db.example/eventlog` showed `host` | The refusal of the query never names a key. It is always one fixed message: "pg.url can give only user and password in its query. Percent-encode ?, # and @ in a login or a password as %3F, %23 and %40. Set TLS with pg.sslmode and pg.sslrootcert, and give the server name and the port before the /database path". The fixed list of keys is removed. The scenarios expect the fixed message. A scenario with the `qa1?host#qa2@` URL checks that the command prints none of `qa1`, `host` and `qa2`. |

### Review round 14 (fable, high effort, 2026-12-09)

After round 13, `make check` and `make check-portal` passed: pgTAP 1073, SDK 44, config 39 and
portal 46. The review read the code only, and it found no defects. The loop of reviews ends here.

### The local database on the workstation (2026-12-16)

The backlog item `local-database-name` came from the earlier machine, where the local
database had the old name `events`. On this workstation no service, no container and no
volume existed, so `make reset` deleted nothing. The developer approved `make reset` on
the local database in [issue #19](https://github.com/superhero/eventlog/issues/19), for one
time only. The approval was used one time, for this Compose project only.

- **State found (workstation m3):** the tree was clean on `main`. No `config.local.*`, no
  `.env` and no `EVENTLOG_`, `DOCKER_` or `COMPOSE_` variables. `make psql` gave
  `service "postgres" is not running`.
- **Port:** another local service holds port 5432. The local database uses 5433, from the
  git-ignored `config.local.json` (`{ "pg": { "port": 5433 } }`). To use the default port
  again, delete the file, then run `make down` and `make up`.
- **`make reset`:** `docker compose down -v` printed nothing. No container and no volume
  existed, so the reset deleted no data. `up` created the network `eventlog_default`, the
  volume `eventlog_data` and the container `eventlog-postgres-1`, and the container became
  healthy.
- **Verification:** `SELECT current_database(), current_user;` through `make -s psql` gave
  `eventlog | eventlog_admin`. `SHOW cron.database_name;` gave `eventlog`. `make config` gave
  "environment local, file .../config.local.json" and "the database has each value
  already". Port 5433 listens, and the listener on 5432 did not change.
- **Cost:** about 2 minutes of process time, and about 300k tokens with the plan.

## Build settings and runtime settings (2026-12-21)

The developer decided this in [issue #22](https://github.com/superhero/eventlog/issues/22).
The design stays open. Each "Recommendation (Claude Code)" below is a proposal for the
developer, not a decision.

### Decision of the developer

1. Each policy value is central, also when it changes rarely. This replaces the
   recommendation "keep all of these values as constants" of "Options for the remaining
   values (2026-12-16)".
2. The config has two top-level objects, `build` and `runtime`. They tell when a value is
   resolved.
3. **`build` is the default.** The typed value becomes part of the registered definitions.
   A dependent value is derived one time. External limits and invariants limit the valid
   values.
4. **`runtime`** applies only when the flexibility is worth its cost, or when its cost is
   negligible. Each runtime setting has an owner and an effective time, for example the
   process start, the database setup, a change of a job schedule or the next run.
5. The table below is the baseline.
6. The scenarios of "Evidence" are the intended result of the build.

| Area                       | Build                                                                                           | Runtime                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Limits and writes          | Largest event body, batch size, highest row limit of a read, write retry attempts and pause     | none                                                                                                                             |
| Recovery                   | Default mode and limit                                                                          | none                                                                                                                             |
| Pacer                      | Back-off of failures, round sleep, schedules in each round, run length (see "Pacer run length") | Job schedule                                                                                                                     |
| Connection watcher         | End of the run in the minute                                                                    | Interval between scans                                                                                                           |
| Indexing and housekeeping  | Wait poll of the index builder, run-log retention                                               | Index builder schedule                                                                                                           |
| Infrastructure and clients | none                                                                                            | TCP keepalives and user timeout, connection and setup settings, portal settings, server parameters with their present procedures |

The baseline changes these parts of the built system:

- `recovery.default_mode` and `recovery.default_limit` are runtime keys of the kind `CALL`
  now (`config.schema.json:14-25`). The append reads them (`lineage/0008:133`,
  `lineage/0153:54`), and so does the recovery of a group with no match
  (`lineage/0177:35`, `lineage/0177:40`). They become build settings.
- `pacer.run_length_seconds` is a runtime key of the kind `RUN` now
  (`config.schema.json:45-51`, `lineage/0142:19`). It becomes a build setting, until the
  developer decides "Pacer run length".
- The pacer job schedule is a constant now (`lineage/0143:7`). It becomes a runtime setting.
- The hot path gets no table lookup. The value of 16.6 µs stays the measured cost of one read
  of a runtime setting ("Benchmark results (2026-12-11)").

### Terms

- **Build setting:** a setting whose value is part of a registered definition.
- **Runtime setting:** a setting whose value an owner resolves after the registration, at an
  effective time.
- "Build" is not `make all` or the image build. `build.js:118-132` writes the keys of the
  kinds `DATABASE` and `SERVER` during `make all`, but the baseline puts them in `runtime`.
- This RFC writes "runtime setting" and "at run time". RFC 0064 uses "runtime" for the
  duration of a command.

### Map of each value

| Value                         | Now                                                                                                              | Class                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Event body limit              | `lineage/0003:12`, already one function                                                                          | build                                                              |
| Batch size                    | `lineage/0154:29-30`, `lineage/0155:34-35`, `lineage/0156:33-34`                                                 | build                                                              |
| Write retry                   | `attempt >= 3` and `pg_sleep(0.01 * attempt)` in 14 files, for example `lineage/0008:154` and `lineage/0008:160` | build                                                              |
| Highest row limit             | `row_limit > 10000` in 8 routines, for example `lineage/0043:33`                                                 | build                                                              |
| Recovery defaults             | the setting reads above, and the column defaults at `lineage/0009:19-20`                                         | build                                                              |
| Pacer back-off                | `lineage/0190:12`                                                                                                | build                                                              |
| Pacer round sleep             | `lineage/0142:110`                                                                                               | build. It also waits for the item `pacer-drain-with-few-consumers` |
| Pacer schedules in each round | `lineage/0142:62`                                                                                                | build                                                              |
| Pacer run length              | `lineage/0142:19`                                                                                                | build, until "Pacer run length" is decided                         |
| Pacer job schedule            | `lineage/0143:7`                                                                                                 | runtime (new)                                                      |
| Watcher end of run            | `lineage/0180:48`                                                                                                | build                                                              |
| Watcher interval              | `lineage/0180:56`                                                                                                | runtime, as now                                                    |
| Index builder wait poll       | `lineage/0102:168`, `lineage/0102:242`                                                                           | build                                                              |
| Run-log retention             | `lineage/0142:48`, `lineage/0180:77`, `lineage/0102:80`                                                          | build                                                              |
| Index builder schedule        | `lineage/0103:9`, key `index_builder.interval_seconds`                                                           | runtime, as now                                                    |
| `pg.*` and `portal.*`         | `config.schema.json`                                                                                             | runtime, as now                                                    |

The section "Candidates for layer (a)" gives 13 files for the write retry. The count on
2026-12-21 is 14.

The baseline does not place these values. They stay open:

- **Watcher job schedule** (`lineage/0181:10`). Recommendation (Claude Code): an invariant,
  so it stays a constant. A run ends at a second of the minute in which it starts
  (`lineage/0180:48`).
- **Interval of the temporary build job** (`lineage/0102:160`). The issue says only that its
  purpose is different from the index builder schedule. Recommendation (Claude Code): a
  build setting with its own key.
- **The kind `CALL`**, which has no key in the baseline. Recommendation (Claude Code): keep
  the kind, with no key.
- **How a build key shows its class.** Recommendation (Claude Code): the object only.
  `x-kind` stays for the runtime keys.

### Pacer run length

The issue asks for a review: keep the pacer run length at run time, with its schedule. The
test for each option: which schedule values are useful while the run length is fixed?

| Option                                       | Result                                                                                                                                                       | Cost                                                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Build (the baseline)                      | The run length is 59 s at most, so each gap of 60 s or more is valid. But only "each minute" keeps the pacer active. A longer gap adds a time with no pacer. | A change of the time between two runs (5 s by default) needs a new build and a `routine replaced` event. One more key moves from runtime to build. |
| B. Runtime, with the schedule (the proposal) | The operator changes both in one `make config` transaction (`src/config/cli.js:72-89`). The key, its variable, its event and its contract stay.              | One read in each run. `watcher-setting` measured 28.6 µs for such a read.                                                                          |
| C. Runtime schedule only, run length derived | The run length is the gap less a build margin. No pair that is not valid can exist.                                                                          | The key `pacer.run_length_seconds` goes away. The operator cannot set the run length alone.                                                        |

**Recommendation (Claude Code): B, in its simple form B1.**

- **B1:** the run length keeps its range 1 to 59 and its contract. The schedule is an
  integer of minutes. Then each pair is valid, and no check between two keys is necessary.
  This agrees with the rule of the issue: the run length must fit in the shortest gap of the
  schedule. With B1, a pair is not valid only when one of its values is out of its range.
  Scenario 4 then shows that the valid value of that pair is not applied.
- **B2 (later, if necessary):** a run length above 59 s. It needs a new major contract
  version (ADR D02, D05), and a check of the pair at the append. A projection cannot do that
  check (SOP 0016), and `system_settings_change` appends one event (`lineage/0186:12`).
- The cost is negligible by the rule of the developer. The runtime schedule is useful only
  with a runtime run length. One less key moves to `build`, so there is one less case to
  reconcile.

The round sleep, the run length and the form of the schedule also wait for RFC 0035,
"Event-driven pacing (issue #30, 2026-12-22)". A design there can remove a value.

### Job timing

- The pacer checks its end only at the start of a round (`lineage/0142:50`). A round runs up
  to 100 schedules and each due group. Thus a run can end after its end time.
- pg_cron queues a due run and starts it when the earlier run ends (README of pg_cron 1.6.7).
  The depth of that queue is not verified. The time at which pg_cron uses a schedule that
  `cron.alter_job` changed is not verified.
- The projection writes the schedule as `'%s seconds'` (`lineage/0184:20`), and the lint
  permits 1 to 59 (`qa/settings.js:31`). This form cannot give the cadence of `* * * * *`.
- The watcher ends at second 59 of the minute (`lineage/0180:48`). After a late start, it does
  one shorter run, or one round (`lineage/0180:116`). An interval longer than the time that is
  left does no harm (`lineage/0180:123`). Thus no check between the watcher keys is
  necessary.

Options for the form of the pacer schedule:

- **(a) Integer minutes.** The projection writes a cron expression. The contract fixes the
  job and the unit with `const`.
- **(b) An enum of fixed expressions.**
- **(c) Free cron text.** Rejected, because a job input must be typed (RFC 0057, review R2).

**Recommendation (Claude Code): (a),** with only the values that divide 60, so that each gap
is equal. For example, `*/7` gives a gap of 4 minutes at the hour.

### Identity and migration

- The key is `section.name`, from two levels (`src/config/settings.js:33-42`).
- A third level breaks five places: the variable name (`src/config/settings.js:44-47`
  replaces only the first dot), the event name (`src/config/settings.js:51-55`), the lint
  (`qa/settings.js:14`), the INI header (`src/config/settings.js:119`) and `build.js:93`.
- The key is a `const` in each contract (`src/config/settings.js:334-346`). It is also the
  root of the events (`lineage/0186:12`, `build.js:105-110`). If the key holds `build` or
  `runtime`, a move of the pacer run length renames its variable, its event and the root.
- A file key that is not in the schema fails (`checkFileKeys`,
  `src/config/settings.js:185-198`). A variable of a key that is not in the schema is ignored
  with no message, because the loader reads only the keys of the schema.
- The build appends a first event for each setting contract (`build.js:105-110`). A database
  that has the events cannot remove the contract (ADR D02). There, a write to a moved key
  stays valid, and nothing reads it. A new database gets no contract for a build key, so the
  write fails.
- The wizard writes two levels (`src/config/cli.js:224`), and does not read an old file
  (`src/config/cli.js:168`).

**Recommendations (Claude Code):**

1. **Identifier:** keep `section.name`, unique across both objects, with a lint check. The
   object is only a group in the file.
2. **Old layout in JSON, YAML and INI:** refuse it, with a message that names the new place.
   Do not read both layouts. A key in two places is an error, as two config files of one
   environment are (`src/config/settings.js:137-143`). The INI form is `[build.pacer]`. The
   wizard writes the new layout, and asks before it replaces a file of the old layout.
3. **A config value of a build key:** `make config` reports a build key whose value is
   different from the build as "pending until a new build". It does not ignore it.
4. **A key that moves to `build`:** the upgrade compares the stored value with the build
   value. A difference stops the upgrade before each change, and the message gives both
   values. The entry point refuses a key that is not a runtime key.

### Registration and replay

- `build.js:63-81` makes the lineage events before it loads the settings at `build.js:86`.
  The definition is the file text (`build.js:75`).
- `make format` and `make lint` read `lineage/` as SQL (`qa/format.js:15`). Thus a
  placeholder must be valid SQL.
- `build/config.build.json` records the build values with no secret already
  (`build.js:86-96`). It is not in the database. The lint keeps the secrets in the kind
  `PROCESS` (`qa/settings.js:23`). A credential must stay out of the definitions and the
  build record.
- The structure has no kind `table altered` (RFC 0030, fact 2). Thus a build value can be only
  in a routine, and the column defaults of `lineage/0009:19-20` must go.
- No step appends only the changed events (RFC 0030, fact 3). SOP 0011 tells apart a new setup
  and a change after a deployment.
- A `routine replaced` event with no change of the definition fails
  (`sql/4-triggers.sql:494-499`). This is the base of "no redundant changes".
- The replay inserts the stored event bodies (`qa/replay-structure.js:123-137`,
  `qa/replay-structure.js:180-181`). It compares the routines by md5
  (`qa/replay-structure.js:88`) and the jobs (`qa/replay-structure.js:111-118`). Both sides
  use the same build now.

Requirements: the inputs are valid before the render, only typed values enter a definition,
no secret enters a definition, and a record keeps each build value that is not a secret.

- **R1:** render a literal into each routine, with a placeholder call that is valid SQL. The
  lint can scan it, as it scans `system_setting_value` (`qa/settings.js:48`).
- **R2:** one generated function for each value, as `event_body_limit` is now
  (`lineage/0003`).

**Recommendation (Claude Code): R1.** The issue describes it, and it adds no call to a write
path.

**Upgrade step. Recommendation (Claude Code): a narrow step now, for routines only.** It
appends `routine replaced` for each routine whose rendered definition is different from the
stored one. It is a structure event, not a migration (ADR B04), so it needs no open part of
RFC 0030. Scenario 2 cannot pass without it.

### Evidence

| Scenario                                                     | Expected result                                                                                                                                                                                           | Exists now                                                                                                                                         | Missing                                                                                 | Possible under ADR A03                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1. Build two times, then change only a batch limit           | The second build gives the same routine definitions. After the change, each batch path accepts the new limit and refuses a batch above it. The other definitions do not change.                           | `qa-build` uses the defaults only (`Makefile:28-32`). `loadSettings` takes `root` and `environment` (`src/config/settings.js:266`)                 | The render step, and a fixture outside the root                                         | Yes                                                                             |
| 2. Upgrade, apply again, replay with other local settings    | The second upgrade appends no event. The replay gives the recorded definitions and jobs. A registered subscription keeps its recovery mode and limit. A group with no match gets the documented fallback. | The replay check. The append stores the recovery defaults in the body (`lineage/0008:129-134`). The fallback is at `lineage/0177:3-10`             | An upgrade step. A replay with a kernel from other settings                             | The replay: yes. The upgrade needs the upgrade step ("Decisions of 2026-12-24") |
| 3. A highest row limit below the request of the portal       | A supported configuration shows each consumer, and no list is cut with no message. A combination that is not compatible fails before the deployment.                                                      | `src/portal/server/api.ts:202` asks for 10000, with no probe row as at `src/portal/server/api.ts:183` and `:209`. The handbook range is 1 to 10000 | A read in pages, or a build check that fails                                            | Yes                                                                             |
| 4. A runtime change, then a pair of values that is not valid | Only the intended runtime state changes. Input that is not valid changes nothing, through the CLI and through the database entry point. The CLI output tells applied changes from pending changes.        | One transaction in the CLI (`src/config/cli.js:72-89`). The output gives the changed keys and a parameter report                                   | "Applied" and "pending" in the output. The same result through `system_settings_change` | Yes                                                                             |
| 5. Change the pacer back-off                                 | The expected pauses, calculated apart from the function, change with the fixture. The default timing scenario of issue #23 gives the same result.                                                         | Fixed pauses in `qa/pacer-back-off.js:66` and `tests/pgtap/pacer.sql:103-104`                                                                      | Expected pauses that come from the fixture, not from the function                       | Yes                                                                             |

### Self-hosted PostgreSQL and RDS

| Class                | Owner                                                     | Effective time                   | Self-hosted                                                                                          | RDS                                                                                                                 |
| -------------------- | --------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Build                | The build. After a deployment, a login with `deriver_log` | The registration                 | `build/init/9-lineage.sql`, at the first start of the container (`compose.yaml:15-21`, `Dockerfile`) | The same file, by the setup administrator. The handbook and the SOPs give no procedure for the init SQL on RDS      |
| `RUN` and `SCHEDULE` | A login with `writer_setting`, through `make config`      | The next run, or the commit      | The same                                                                                             | The same                                                                                                            |
| `DATABASE`           | The setup administrator                                   | The setup, then each new session | `build/init/1-settings.sql` (`build.js:118-119`)                                                     | The same file. Not checked on a live instance (item `rds-probes`)                                                   |
| `SERVER`             | The image, or the parameter group                         | A start of the server            | `build/postgresql.conf` goes into the sample file (`Dockerfile`), so only a new cluster gets it      | The parameter group, and a restart (handbook, chapter 1). `make config` only reports (`src/config/settings.js:401`) |
| `PROCESS`            | The operator of the program                               | The start of the process         | The same                                                                                             | The same                                                                                                            |

### Resource estimates

The two backlog items hold the estimates, in the form of RFC 0064. No benchmark run is
planned, so they have no resource table. "Capacity baseline" names the one condition that
adds a run.

### Capacity baseline

The item of the hot-path settings waited for a capacity reference of main on the reserved
CPUs. The test: at the defaults, do the rendered definitions add work to a write path?

- **With R1: no.** A successful append runs the same statements. The text of the batch error
  can change. The branch for a subscription (`lineage/0008:133`, `lineage/0153:54`) loses two
  reads.

**Recommendation (Claude Code): the capacity baseline does not block the item any more.**

1. The baseline was there to limit the cost of the lookup. The decision removes the lookup.
2. The item said, before 2026-12-21, that a quick run with a margin of 25 % cannot show a
   cost of 2 %.
3. A comparison of the rendered definitions at the defaults with the definitions at the
   commit before the work starts is stronger evidence. `Done when` of the item
   `hot-path-settings` asks for it.
4. If a definition of a write path gets new work, for example with R2, ADR A09 asks for the
   isolated step first. Only then the reference run applies again.

If the developer keeps the baseline, the item gets `Blocked by:
capacity-and-latency-on-reserved-cpus`, and that item gets the same `Blocks`.

Note (2026-12-23): the item `capacity-and-latency-on-reserved-cpus` is done. If the developer
keeps the baseline, it is `capacity/main-2026-12-23.json` (RFC 0061, "Capacity reference R"),
and no `Blocked by` applies.

### Documents that change with the build

These documents describe the built system. They change with the build, not now (SOP 0014,
rule 6):

- SOP 0016, steps 1, 4 and 6, and SOP 0011, step 2
- the terms "Setting" and "Setting kind" of the ubiquitous language
- ADR A12, the text on `SCHEDULE`
- the handbook

After a deployment, a change of a build setting needs `deriver_log`, not `writer_setting`
(ADR C04, ADR B04). This is the owner of a build setting.

### Decisions of 2026-12-24 (Claude Code)

The developer delegated the open questions of this RFC that need no input of the developer
(session of 2026-12-24: "if there is things you think you can work though without my input?
if so then pls do"). Claude Code decided the points below. The developer did not review them,
and can change each one.

- **Pacer run length:** B1. **Form of the pacer schedule:** (a), integer minutes that divide 60.
  The round sleep, the run length and the schedule can still change with the design of RFC
  0035, "Event-driven pacing (issue #30, 2026-12-22)".
- **Values that the baseline does not place:** each recommendation of "Map of each value".
- **Identifiers, old config files and a key that moves to `build`:** recommendations 1 to 4 of
  "Identity and migration".
- **Render step:** R1. **Upgrade step:** the narrow step, for routines only.
- **Capacity baseline:** it does not block the item. The comparison of the rendered definitions
  is the evidence.

The list below is the state before these decisions.

### Open for the developer (before 2026-12-24)

- the pacer run length ("Pacer run length"), recommendation B1
- the form of the pacer schedule ("Job timing"), recommendation (a)
- the values that the baseline does not place ("Map of each value")
- the identifiers, the old config files and a key that moves to `build` ("Identity and
  migration")
- the render step ("Registration and replay"), recommendation R1
- the upgrade step ("Registration and replay"), recommendation: a narrow step now
- the capacity baseline ("Capacity baseline"), recommendation: no block

## Built: the hot-path build settings (2026-12-25)

Built by Claude Code from the item `hot-path-settings` (issue #27), on the design of "Decisions
of 2026-12-24 (Claude Code)". Claude Code made the decisions below. The developer did not review
them, and can change each one.

| Part                                        | Where                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------- |
| The objects `build` and `runtime`           | `config.schema.json`, `config.default.json`, `src/config/settings.js`           |
| The render step R1                          | `src/config/render.js`, called by `build.js` before it makes the lineage events |
| The placeholders                            | 15 files of `lineage/`                                                          |
| The report of a change that is pending      | `src/config/cli.js`, `make config`                                              |
| The record of the build settings, no secret | `build/config.build.json`, in the new layout                                    |
| Lint                                        | `qa/settings.js`                                                                |
| Tests                                       | `tests/config/build.feature`, `qa/settings.test.js`                             |

| Key                       | Default | Range           | Replaces                           |
| ------------------------- | ------- | --------------- | ---------------------------------- |
| `limits.event_body_bytes` | 1048576 | 1024 to 4194304 | the constant of `event_body_limit` |
| `limits.batch_items`      | 1000    | 1 to 10000      | `1000` in 3 batch entry points     |
| `writes.retry_attempts`   | 3       | 1 to 10         | `attempt >= 3` in 14 entry points  |
| `writes.retry_pause_ms`   | 10      | 1 to 1000       | `0.01 * attempt` in the same 14    |

### Decisions of the build (Claude Code)

- **Two placeholders.** `build_setting ('<key>')` gives the value. `build_setting_seconds
  ('<key>')` gives a value of a key in `_ms` in seconds, because `pg_sleep` takes seconds. The
  build derives `0.01` from `10` one time, so the definitions of the retry do not change. The
  pacer round sleep and the wait poll can use it too.
- **Only a typed literal becomes SQL:** an integer, a boolean, or a value of an enum in the form
  of SOP 0017. The render step refuses each other value, a key that is not in `build`, and a
  placeholder in another form. No function `build_setting` exists in the database, so a
  placeholder that stays also fails there.
- **The kernel has no build setting,** because the build renders only `lineage/`. The lint
  checks it.
- **A build key has no `x-` field.** The object gives its class. Thus a build key cannot be a
  secret. The lint also fails for a build key that no lineage file reads.
- **The old layout is refused,** with the new place of each key in one message. The same applies
  to a key in the wrong object. The message shows no value. The variables do not change.
- **A pending change is read from the definitions of the database,** not from
  `build/config.build.json`. That file tells only what the last build on the machine wrote, and
  each QA target writes it again with the defaults. `make config` compares the body of each
  routine with its lineage file, and reads the literals. Each login can read `pg_proc`. If a
  routine is not the one of the lineage, the report says that it cannot find the value.
- **`src/config/render.js` is in the structure of the capacity cache** (`qa/capacity.js`),
  because it changes the definitions. The text of `seedTemplate` and `aggregatePartitions` did
  not change.
- **The highest body limit is 4 MiB.** Claude Code measured it on 2026-12-25 with PostgreSQL
  18.6 and plv8 3.2.4, in a container with 1 GiB and 1 CPU, one run for each body:
  - A body with one text of 7.9 MiB was appended. A text of 8 MiB, 12 MiB and 15.9 MiB ended the
    server process with signal 11, and PostgreSQL restarted all server processes.
  - The stack limit of the server was 8 MiB (`Max stack size`). So the cause is probably a copy
    of the text on the stack. This is an inference: no stack trace was read.
  - Near 4 MiB, plain text, control characters, quotes, 3-byte characters and four texts were
    appended. The highest peak of the server process was 153 MB.
  - The stack limit on RDS is not known.
  - The risk is older than this work: a structure event can set a higher limit. The handbook
    now has a warning.
- **The highest batch limit is 10000.** A batch of 10000 small events took 11.8 s in the same
  container, and it locks its aggregate for that time. The default batch of 1000 took 1.4 s.

### Definitions at the defaults, compared with the start commit

The start commit is `fd79b95`. Each side is a new database from the `build/init` of its build at
the defaults. The comparison read `pg_get_functiondef`, the owner, the grants and the settings
of 183 routines, and also 137 columns, 117 constraints, 52 indexes, 35 triggers, 3 jobs and 5
settings. **Three routines are different, each in one statement.** All else is equal.

| Routine                                     | At `fd79b95`                                              | Now                                                          |
| ------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| `log_insert_batch_with_retry`               | `RAISE EXCEPTION '... and the limit is 1000', item_count` | `RAISE EXCEPTION '... and the limit is %', item_count, 1000` |
| `log_insert_and_queue_batch_with_retry`     | the same                                                  | the same                                                     |
| `log_insert_and_queue_due_batch_with_retry` | the same                                                  | the same                                                     |

- The statement runs only when a batch is above the limit. The caller gets the same message. So
  no difference adds work to a write path, and no benchmark is necessary ("Capacity baseline").
- The definitions of `event_body_limit` and of the 14 retries are equal, byte for byte.
- The stored text of 6 structure events is different: the three above, and `event_body_limit`,
  `log_insert_with_retry` and `log_insert_and_queue_with_retry`. The difference in the last three
  is only in the comment above `CREATE`, which is not a part of the routine. The comments do not
  give the numbers now.

### Evidence of scenario 1

`tests/config/build.feature` proves scenario 1 of "Evidence". The build runs as a process in a
temporary root, with a copy of `sql/` and `lineage/`, the config of the scenario, and no
`EVENTLOG_` variable of the machine:

- Two builds give the same files with the same text.
- With `limits.batch_items` 3, a database from that build has other definitions only in the
  three batch entry points. Each one appends 3 events and refuses 4 with SQLSTATE 54000.
- With a body limit of 2048 bytes, 2 attempts and a pause of 200 ms, a body of 2048 bytes is
  appended and one of 2049 bytes is refused. An append with a lock timeout makes 2 attempts in
  400 ms or more. With the constant of the old pause it took 27 ms.

`qa/settings.test.js` proves that each key changes only the files that read it (1, 3, 14 and 14
files), and that no constant stays. Each mutation below made a test fail, and was undone:

- a constant in place of the batch limit, the body limit, the attempts or the pause;
- a build whose text changes from run to run;
- the batch limit in one more routine;
- no conversion of the pause to seconds;
- no refusal of the old layout, of an unknown key, or of a placeholder in the kernel;
- a key in both objects with no lint finding;
- a wizard that writes a build key into `runtime`, and `make config` with no report.

### Open after this build

"Built: the remaining settings (2026-12-25)" closes the first two points.

- The item `remaining-settings` moves the other values. It also builds the upgrade step:
  `buildSettingsInDatabase` reads the values that the upgrade must compare. Until then, a
  change after the setup needs a `routine replaced` event for each routine.
- `qa/microbench.js` reads `lineage/0083` as text. When the highest row limit becomes a build
  setting, that step must render the file.
- Each config file of an environment on a machine must move to the new layout.

## Built: the remaining settings (2026-12-25)

Built by Claude Code from the item `remaining-settings` (issue #27), on the design of "Decisions
of 2026-12-24 (Claude Code)". Claude Code made the decisions below. The developer did not review
them, and can change each one.

### Each value and its class

| Value                       | Class   | Key                                    | Default      | Range           | Reason                                                                                     |
| --------------------------- | ------- | -------------------------------------- | ------------ | --------------- | ------------------------------------------------------------------------------------------ |
| Highest row limit of a read | build   | `limits.read_rows`                     | 10000        | 10000 to 100000 | Baseline. The portal asks for 10000 rows, so a lower value fails in the build (scenario 3) |
| Default recovery mode       | build   | `recovery.default_mode` (moved)        | ACK_RECOVERY | the 3 modes     | Baseline                                                                                   |
| Default recovery limit      | build   | `recovery.default_limit` (moved)       | 3            | 1 to 1000       | Baseline. The range of the contract                                                        |
| End of the watcher run      | build   | `connection_watcher.end_second`        | 59           | 1 to 59         | Baseline. A run must end in the minute in which it starts                                  |
| Run-log retention           | build   | `connection_watcher.run_log_seconds`   | 600          | 60 to 86400     | Baseline. One key for each job, because the jobs start at different rates                  |
|                             | build   | `pacer.run_log_seconds`                | 3600         | 60 to 86400     | The same                                                                                   |
|                             | build   | `index_builder.run_log_seconds`        | 60           | 60 to 86400     | The same                                                                                   |
| Pacer back-off              | build   | `pacer.failure_pause_ms`               | 100          | 10 to 1000      | Baseline. The pause after failure n is this value times 2 to the power of n                |
|                             | build   | `pacer.failure_pause_max_ms`           | 10000        | 1000 to 60000   | Baseline. The two ranges meet at 1000, so the limit is never below the base                |
| Schedules in a pacer round  | build   | `pacer.round_schedules`                | 100          | 1 to 1000       | Baseline                                                                                   |
| Interval of a build job     | build   | `index_builder.build_interval_seconds` | 10           | 1 to 59         | Not in the baseline. The decision of 2026-12-24 gives it its own key                       |
| Wait poll of the builder    | build   | `index_builder.wait_poll_ms`           | 2000         | 100 to 60000    | Baseline                                                                                   |
| Interval of the watcher     | runtime | `connection_watcher.interval_ms`       | 1000         | as before       | Baseline, no change. Its owner is the next run                                             |
| Schedule of the builder     | runtime | `index_builder.interval_seconds`       | 10           | as before       | Baseline, no change. Its owner is the projection, which changes the job                    |
| `pg.*` and `portal.*`       | runtime | as before                              | as before    | as before       | Baseline, no change                                                                        |
| Job schedule of the watcher | none    | none                                   | each minute  | none            | An invariant (decision of 2026-12-24): a run ends at a second of its minute                |
| Round sleep of the pacer    | waits   | none                                   | 0.1 s        | none            | "What waits"                                                                               |
| Run length of the pacer     | waits   | `pacer.run_length_seconds`, runtime    | 55           | as before       | "What waits"                                                                               |
| Job schedule of the pacer   | waits   | none                                   | each minute  | none            | "What waits"                                                                               |

The kind `CALL` stays, with no key.

### What waits

**Update (2026-12-29):** the run of the pacer has no end now, so `pacer.run_length_seconds` is removed.
`pacer.failure_log_seconds` is a new build setting, `60`, with the range 1 to 86400: the time between
two warnings for a failure that continues (RFC 0035, "A run with no end").

**Each value that waited has its class now** (Claude Code, 2026-12-29):

| Value          | Class | Key                  | Default  | Range      | Reason                                                                 |
| -------------- | ----- | -------------------- | -------- | ---------- | ---------------------------------------------------------------------- |
| Shortest sleep | build | `pacer.sleep_min_ms` | 10       | 1 to 50    | Baseline                                                               |
| Longest sleep  | build | `pacer.sleep_max_ms` | 100      | 50 to 1000 | Baseline. The two ranges meet at 50, so the shortest is never above it |
| Run length     | none  | none                 | no end   | none       | A run has no end (RFC 0035)                                            |
| Job schedule   | none  | none                 | 1 second | none       | The shortest interval of pg_cron. It only starts a new run             |

### Decisions of the remaining settings (Claude Code)

- **The column defaults of `consumer_groups` stay.** This is different from "Registration and
  replay" and from the note of the item, which say that they go. `seedTemplate` of
  `qa/capacity.js` inserts subscriptions without the two columns, and a change of its text makes
  the capacity reference unusable. No event reaches the defaults: the append and the projection
  always give both columns. A comment in `lineage/0009` says it.
- **The projection `on_consumer_group_subscription_registered` uses the build settings** for an
  event with no mode or limit. The append writes both values into each new event, so this applies
  only to an old event. The definition is itself an event, so a replay gives the same row.
- **The entry point refuses a key that the database does not hold,** with SQLSTATE 22023. The
  build writes the list of keys into `system_settings_change` (the placeholder
  `runtime_setting_keys ()`). A database of an earlier release keeps the contract of a moved
  key, so without this check a change would succeed and have no effect.
- **The portal shows at most 9999 consumers.** It asks for one more, and shows a message when the
  list is cut. Before, it cut a list of more than 10000 consumers with no message.
- **`make config` tells applied changes from pending changes:** "applied N runtime settings", and
  "pending until make upgrade" for each build setting that is different.

### The upgrade step

`make upgrade ENV=<env>` runs `src/config/cli.js upgrade`. `src/config/upgrade.js` makes the plan
from data only, so a test of the plan needs no database.

1. The login needs `deriver_log`, `reader_aggregate` and `writer_setting`. It reads the structure
   events and the settings through the entry points only, and `pg_proc`.
2. One transaction takes an advisory lock, so two upgrades follow each other.
3. The plan computes the last definition of each object from the structure events, and compares it
   with the lineage of the build. The comparison ignores what PostgreSQL does not keep: a comment
   outside the body, spaces outside the body, and `OR REPLACE`.
4. Each reason to stop comes before the first append. The message gives all of them together:
   - a build value of the database is different, and only `config.default.json` gives the new
     one. So a config that does not know the value of the operator cannot replace it;
   - a build value of the database is not known, and only `config.default.json` gives the new one.
     The message gives each such key and its default. The operator sets the key in the config or
     in its variable to confirm the value. Then the step goes on, and prints a note;
   - a routine of the database reads a moved key at run time, and its stored value is different
     from the build ("Identity and migration", recommendation 4). The message gives both values.
     After the upgrade no routine reads the key, so the old value does not stop a later change;
   - an object of the lineage is missing, or a table, an index, a trigger or a job is different;
   - a routine needs a grant that it does not have, or the database does not hold a runtime
     setting.
5. The step appends one event `routine replaced` for each routine that is different, in the order
   of the lineage. When nothing is different, it appends nothing.

It never touches a runtime value, a job, a subscription or an object that only the database has.
A run of the pacer or of the watcher that already started keeps its old definition until its end,
at most about one minute.

**Limits of the step:**

- It does not compare the kernel (`sql/`), or a contract whose range changed. RFC 0030 has the open
  design for these, and for new objects.
- A value is not known when the line that holds it changed in each routine that reads the key.
  Then the step stops, until the config sets the key (review of 2026-12-25). It cannot tell such a
  value from a key that is new in the release. The definitions show only text: a constant of an
  earlier release and a build value whose line changed look the same, and no event records the
  build values. So the step stops for a new key too.
- When one routine gives the value and another does not, the known value counts, because one build
  writes the same value into each routine.
- The step does not check that a value in the config is the one of the earlier release. The operator
  confirms it.

### Definitions at the defaults, compared with `c3b3d30`

The start commit is `c3b3d30`. Each side is a new database from the `build/init` of its build at the
defaults. The comparison read `pg_get_functiondef`, the owner and the grants of each routine in
`public`, and the columns, the column defaults, the indexes, the triggers and the jobs. **15
routines are different.** All else is equal.

| Routine                    | Difference                                                                                                                                                               | When it runs                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| the 8 list reads (below)   | The `RAISE` of the row limit gets `10000` as an argument. The message is the same                                                                                        | Only when a read is refused                 |
| `log_insert_with_retry`    | `'recovery_mode', 'ACK_RECOVERY', 'recovery_limit', 3` in place of two calls of `system_setting_value`, and a comment                                                    | Only for a registration of a subscription   |
| `log_insert_checked`       | the same                                                                                                                                                                 | the same                                    |
| `consumer_group_recovery`  | `'ACK_RECOVERY'` and `3` in place of two calls of `system_setting_value`                                                                                                 | At the closure of a connection              |
| `concurrent_indexes_build` | `60 * INTERVAL '1 second'` in place of `INTERVAL '1 minute'`, `pg_catalog.format('%s seconds', 10)` in place of `'10 seconds'`, and two comments. `pg_sleep(2)` is equal | One time in a run of the index builder      |
| `connections_watch`        | `59 * INTERVAL '1 second'` in place of `INTERVAL '59 seconds'`, `600 * INTERVAL '1 second'` in place of `INTERVAL '10 minutes'`                                          | One time in a run of the connection watcher |
| `consumer_queues_pace`     | `3600 * INTERVAL '1 second'` in place of `INTERVAL '1 hour'`, and two comments                                                                                           | One time in a run of the pacer              |
| `system_settings_change`   | The new check of the key: one comparison with an array of 3 texts                                                                                                        | At a change of a runtime setting            |

The 8 list reads are `aggregate_read_events`, `aggregate_read_roots`,
`consumer_queue_read_consumers`, `consumer_queue_read_dead_letters`,
`consumer_queue_read_expired`, `consumer_queue_read_ongoing`, `consumer_queue_read_unassigned` and
`consumer_queue_read_unconfirmed`.

- **No difference adds work to an append, a publication or a finalization.** The two append routines
  lose two table lookups in the branch for a subscription. Thus no benchmark is necessary
  ("Capacity baseline"). `system_settings_change` appends an event too, and gets one comparison. It
  is not on the write path of a client.
- `on_consumer_group_subscription_registered` and `consumer_queues_pace_pause` read a build setting
  now, and their definitions are equal, byte for byte.

### Evidence of scenarios 2 to 5

| Scenario                    | Result | Proof                                                                                                                                                                                                                                                                                     |
| --------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2. Upgrade, apply, replay   | passes | `tests/config/upgrade.feature`. After an upgrade each routine has the definition, the owner and the grants of a new database of the same config. The runtime values, the job and the subscriptions stay. A second upgrade appends no event. The replay runs with a kernel of the defaults |
| 3. A low highest row limit  | passes | `tests/config/build.feature`: 9999 fails in the build. `qa/settings.test.js`: no default of a read and no request of the portal is above the lowest value of the key                                                                                                                      |
| 4. A pair that is not valid | passes | `tests/config/config.feature`: through the CLI and through the entry point, the valid value of the pair is not applied. The output tells applied from pending                                                                                                                             |
| 5. Another pacer back-off   | passes | `tests/config/build.feature`: the expected pauses are written in the scenario. The default timing (`qa/pacer-back-off.js`, `qa/pacer-failing-schedule.js`) did not change                                                                                                                 |

**An upgrade of a database of the start commit.** Not a test, because a test has no old release:
Claude Code ran it by hand on 2026-12-25. The operator of the old database set
`recovery.default_limit` to 7.

1. An upgrade with the defaults, which set no key, stopped with exit 1. It gave the 5 former
   constants whose lines changed: `connection_watcher.end_second`, the three `run_log_seconds` and
   `index_builder.build_interval_seconds`. It also gave the values 7 and 3 of the moved key. No
   definition changed. Without the change of the operator, it gave only the 5 keys.
2. With the 5 keys at their defaults in variables, it still stopped for the moved key. With
   `EVENTLOG_RECOVERY_DEFAULT_LIMIT=7` too, the upgrade replaced 16 routines, and a group with no
   match had the limit 7.
3. An upgrade with 3 replaced 4 routines. Then each definition, owner, grant, column, index, trigger
   and job was equal to a new database, and each routine had its old OID.
4. A second database of the start commit, with no change of an operator and the 5 keys at their
   defaults, got 15 `routine replaced` events. Then it was equal to a new database. The next
   upgrade with no config found nothing to change.
5. A change of `recovery.default_limit` with `system_settings_change_with_retry` failed with 22023.

**Mutations.** Each one made the named test fail, and was undone:

- no stop for a value that the config does not set, no stop for a moved key, an upgrade that
  replaces each routine, and an upgrade that writes the default of a runtime setting
  (`tests/config/upgrade.feature`; the first three also in `qa/settings.test.js`);
- no stop for a value that is not known (`tests/config/upgrade.feature`, `qa/settings.test.js`);
- no stop for a changed table or job, no stop for a missing grant, a comparison that counts the
  outer comments, and no value from a routine of another release (`qa/settings.test.js`);
- a lowest value of 1 for `limits.read_rows`, and a portal that asks for one row too many
  (`qa/settings.test.js`; the first also in `tests/config/build.feature`);
- a constant in the pacer round, in the limit of the back-off and in one list read
  (`qa/settings.test.js`; the last two also in `tests/config/build.feature`);
- a schema that accepts a run length of 60, and an output that does not tell applied from pending
  (`tests/config/config.feature`);
- no check of the key in `system_settings_change`, and another fallback mode
  (`tests/pgtap/system-settings.sql`).

**Not verified:**

- The message of the portal for a cut list of consumers has no test, because it needs 10000 open
  connections.
- No test shows the effect at run time of the end second, the three retentions, the schedules in a
  round, the interval of a build job or the wait poll. `qa/settings.test.js` proves only that the
  build writes each one into its routine.
- The upgrade did not run on RDS, or while clients wrote events.

## Decision

The developer answered all questions (2026-12-09). The first version is built. It is
checked when `make check` runs. The benchmarks ran on 2026-12-11.

On 2026-12-21 the developer decided that each policy value is central, as a build setting by
default or as a runtime setting, with the baseline of "Build settings and runtime settings
(2026-12-21)" (issue #22). The hot-path values become build settings, with no lookup in a
call. "Decisions of 2026-12-24 (Claude Code)" gives the design of the build.
The hot-path values are built ("Built: the hot-path build settings (2026-12-25)"), and so are
the other values and the upgrade step ("Built: the remaining settings (2026-12-25)"). The
values of the pacer that waited have their class since 2026-12-29 ("What waits").
