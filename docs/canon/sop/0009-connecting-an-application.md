# SOP 0009: Connecting an application or person

Serves: ADR B04, C01, C02, C04

## Intent

Each application or person gets exactly the access it needs, through its own identity,
so every write and failure can be traced to who made it.

## Steps

1. **Create a login role** per application or person. Permission roles cannot log in.

   ```sql
   CREATE ROLE application_user LOGIN INHERIT;
   GRANT writer_log TO application_user;
   ```

   Grant only the permission roles it needs (ADR C04). Each role is one capability, and no
   role includes another:
   - `writer_log` appends events and system events;
   - `publisher_log` publishes events and appends system events. A publication of
     a system aggregate (`aggregate_is_system`) is rejected with SQLSTATE 42501. The
     system and the consumer entry points append the system events (RFC 0032);
   - `reader_log` reads one event by its ID:

     ```sql
     SELECT * FROM event_read ('<event_id>');
     ```

   - `pacer_consumer_group` paces consumer groups, `limiter_consumer_group` sets their
     backpressure limits (RFC 0069), and `scheduler_log` registers and removes schedules
     (RFC 0035). Each adds to another role and grants nothing alone: a pacer and a limiter also
     need the writer or the publisher role, and a scheduler the publisher role (SOP 0010).

   For example, a consumer that fetches large notifications needs the writer and the
   reader role. A producer that only appends needs only the writer role.

   Set a password before you use password authentication. Each event keeps the login in
   `pg_session_user`. The server log names the login of each failure, if
   `log_line_prefix` includes `%u`.
2. **Grant nothing else.** No table privileges, no CREATE on any schema (ADR C02), no
   `pg_read_all_stats`. Never grant `owner_log` to another login or to a permission role.
   The setup makes the setup administrator its only member, with SET and without INHERIT.
   The setup stops if a setup administrator that is not a superuser inherits it, for
   example through `createrole_self_grant`.
   The log owner owns the log, and each structure event runs with its rights (ADR B04,
   ADR C04).
3. **Keep the setup administrator out of the event database.** After the setup, the setup
   administrator does not connect to the event database. A structure event can create a
   trigger, a row security policy or a function in `public` that runs with the rights of
   the role that connects. Create the login roles and grant the permission roles from
   another database, for example `postgres`: roles belong to the cluster. Only QA connects
   as the setup administrator, to test databases (RFC 0049).
4. **Handle failures as normal errors.** A failed write raises its original SQLSTATE and
   message. The database stores no failure record, so log the error in your application.
   The server log also records it, without the event body (ADR B03). A raise aborts an
   explicit transaction, so its earlier writes roll back. The entry point already made three
   attempts after a deadlock or a lock timeout; retry a serialization failure (`40001`) in a new transaction.
5. **Limit the use of each connection.** The memory of a server process increases by about 65 bytes
   for each append, until its connection closes (RFC 0072, "Memory of a real session"). Thus an
   application that writes for days closes its connections at an interval. With node-postgres,
   set `maxUses` in the pool. It counts how many times a client goes back to the pool, not the appends.
   So divide 500,000 by the largest number of appends of one checkout, and count each event of a
   batch. A client that never goes back to the pool has no limit: release it at an interval.
   Do not use `plv8_reset ()`: it frees nothing for a login.
6. **Write consumers** as in SOP 0010.
7. **Use the SDK** from a TypeScript or JavaScript application: `src/sdk/` has a typed
   function for each routine of these roles, and helpers for the system events (RFC 0046).
