# SOP 0002: Adding a writer entry point

Serves: ADR B01, B02, B03, B04, C01, C02, C03, C04

## Intent

Every write a client can make goes through one entry point that validates, orders,
retries transient failures and stays private to its role. A new entry point must keep all of that.

## Steps

1. **Check that it is needed.** Clients only append events (ADR B01). A new operation is
   usually a new event type and projection (SOP 0004), not a new entry point.
2. **Pick the place.** An entry point is a lineage file (SOP 0011), for example
   `lineage/0036-log-insert-and-queue-with-retry.sql`. The kernel has no entry
   point (RFC 0037).
3. **Write the private helper** as a SECURITY DEFINER procedure (ADR C03) that does the
   work and nothing else: no COMMIT, no retry. It returns its result through a
   final `INOUT` parameter, for example `INOUT event_id NUMERIC DEFAULT NULL`. When it
   appends, it CALLs `log_insert`. That procedure takes the lock before it takes the next
   value of the sequence `log_event_id` (cache 1), so `event_id` order is commit order within
   an aggregate, or within a consumer group on `system consumer coordination` (RFC 0056).
   Do not insert into `log` directly.
4. **Write the public wrapper**, named `<table>_<verb>_with_retry`, as a SECURITY
   DEFINER procedure with the same inputs and the result as an `OUT` parameter. Copy
   `log_insert_with_retry` in
   `lineage/0008-log-insert-with-retry.sql`. It:
   - CALLs the helper in a `LOOP`, inside `BEGIN … EXCEPTION`, so a failure rolls back
     only the attempt, and `RETURN`s on success;
   - before the helper, CALLs `contract_reject_supplied_version(aggregate, event, body)`.
     Only a replay supplies a contract version (ADR B02);
   - catches only `deadlock_detected` (`40P01`) and `lock_not_available` (`55P03`). It
     retries them up to the build setting `writes.retry_attempts` (3 by default), with a pause
     from `writes.retry_pause_ms` (10 ms by default) times the number of the next attempt, then
     re-raises with `RAISE;`. Copy the two placeholders `build_setting` and
     `build_setting_seconds` as they are: the build writes the values (SOP 0016);
   - catches nothing else, so every other error reaches the caller unchanged. The server log
     records it (ADR B03). Do not store failures in a table.

5. **Isolate it from the caller's session** (ADR C02). Create it as SECURITY DEFINER. Do
   not set the path yourself: the structure projection sets `search_path = public, pg_temp`
   on a lineage routine. Qualify `pg_catalog.*` and `contract_validator_functions.*`. The pgTAP
   test `tests/pgtap/session-isolation.sql` fails if a routine is not pinned.
6. **Restrict it.** Grant it to the one permission role whose capability it is: name the
   role in `-- granted_to:`, and the projection revokes PUBLIC. If no role has that
   capability, add a new role
   in `sql/0-roles.sql`. Never grant a role to another role (ADR C04). The helper stays private to the
   log owner (ADR C01); the setup runs as the log owner and calls helpers directly so errors raise.
7. **Specify it** in `tests/*.feature` (SOP 0013). Callers use CALL with `NULL` placeholders for OUT
   parameters, for example
   `CALL log_insert_with_retry('order', '123', 'created', '1.0', '{}'::JSONB, NULL);`.
8. **Add it to the SDK.** Add a function to `src/sdk/routines.ts`, with the comment
   `// <routine>: <roles>`, and name each parameter. `make lint` fails until it exists
   (RFC 0046). Add a scenario for it in `tests/sdk/` (RFC 0047).
9. **Test it**: success, the raised error with its SQLSTATE, nothing stored after a failure,
   a retried lock timeout, and denial for other roles. Use `tests/pgtap/` for behavior in
   one session (`tests/pgtap/write-retry.sql` for the retry) and `qa/write-api.js` for
   behavior seen from another session. A new entry point with a retry gets its count of three
   attempts (the default) in `tests/pgtap/write-retry.sql`, and one more file in the counts of
   `qa/settings.test.js`.
10. **Prepare the change** (SOP 0005).
