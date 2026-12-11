# RFC 0030: Structure changes after deployment

2026-11-23, deferred 2026-11-29 · Developer and Claude Code · Outcome: deferred, not built

Item 4 of the open items: how a kernel change reaches a deployed database (RFC 0020, ADR
A03). Before the first deployment, `sql/` and `lineage/` change in place, and each database
is new. After it, each change must reach a database that has data.

Deferred (developer, 2026-11-29): no database is deployed, so ADR A03 still applies and
nothing here is needed yet. The design is not accepted. Before the first deployment, revise
it against the current kernel (RFC 0037 and later), and resolve the review findings KC1–KC10
in RFC 0036.

## Direction proposed (developer, 2026-11-23)

A kernel change is a structure event where the append path allows it. Only when it does
not, the change is a numbered migration. The kernel then becomes smaller over time.

## Facts

From `sql/4-triggers.sql` (`on_derived_behavior`), `build.js` and `qa/run.js`:

1. The structure projection runs each definition as the owner, then checks that the named
   object of that kind exists, or is gone. It does not check whether the object is in the
   kernel. So "routine replaced" can already replace a kernel routine.
2. The kinds are `table`, `index`, `function`, `procedure` and `trigger`, each `created` or
   `dropped`, and `routine replaced`. No kind changes a table. After deployment, a lineage
   table can only be dropped and created again, which deletes its rows.
3. `build.js` turns all lineage files into events, for a new database. No step appends only
   the files that a deployed database does not have yet.
4. `migrations/` is empty. QA applies its files after the setup, and checks them with
   Squawk.

## What cannot be an event

| Change                                                                           | Why                                                                                                                                | To verify    |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Extensions and roles                                                             | The owner has too little privilege on RDS (RFC 0020)                                                                               | —            |
| `ALTER TABLE event_streams`                                                      | The projection runs inside an insert into `event_streams`. PostgreSQL rejects an ALTER of a table that the current statement uses. | A pgTAP test |
| Other kernel tables that the append reads, such as `event_schemas`               | The same, if the append has the table open                                                                                         | A pgTAP test |
| Statements that cannot run in a transaction, such as `CREATE INDEX CONCURRENTLY` | The projection runs in the append's transaction                                                                                    | —            |
| Database settings, such as the keepalive defaults (RFC 0028)                     | Not an object kind                                                                                                                 | —            |

## Proposal

1. **A new kind `table altered`.** The catalog check makes sure that the table exists. It
   serves lineage tables and the kernel tables that the append does not hold open.
2. **One order for all changes.** A migration is a file in `lineage/`, numbered with the
   other files, with the header `-- event: kernel migrated`. The deploy step runs its SQL,
   then appends a "kernel migrated" event with the file name and a SHA-256 of the SQL. The
   projection only records it. So the stream shows where each migration sits between the
   structure events.
3. **Replay.** The replay tool runs the SQL of a "kernel migrated" event before it appends
   the event. A replay then has the same order as the deployed database.
4. **Identity of a file.** Each structure event names its source file in the body, for
   example `"source": "0071-consumer-queues-dead-letters.sql"`.
5. **Deploy step.** A new make target, `make deploy` (SOP 0007), for the local database of
   `make up`. It reads the source files that the database already has events for, then
   applies the rest in file order. It fails if a file with an event has changed, because a
   committed file must not change after deployment (SOP 0011). So a local database keeps
   its data, where `make reset` deletes it.
6. **New database.** `build.js` does the same as the deploy step: kernel SQL, then each file
   in order. So a new database and a deployed one follow one path.

## Tests

- pgTAP: `table altered` adds a column to a lineage table, and keeps its rows.
- pgTAP: a structure event that alters `event_streams` fails. This shows why the fallback
  is necessary.
- The replay test (`qa/replay-structure.js`) gives the same schema with a "kernel migrated"
  event in the sequence.
- The deploy step: run it twice, and the second run appends nothing. Change an applied
  file, and it fails.

## Build plan

In this order. Each step keeps `make check` green. Before the first deployment, kernel
changes still go in `sql/` in place (ADR A03). The rule applies after it.

| #   | Where                      | Change                                                                                                                                                                                        |
| --- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `tests/pgtap/`             | A test that a structure event that alters `event_streams` fails. It confirms the table above before the design depends on it.                                                                 |
| 2   | `sql/4-triggers.sql`       | `on_derived_behavior` accepts `table altered`. The catalog check makes sure that the table exists.                                                                                            |
| 3   | `sql/9-init.sql`           | The contract of "derived behavior" events gets an optional `source`. A new contract for "kernel migrated": `{source, sha256}`.                                                                |
| 4   | `sql/4-triggers.sql`       | A projection for "kernel migrated" that only records it. Only the owner appends it (SQLSTATE 42501 for others).                                                                               |
| 5   | `build.js`                 | Each lineage event names its `source`. A file with `-- event: kernel migrated` becomes its SQL, then the "kernel migrated" event, in one transaction.                                         |
| 6   | `qa/deploy.js`, `Makefile` | `make deploy`: read the `source` values in the local database, check the SHA-256 of applied migrations, then apply the missing files in order, as in step 5. Update `make help` and SOP 0007. |
| 7   | `qa/replay-structure.js`   | Replay "kernel migrated": run its SQL, then append the event.                                                                                                                                 |
| 8   | Docs                       | SOP 0011: how to write `table altered` and a migration file. ADR A03 and B04: the decision. `migrations/` and its QA step: removed.                                                           |
| 9   | `tests/*.feature`          | Scenarios for `table altered`, "kernel migrated", the replay and `make deploy`.                                                                                                               |

## Answers (developer, 2026-11-23)

1. Migrations go in `lineage/`, in one order with the other files.
2. The deploy step is for the local database only. It needs no other connection.
3. A migration is already recorded as an event ("kernel migrated"). So a database setting
   is a migration, and needs no event kind of its own.
