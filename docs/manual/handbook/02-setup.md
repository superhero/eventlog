# Setup

This chapter tells you how the setup creates the system, how to check the setup and how to
change the structure later.

The setup has two parts, in this order: the kernel, then the lineage.

> [!WARNING]
> The kernel does not run in one transaction. If the kernel fails, start again with a new
> empty event database. The roles of the system belong to the whole instance. Thus drop the
> event database first, then the roles of the system, or use a new instance.

The setup administrator runs the setup once, on the empty event database. Only the first
part of the kernel runs with the rights of the setup administrator. Then the setup switches
to the log owner, which creates the rest of the kernel and the lineage.

## The kernel

The kernel is the bootstrap of the database. It holds:

- **What must exist before the first event can be stored and validated.** For example,
  the log, the contracts and the validation.
- **What the structure events do not support.** The extensions, the schema of the
  validators, the permission roles, the log owner, the access to the schemas, the
  function that returns the start time of each connection, and the connection settings.
  The setup administrator creates these in the first part of the kernel.
- **The validation libraries.** Ajv for JSON Schema and avro-js for Avro, as plv8 code.

### The log

The log is the table that holds all events. Each event has these fields:

- **Event ID:** a `NUMERIC` with an integer from a sequence. It gives the order of the
  events. As text, it has one form: digits with no sign, no exponent and no leading zero.
  Each body and each notification gives it as a JSON string.
- **Aggregate:** the named kind of entity that the event is about, for example `order`.
- **Root:** the ID of the entity that the event is about, for example `123`.
- **Event:** what happened, for example `placed`.
- **Version:** the version of the contract of the event.
- **Body:** the data of the event, as JSON.
- **Session user:** the role of the session that appended the event.
- **Connection:** the database connection that appended the event. It is empty for the
  first events of the setup and for `connection registered` events.
- **Recorded time:** the time of the append, after the lock of the append. The reads and the
  projections take the time of an event from it.

The log references the table of database connections, so that table is also in the
kernel. A structure event cannot add the reference later, because it cannot change the
log.

Clients append only through the entry points. An entry point is a function or a procedure
that a client can call. No entry point changes or deletes an event.

### Contracts

A contract is the agreed form of the events of one aggregate, event and version.

- **Versions:** major.minor, for example `1.0`.
  - A change is minor when each event that the new version accepts is also valid in the
    old version.
  - Otherwise the change is major.
  - The registration states the change. The system does not check it.
- **Names:** the aggregate and the event are words of lowercase letters, digits, `_` and
  `-`, with single spaces.
- **Changes:** a contract never changes. A change is a new version.

Chapter 3, "Write events", tells how to register a contract.

### Validation

Each event is validated against its contract before the log stores it.

- **Formats:** JSON Schema by default. Avro as an alternative.
- **Validators:** each contract becomes a plv8 function when the contract is registered.
  - A schema that does not compile is rejected.
  - For JSON Schema, Ajv compiles the validator once, at the registration.
  - For Avro, each session compiles the schema at its first use.
  - Each session keeps the validators that it used.
- **Rejected events:** an event with no contract, or that does not match its contract, is
  not stored.

### Structure events

A structure event changes the structure of the database.

- **Aggregate:** `system derived behavior`.
- **Root:** the name of the object.
- **Change:** each structure event does one of these:
  - It creates or drops one table, index, function, procedure or trigger.
  - It creates or removes one pg_cron job.
  - It replaces one routine. A routine is a function or a procedure.
- **Body:** the object name and one SQL statement.
  - For a routine, the body can also give the roles that can run the routine.

When a structure event is appended:

1. The statement runs with the rights of the log owner, in the transaction of the append.
   This is also true in a replay of the log. The statement cannot change to another role.
2. The system checks the result. The append fails in these conditions:
   - The statement did not create, drop or replace exactly the named object.
   - A routine gets a name that another routine has.
   - A replacement does not change the definition of the routine.
3. Only the log owner can run a new routine, unless the structure event grants it to a
   role.
   A replaced routine keeps its grants.
4. A routine that runs with the rights of the log owner gets a fixed `search_path` and
   `jit = off`.
   - The `search_path` is the list of schemas where PostgreSQL looks for a name.
   - Thus the session of a caller cannot change which objects the routine uses.

### Permission roles and access

The kernel creates fourteen permission roles. A permission role cannot log in:

- **`writer_log`:** append events. The consumer groups do not get these events.
- **`publisher_log`:** publish events. An event publication appends the event and makes a
  queued event for each consumer group that subscribes to it.
  - Without an event publication, a caller with `publisher_log` can append only to a
    system aggregate. The name of a system aggregate starts with the word `system`.
- **`reader_log`:** read one event by its event ID.
- **`reader_consumer_queue`:** read the queued events of the consumer groups, and the
  online consumers.
- **`reader_structure`:** read the contracts, the subscriptions, the consumer group paces
  and the backpressure limits.
- **`reader_aggregate`:** read the roots of an aggregate, and the events of one root.
- **`reader_statistics`:** read the statistics of the log and the queues, for example the
  events of each day.
- **`deriver_log`:** append structure events.
- **`indexer_log`:** request a concurrent index build. Give it only to an operator that you trust
  as the log owner: the error of a failed index expression can show a stored value.
- **`pacer_consumer_group`:** set or remove a consumer group pace, together with
  `writer_log`, `publisher_log` or `deriver_log`. The consumer group pace limits how many
  event assignments the consumer group gets in a time range.
- **`limiter_consumer_group`:** set or remove the backpressure limits of a consumer group,
  together with `writer_log`, `publisher_log` or `deriver_log`. The backpressure limits tell
  how many queued events the consumers can hold at the same time.
- **`writer_profile`:** save and read the own profile: the name, the title and the email
  of the login, for the admin portal (RFC 0051). The profiles are private: no other login
  reads them.
- **`writer_setting`:** change and read the settings that the database holds, with
  `make config` (RFC 0058). `make upgrade` needs it too, together with `deriver_log` and
  `reader_aggregate`.
- **`scheduler_log`:** register and remove publication schedules, together with
  `publisher_log`. A publication schedule publishes an event at a set time, and again
  after each schedule run interval.

Rules for the access:

- `writer_log`, `publisher_log` and `deriver_log` can register and remove contracts and
  subscriptions.
- Only `writer_log` and `publisher_log` can use the consumer entry points.
- The kernel removes the access of `PUBLIC` to all routines, to the schema of the
  validators and to the schema `cron`. `PUBLIC` is the group that includes all roles.
- No permission role has access to a table. A permission role gives access only to entry
  points.
- The system creates no role that a client can log in as. The users and their
  authentication are outside the system. A user gets access through the permission
  roles.

### The log owner

The kernel creates the log owner, the role `owner_log`. The log owner is not a permission
role. It owns each object of the system, except the schema `log_administrator` and its
function. These and the extensions belong to the setup administrator. The entry points,
the structure events and the pg_cron jobs run with the rights of the log owner.

- **Rights:** the log owner has no rights outside the event database.
  - The log owner is not a superuser. It cannot create roles, databases, schemas or
    extensions.
  - Thus a structure event cannot get more rights than the log owner has.
- **Connections:** the system reads the start time of each connection, to identify the
  connection and to find the closed connections.
  - The log owner cannot read the activity of other sessions.
  - A function of the setup administrator returns only the process ID and the start time
    of each connection to the event database. It also returns them for the server
    processes without a database, for example the checkpointer.
  - Only the log owner can call the function. The log owner cannot change it.
- **Login:** no client can log in as the log owner.
  - The connection limit of the log owner is 0, and its login expired.
  - The role has the right to log in only for pg_cron. pg_cron runs each pg_cron job as
    the role that scheduled it, in a background worker.
- **Members:** the setup administrator is the only member of the log owner.
  - The setup administrator can switch to the log owner with `SET ROLE owner_log;`.
    Without this switch, it does not get the rights of the log owner.
  - If a setup administrator that is not a superuser gets the rights of the log owner
    without the switch, the setup stops.
  - The system does not support a grant of the log owner to another role, because a
    structure event runs with the rights of the log owner.
- **After the setup:** the system does not support a connection of the setup
  administrator to the event database.
  - A structure event can create a trigger, a row security policy or a function in the
    schema `public`. This object can run with the rights of the role that connects.
  - The setup administrator still creates logins and grants roles. Roles belong to the
    whole instance, so it does this from another database.

### Connection settings

The kernel sets TCP keepalives and `tcp_user_timeout` on the database. A TCP keepalive is
a probe on an idle connection. `tcp_user_timeout` limits the time that sent data waits for
an acknowledgment. These settings end the server process of a client on a failed host.
Thus the consumers of that client go offline.

- **`tcp_keepalives_idle`:** `30` seconds.
- **`tcp_keepalives_interval`:** `10` seconds.
- **`tcp_keepalives_count`:** `3`.
- **`tcp_user_timeout`:** `60000` milliseconds.

These values are defaults: the settings `pg.tcp_keepalives_idle`,
`pg.tcp_keepalives_interval`, `pg.tcp_keepalives_count` and `pg.tcp_user_timeout` give them
to the setup (RFC 0058). To change them for a network after the setup, use
`ALTER DATABASE` or `ALTER ROLE`.

### The system contracts

The kernel ends with the first events:

1. The setup inserts events directly into the log, with the rights of the log owner. These
   events register the contracts of the five system aggregates: `system contract`,
   `system connection`, `system consumer coordination`, `system derived behavior` and
   `system login`.
   - The append entry points do not exist yet.
   - The session user of these events is the setup administrator.
   - The first event registers its own contract. Thus the database checks that each event
     has a contract only at the commit.
2. The system validates each of these events against its contract.
3. From this point, the system validates each new event, also the lineage events.

## The lineage

The lineage is the sequence of structure events after the kernel. It creates the rest of
the system.

- The system validates each lineage event and runs its statement, in the same way as for
  each later structure event.
- The setup inserts the lineage events directly, with the rights of the log owner, because
  lineage events create the append entry points.
- The session user of the lineage events is the setup administrator.

### Build settings

A build setting is a value that the build writes into the definitions of the lineage. No call
reads it. The object `build` of the config holds the build settings, and the object `runtime`
holds each other setting:

- **`limits.event_body_bytes`:** the largest event body, `1048576` bytes. The range is 1024 to
  4194304.
- **`limits.batch_items`:** the largest number of events in a batch, `1000`. The range is 1 to
  10000.
- **`limits.read_rows`:** the highest row limit of a list read, `10000`. The range is 10000 to
  100000. A lower value is not possible, because the admin portal asks for 10000 rows.
- **`writes.retry_attempts`:** the number of attempts of a write, `3`. The range is 1 to 10.
- **`writes.retry_pause_ms`:** the base of the pause between two attempts, `10` milliseconds.
  The range is 1 to 1000. The pause before attempt n is n times this value.
- **`recovery.default_mode`** and **`recovery.default_limit`:** the recovery mode and the
  recovery limit of a subscription that gives none, `ACK_RECOVERY` and `3` (see chapter 5,
  "Consume events"). The limit is 1 to 1000. A change does not change the subscriptions that
  are registered.
- **`connection_watcher.end_second`:** the second of the minute at which a run of the
  connection watcher ends, `59`. The range is 1 to 59.
- **`pacer.failure_pause_ms`** and **`pacer.failure_pause_max_ms`:** the pause of the pacer
  after failure n is the first value times 2 to the power of n, and at most the second value.
  They are `100` and `10000` milliseconds, so the pauses are 0.2 s, 0.4 s and so on, up to 10 s.
  The ranges are 10 to 1000 and 1000 to 60000.
- **`pacer.failure_log_seconds`:** the time between two warnings for the same failure that
  continues, `60` seconds. The range is 1 to 86400.
- **`pacer.round_schedules`:** the largest number of schedule runs in a pacer round, `100`. The
  range is 1 to 1000.
- **`pacer.sleep_min_ms`** and **`pacer.sleep_max_ms`:** the shortest and the longest sleep of the
  pacer after a pacer round that did nothing, `10` and `100` milliseconds. The ranges are 1 to 50 and
  50 to 1000. An event that is published during the sleep, and is due at once, can wait for the
  longest sleep.
- **`index_builder.build_interval_seconds`:** the time between two tries of an index build, `10`
  seconds. The range is 1 to 59.
- **`index_builder.wait_poll_ms`:** the time between two checks while the index builder waits
  for a build, `2000` milliseconds. The range is 100 to 60000.
- **`connection_watcher.run_log_seconds`**, **`pacer.run_log_seconds`** and
  **`index_builder.run_log_seconds`:** the time that pg_cron keeps the records of the job runs,
  `600`, `3600` and `60` seconds. The range is 60 to 86400.

To change a build setting before the setup:

1. Set the value in the config file of the environment, for example in `config.staging.json`:

   ```json
   { "build": { "limits": { "batch_items": 500 } } }
   ```

   You can also set its variable, for example `EVENTLOG_LIMITS_BATCH_ITEMS`.
2. Build with `make all ENV=staging`.
3. Run the setup on a new event database.

After the setup, `make config` does not change a build setting. It reports each build setting
whose value in the database is different from the config.

### Change a build setting after the setup

`make upgrade` replaces each routine of the event database whose definition is different from
the build:

1. Create a login with `deriver_log`, `reader_aggregate` and `writer_setting`. Set `pg.login`
   or `pg.url` in the config to this login. The environment `local` uses the login of the local
   setup.
2. Set each build setting that must not have its default in the config of the environment. Set
   also the values that you do not change.
3. Run `make upgrade ENV=staging`.

The upgrade appends one structure event `routine replaced` for each routine, all in one
transaction. It does not change the stored events, the subscriptions, the jobs or the runtime
settings. A second upgrade with the same config appends nothing.

The upgrade stops, and changes nothing, in these conditions:

- **The config does not set a value of the database.** The event database has a build value that
  is not the default, and the config does not set the key. The message gives the value.
- **The value of the event database is not known.** The routines are of an earlier release, and
  their text does not give the value, for example because it was a constant. The message gives
  each such key and its default. To confirm a value, set the key in the config, also when you want
  the default. Compare it with the earlier release first.
- **A runtime setting is a build setting now.** The event database has a value from an earlier
  release, for example of `recovery.default_mode`, and the build has another value. Set the
  value of the event database in the object `build`, then upgrade.
- **The change is not only in routines.** For example, the release has a new table or a changed
  index.

> [!WARNING]
> The upgrade compares only the lineage. It does not find a change of the kernel.

> [!NOTE]
> The build and `make config` refuse a config file with the sections at the top level, for
> example `pg` without `runtime`. The message gives the new place of each key.

### Order and failure

- The lineage events run in a fixed order, in one transaction.
- If one lineage event fails, the whole lineage rolls back. The kernel stays.

### What the lineage creates

- **Write events:** the append entry points, the body limit, the retries and the record of
  each database connection.
- **Read from projections:** the read entry points, for one event and for the queued
  events of the consumer groups.
- **Consume events:** consumer groups, subscriptions, consumers, the states of a queued
  event, notifications, consumer group paces and dead letters.
- **Scheduled events:** queued events with an assignment due time, expired queued
  events and publication schedules.
- **The pacer:** the pg_cron job that makes the schedule runs and expires queued events.
  It also makes the event assignments that wait for an assignment due time or a consumer
  group pace.
- **Indexes:** the index build requests, and the index builder.

## Check the setup

To check the setup, connect to the event database with a client login. Do not use the
setup administrator (see "The log owner"). Each statement reads only the catalogs of
PostgreSQL, which each login can read. Run each statement:

- ```sql
  SELECT pg_catalog.pg_get_userbyid(relowner)
  FROM pg_catalog.pg_class
  WHERE oid = 'public.log'::regclass;
  ```
  - The result is `owner_log`.
- ```sql
  SELECT pg_catalog.has_function_privilege('reader_log', 'public.event_read(numeric)',
    'EXECUTE');
  ```
  - The result is true.
- ```sql
  SELECT pg_catalog.count(*)
  FROM pg_catalog.pg_roles
  WHERE NOT rolcanlogin
    AND rolname IN ('writer_log', 'publisher_log', 'reader_log', 'reader_consumer_queue',
      'reader_aggregate', 'reader_statistics', 'reader_structure', 'deriver_log',
      'indexer_log', 'limiter_consumer_group', 'pacer_consumer_group', 'scheduler_log',
      'writer_profile', 'writer_setting');
  ```
  - The result is `14`.
- ```sql
  SELECT pg_catalog.has_function_privilege('owner_log', p.oid, 'EXECUTE')
  FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'log_administrator'
    AND p.proname = 'connection_starts';
  ```
  - The result is one row, with true.
  - The statement finds the function in the catalogs. A client login cannot use the
    schema `log_administrator`, so the name of the function as text fails.
- `SELECT pg_catalog.pg_has_role('owner_log', 'pg_read_all_stats', 'USAGE');`
  - The result is false.

## Change the structure

### Structure events after the setup

After the setup, a caller with `deriver_log` changes the structure with a new structure
event. Only this permission role can append a structure event, because its statement runs
with the rights of the log owner.

> [!WARNING]
> A `table dropped` event deletes the rows of the table.

> [!WARNING]
> The system does not stop a structure event that replaces or drops a kernel routine or
> trigger.

- No structure event alters a table. To change a table, drop it and create it again.
- A statement that cannot run in a transaction cannot be a structure event.

### Indexes on tables with data

An `index created` event builds the index in the transaction of the append. Writes to the
table wait until the commit. For a table with data, request a concurrent index build
instead. A concurrent index build lets writes to the table continue while the index is
built.

1. A caller requests the build with the entry point
   `concurrent_indexes_schedule_with_retry`.
   - Role: `indexer_log`.
   - Parameters: the name of the index, then the action, then one statement.
   - Result: the last parameter returns the event ID of the index build request, so the
     caller gives `NULL` for it.
   - The name of the index has lowercase letters, digits and `_`. It does not start with
     a digit.
   - The action is `create` or `drop`.
   - For `create`, the statement is
     `CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS <name> ON ...`.
   - For `drop`, the statement is `DROP INDEX CONCURRENTLY IF EXISTS <name>`.
   - An index build request with another statement fails.
   - ```sql
     CALL concurrent_indexes_schedule_with_retry('orders_placed', 'create',
       'CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_placed ON orders (placed)', NULL);
     ```
2. The index builder is a pg_cron job. It runs the builds one at a time, in the order of
   the index build requests.
3. The index builder records the result as an event: `concurrent index succeeded` or
   `concurrent index failed`.

A failed build can leave an index that is not valid. PostgreSQL does not use such an
index. To remove the index, request a build with the action `drop`.

## System events

This chapter has sixteen system events. Each of them has the aggregate
`system derived behavior`.

A caller with `deriver_log` appends the structure events:

- `table created` and `table dropped`.
- `index created` and `index dropped`.
- `function created` and `function dropped`.
- `procedure created` and `procedure dropped`.
- `trigger created` and `trigger dropped`.
- `routine replaced`.
- `job scheduled` and `job unscheduled`, which create and remove a pg_cron job.

A concurrent index build has three events of its own. `log_insert_with_retry`, the append
entry point for structure events, rejects them:

- `concurrent index scheduled`: the entry point `concurrent_indexes_schedule_with_retry`
  appends it. It is the index build request.
- `concurrent index succeeded` and `concurrent index failed`: the index builder appends
  one of them for each index build request.

Chapter 3, "Write events", tells how to append an event.
