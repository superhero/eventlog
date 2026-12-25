As the operator of an event log, I want the memory of a long database session to stay bounded,
so that a writer or a consumer session that runs for days does not reach the memory limit.

plv8 keeps about 32 bytes in the server process for each execution of a statement, for each
plv8 routine that the statement calls: a procedure (`CALL`), a function (`SELECT` or `PERFORM`)
or a trigger function. More rows in one statement add nothing. The memory is in no PostgreSQL
memory context. It stays until the session ends or until `plv8_reset ()`. The measured range
is 29.4 to 32.7 bytes, in plv8 3.2.4 and 3.2.5, from a plv8 or a plpgsql caller, also for an
empty plv8 routine. An append by `log_insert_with_retry` keeps 64.6 bytes. These measurements
are from probes in temporary containers, not from a real session (RFC 0072, "Cause of the OOM
kill").

Each execution of a prepared statement with arguments from plv8 also holds memory until the
plv8 caller returns: about 1.2 kB with 4 arguments (text, text, text and jsonb). This memory
is not part of the growth of a session.

The plv8 procedures of the product:

- `contract_validate` (`sql/5-procedure.sql`). The trigger function `contract_validate_trigger`
  (plpgsql, `sql/5-procedure.sql`) calls it once for each insert into `log`.
  `on_schedule_registered` (`lineage/0134-on-schedule-registered.sql`) also calls it.
- `connections_record` (`lineage/0065-connections-record.sql`). The trigger function
  `on_event_appended` (`lineage/0066-on-event-appended.sql`) calls it for an insert with no
  `connection_id`. Each entry point with retry of a consumer calls it once: confirm, register,
  unregister and the dead letter handling. The index builder and the SDK (once for each
  connection, `src/sdk/routines.ts`, through `connections_identify`) also call it.
- `contract_load_ajv` and `contract_load_avro` (`sql/4-triggers.sql`). They run once for each
  session, when the caches of the session are empty, so they give no growth.

Only `contract_validate` and `connections_record` run for each operation, so only these 2
give growth. The plv8 trigger functions `contract_validator_create` and
`contract_validator_delete` run only when a contract is registered or removed. The validator
functions are called by a cached function reference, not by a statement.

Expected growth of one session, calculated at 32 bytes for each plv8 routine of each
statement (the plv8 calls are counted with `pg_stat_xact_user_functions`):

| Session operation                                        | plv8 calls | At 10/s     | At 100/s     |
| -------------------------------------------------------- | ---------- | ----------- | ------------ |
| Append, `log_insert_with_retry`                          | 2          | 55 MB/day   | 553 MB/day   |
| Publish, `log_insert_and_queue_with_retry`, 1 group      | 4          | 111 MB/day  | 1,106 MB/day |
| Confirm, `consumers_confirm_with_retry`, no waiting work | 2          | 55 MB/day   | 553 MB/day   |
| Confirm, with waiting work                               | 4          | 111 MB/day  | 1,106 MB/day |
| Pacer (a new pg_cron worker each minute)                 | 2 or more  | none (ends) | none (ends)  |

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Cause of the OOM kill"
- **Next step:** Measure `RssAnon` of a real writer session and a real consumer session over
  1,000,000 operations, with the SDK, and compare with 32 bytes for each plv8 call. Then select
  an option:
  - A limit of the session lifetime in the pool.
  - `SELECT plv8_reset ()` at an interval. It frees the memory for reuse (`DISCARD ALL` does
    not). Its cost: it clears the caches of plv8 in the session (the validators and the
    connection ID), so the next operations load them again. `writer_log` and `publisher_log`
    can execute it: the extension grants `EXECUTE` to `PUBLIC`.
  - An upstream report to plv8 with the smallest case (an empty plv8 procedure called in a
    loop).
- **Done when:** the RFC gives the measured growth of each session for each operation, and the
  chosen option keeps the memory of each session below a stated limit, or the developer accepts
  the growth with its record.
- **Estimate:**
  - Process time: unknown: the rate of the appends of one session is not measured.
    `make check`: about 25 minutes with 2 times `make lint` (RFC 0072, "Record of the item"),
    1 run.
  - AI work: 100k to 250k tokens.

| Resource | Configured limit       | Expected peak             | Observed use |
| -------- | ---------------------- | ------------------------- | ------------ |
| CPU      | none (workstation)     | 2 CPUs                    | unknown      |
| RAM      | 1 GiB for the database | about 100 MB of growth    | unknown      |
| Storage  | none                   | about 1 GB of events      | unknown      |
| Time     | none                   | 30 minutes                | unknown      |
| I/O      | none                   | one flush for each commit | unknown      |
