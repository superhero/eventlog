# SOP 0011: Changing the structure

Serves: ADR A03, A12, B02, B04, C01, C02, C04

## Intent

Every table, index, routine and trigger outside the kernel is created by an event, so a
replay rebuilds the structure. A change must keep that replay exact.

## Steps

1. **Pick kernel or lineage.** Use the kernel (`sql/`) only for what an append by the
   log owner, the raise of a failure, or the projection of `system contract` and `system derived
   behavior` events needs, and for what needs more privilege than the log owner has
   (RFC 0037). The projection `aggregates` is in the kernel too: the contract projection
   creates its partitions, and each event has its row from the first event on (RFC 0055).
   Everything else goes in `lineage/`, the append entry point too. A kernel
   object must never call a lineage object. The setup inserts the system contracts and the
   lineage directly, so the kernel needs no entry point.
   - The setup administrator part is `sql/0-*` and `sql/1-*`: the roles, the extensions
     and their grants, the schemas of the validators and of the partitions, the connection
     function in `sql/1-activity.sql` and the database settings. Put only what the log
     owner cannot do there.
   - Each other kernel file starts with `SET ROLE owner_log`, so the log owner owns its
     objects (RFC 0049). A new kernel file does the same. `build.js` adds the statement to
     the plv8 bundles, and `SET LOCAL ROLE owner_log` to the lineage.
   - `make lint` runs `qa/kernel-owner.js` on `sql/`. It fails if a kernel file other
     than `sql/0-*` and `sql/1-*` does not start with `SET ROLE owner_log;`, or switches
     the role a second time. It also fails if a file `sql/0-*` or `sql/1-*` switches the
     role.
2. **Create the file** `lineage/NNNN-<object-name>.sql`. Use the next free number. The
   number sets the order of the events. Before the first deployment, change committed
   files in place, renumber them as needed, and use a fresh database (ADR A03). After it,
   never change or renumber a committed file: add a new one. The lineage is in layers: the
   append path first, then the consumer, queue, connection and index builder layers. A
   layer that changes an earlier routine replaces it with a `routine replaced` file, for
   example `lineage/0024-log-insert-group-locks.sql`.
3. **Write the header,** then one statement:

   ```sql
   -- event: function created
   -- name: event_read
   -- granted_to: reader_log
   -- Readers see one event at a time, by its ID.
   CREATE FUNCTION event_read (event_id NUMERIC)
   ...
   ```

   - `event`: `table`, `index`, `function`, `procedure` or `trigger`, then `created` or
     `dropped`. Or `routine replaced`, for `CREATE OR REPLACE`. Or `job scheduled` or
     `job unscheduled`, for a pg_cron job (ADR A12), for example
     `lineage/0103-index-builder-job.sql`.
   - `name`: the object's name, in lower case. The append fails with SQLSTATE 42P17 if the
     statement does not create or drop exactly that object.
   - For a job, `name` is the pg_cron job name. It must match `^[a-z][a-z0-9 _-]*$`, so it
     can contain spaces. The statement is one `SELECT cron.schedule ('<name>', ...)` or
     `SELECT cron.unschedule ('<name>')`. The contracts are in `sql/9-init.sql`.
   - `granted_to`: optional, routines only. Roles, separated by commas.
   - Comments below the header become part of the definition. Keep them.
   - A value that an operator can change is a placeholder, for example
     `build_setting ('limits.batch_items')`. The build writes the literal into the definition
     (SOP 0016, RFC 0058). The kernel has no placeholder.
   - After a deployment, `make upgrade` replaces each routine whose definition in the database is
     different from the lineage, with one `routine replaced` event for each. It stops when a
     table, an index, a trigger, a job, a grant or a runtime setting is new or different: such a
     change waits for RFC 0030. It does not compare the kernel.
4. **Keep the order valid.** A table comes before an SQL-language function that reads it.
   A function comes before its trigger.
5. **Do not add grants, revokes or search paths.** The projection revokes PUBLIC, sets
   `search_path = public, pg_temp` and `jit = off` on SECURITY DEFINER routines, and grants EXECUTE
   to `granted_to`. A replaced routine keeps its earlier grants. To remove a grant, drop the
   routine and create it again. Qualify `pg_catalog.*` and
   `contract_validator_functions.*` (ADR C02). A planner setting goes in a `SET`
   clause of the routine, such as `SET enable_sort = off` (RFC 0033). It does not turn off
   an Incremental Sort, which has its own setting. PostgreSQL restores
   it when the call ends, so the caller's session does not change.
6. **Avoid these:** a statement that cannot run in a transaction, two routines with the
   same name, and more than one statement in a file.
7. **Index a populated table** with a login that has `indexer_log`, not with an
   `index created` file:

   ```sql
   CALL concurrent_indexes_schedule_with_retry ('<name>', 'create',
     'CREATE INDEX CONCURRENTLY IF NOT EXISTS <name> ON ...', NULL);
   ```

   The index builder builds it after the commit, and appends `concurrent index
   succeeded` or `concurrent index failed` (RFC 0031). Drop an index the same way, with
   `'drop'` and `DROP INDEX CONCURRENTLY IF EXISTS <name>`. After a dead letter, schedule
   the same statement again to record an index that the build made, or schedule a drop to
   remove an invalid index. Never change an index by hand.
8. **Test it** in `tests/pgtap/`. `make check` also replays all structure and contract
   events into a kernel-only database (`qa/replay-structure.js`). It fails if the replay
   gives another structure, for example when a definition depends on session state.
9. **Prepare the change** (SOP 0005).
