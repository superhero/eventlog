As the operator of an event log, I want the memory of a long database session to stay bounded,
so that a writer or a consumer session that runs for days does not reach the memory limit.

Each `CALL` of a plv8 procedure keeps about 30 bytes in the server process until the process
ends: 29.4 to 32.5 bytes for each `CALL`, in plv8 3.2.4 and 3.2.5, from a plv8 or a plpgsql
caller, also for an empty plv8 procedure. The memory is in no PostgreSQL memory context and not
in the V8 heap. A `CALL` from plv8 also keeps about 1.2 kB until the calling function returns.
These measurements were made on the workstation, not with a real session.

The plv8 procedures of the product are `contract_validate` (`sql/5-procedure.sql`) and
`connections_identify` (`lineage/0065-connections-identify.sql`). The calls:

- Each insert into `log` calls `contract_validate` once (the trigger `contract_validate`, a
  plpgsql function in `sql/5-procedure.sql`).
- An insert with no `connection_id` also calls `connections_identify` (the trigger function
  `on_event_appended`, `lineage/0066-on-event-appended.sql`).
- Each entry point with retry of a consumer calls `connections_identify` once: confirm
  (`lineage/0061-consumers-confirm-with-retry.sql`), register, unregister, the dead letter
  handling and the index builder. The SDK calls it once for each connection
  (`src/sdk/routines.ts`).

Expected growth of one session, calculated at 30 bytes for each `CALL`:

| Session                                   | `CALL`s for each operation | At 10/s     | At 100/s    |
| ----------------------------------------- | -------------------------- | ----------- | ----------- |
| Writer, one append                        | 2                          | 52 MB/day   | 518 MB/day  |
| Consumer, one confirm (its event appends) | 2                          | 52 MB/day   | 518 MB/day  |
| Pacer (a new pg_cron worker each minute)  | 2 for each event it writes | none (ends) | none (ends) |

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Cause of the OOM kill"
- **Next step:** Measure `RssAnon` of a real writer session and a real consumer session over
  1,000,000 operations, with the SDK, and compare with 30 bytes for each `CALL`. Then select an
  option: a limit of the session lifetime in the pool, an upstream report to plv8 with the
  smallest case (an empty plv8 procedure called in a loop), or both.
- **Done when:** the RFC gives the measured growth of each session for each operation, and the
  chosen option keeps the memory of each session below a stated limit, or the developer accepts
  the growth with its record.
- **Estimate:**
  - Process time: unknown: the rate of the appends of one session is not measured.
    `make check`: about 16 minutes (RFC 0072), 1 run.
  - AI work: 100k to 250k tokens.

| Resource | Configured limit       | Expected peak             | Observed use |
| -------- | ---------------------- | ------------------------- | ------------ |
| CPU      | none (workstation)     | 2 CPUs                    | unknown      |
| RAM      | 1 GiB for the database | about 100 MB of growth    | unknown      |
| Storage  | none                   | about 1 GB of events      | unknown      |
| Time     | none                   | 30 minutes                | unknown      |
| I/O      | none                   | one flush for each commit | unknown      |
