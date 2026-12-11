# RFC 0020: Structure from events

2026-11-11 · Developer and Claude Code · Outcome: ADR B04 implemented, ADR A03 and B02
revised; SOP 0011

## Discussion

- **Developer:** the first contracts go directly into `event_streams`. The triggers that
  react to them are added before and after them, as needed. The validation trigger is added
  only after the first contract events, and later by an event of its own.
- **Developer:** in the future, events add triggers to streams and create tables. The whole
  first setup of the project is then made by appending events. This is a crucial part of
  the design.
- **Reviewer:** the first `schema registered` event registers its own contract. Its foreign
  key to `event_schemas` is checked before the projection adds the row, because PostgreSQL
  fires the foreign key trigger first. The foreign key becomes deferrable, and the bootstrap
  defers it. The developer accepted this if benchmarks show no extra latency or processing.

## Interim implementation (2026-11-11)

- `sql/9-init.sql` appends the system contracts as `schema registered` events, with the
  foreign key deferred, before the validation trigger exists.
- It then creates the validation trigger and validates the bootstrap events.
- `event_schemas_insert` is removed. Fixtures register contracts through events.

## Deferrable foreign key: benchmark (2026-11-11)

`make bench PROFILE=capacity`: 9 workloads at 1, 2 and 4 writers, 3 repetitions of 5
seconds. One run before the change (commit `fd982c0`) and one after it. Reports:
`.agents/benchmarks/capacity/fk-baseline.json` and `fk-deferrable.json`.

- Throughput ratio (after / before): median 0.993, range 0.960 to 1.029.
- The differences are inside the spread between repetitions (mostly 1 to 8 percent).
- Expected: PostgreSQL checks a deferrable foreign key that is not deferred at the end of
  the statement, the same as a foreign key that is not deferrable.
- Limit: one run each, not alternating pairs (SOP 0006). It cannot show a difference
  smaller than about 2 percent.

## Options (2026-11-12)

What a structure event contains:

- **A.** A description in fixed fields, applied by generic code. Safe, but the real
  projections contain logic that fixed fields cannot express. Developer: interesting, but
  harder to apply.
- **B.** The SQL definition itself, run by a projection as the owner. General, and a
  replay repeats the same steps in the same order. Whoever can append it can run any code
  as the owner.
- **C.** The code stays in SQL files; events only switch projections on or off. B04 is
  then only partly met.

**Decision (developer):** B.

## Design (confirmed 2026-11-12)

1. **Subject and events.** Subject `derived behavior` (developer: easy to remember; it
   names what the events define). Events, each with `name` (the object's name) and
   `definition` (one SQL statement):
   - `table created`, `table dropped`
   - `index created`, `index dropped`
   - `function created`, `function dropped`
   - `procedure created`, `procedure dropped`
   - `trigger created`, `trigger dropped`
   - `routine replaced` (CREATE OR REPLACE of an existing function or procedure)

   The created and replaced routine events take an optional `granted_to` list of roles.
   There is no separate privileges event (developer). Drops name the kind of object
   (developer).
2. **Projection.** One trigger function runs the definition with `EXECUTE`, in the
   append's transaction, as the owner. It then checks in the catalog that an object with
   that name and kind exists (or is gone, for `object dropped`). If not, the append fails,
   so an event cannot claim one object and create another. For a routine, it then revokes
   PUBLIC (ADR C01), pins the search path if the routine runs as the owner (ADR C02), and
   grants EXECUTE to each role in `granted_to`. Routine names must be unique. PostgreSQL DDL is
   transactional, so a failed definition leaves no trace. Statements that cannot run in a
   transaction, such as `CREATE INDEX CONCURRENTLY`, are not supported.
3. **Who may append.** A new role `deriver_event_stream` (ADR C04). Both entry points
   reject the subject `derived behavior` for anyone else. It is a system subject, but the
   writer and publisher roles cannot append to it.
4. **Kernel.** SQL still creates what must exist before the first event can be appended
   and projected:
   - extensions, roles, and the validator schema;
   - the tables `event_streams`, `event_schemas`, `event_schemas_allocated_versions` and
     `event_failures`;
   - the append path: normalization, version allocation, validator creation and
     validation, the append helper and wrapper, failure recording;
   - the projections of the schema events and of the structure events;
   - the search path pinning (ADR C02).

   Everything else becomes structure events: the consumer, subscription and queue tables,
   their projections, the publish and read entry points, and their grants. The first one
   is the validation trigger.
5. **Source files.** The definitions stay in SQL files, one statement each, in a new
   directory `lineage/`, so formatting and linting still work. `build.js` generates
   `build/init/9-lineage.sql`, which appends one event for each file, in file name
   order. The first setup is then the kernel plus that sequence of events.
6. **Changes after deployment.** A change is a new file, so a new event. This replaces
   migrations (ADR A03 changes once the system is deployed).
7. **Replay test.** QA builds a second, empty database with the kernel only, replays the
   structure and contract events from the first database in `event_id` order, and
   compares the two schema dumps.

## Steps

1. Kernel split, the role, the subject, the projection with its catalog check, and tests.
2. `lineage/` with the build step. Move the validation trigger first.
3. Move the remaining objects, one area at a time: consumers, subscriptions, queue,
   publication, read.
4. Replay test.
5. Documents: ADR A03 and B04, a new SOP for changing the structure, SOPs 0002 and 0004.

## Step 1 (2026-11-12)

Done. Findings:

- `routine replaced` keeps the earlier grants, as `CREATE OR REPLACE` does (developer:
  this is a feature). `granted_to` adds to them. To remove a grant, drop the routine and
  create it again.
- `derived behavior` is a system subject. Only `deriver_event_stream` appends to it, and
  only through the append entry point. It is never published.
- Writers can still register or remove contracts for system subjects. This is not new,
  and is left open. Closed by RFC 0032.
- Capacity benchmark against the B03 run: medians 0.82 to 1.20, no consistent change.

## Step 2 (2026-11-12)

Done. The directory is `lineage/` (developer chose between `genesis` and `lineage`). Each
file starts with `-- event:` and `-- name:` lines, and an optional `-- granted_to:` line.
The validation trigger and its function are the first two events. The check of the
bootstrap events moved to `9-verify-bootstrap.sql`, which runs after them.

## Step 3 (2026-11-12)

Done, one commit for each area: subscriptions, consumers, queue, publication, read. The
lineage has 27 events. `consumer_group_lock` stays in the kernel, because the append helper
calls it for `consumer coordination` events, and the kernel must not depend on the lineage.
Capacity benchmark against step 1: geometric mean of the medians 1.00 (0.86 to 1.10).

## Step 4 (2026-11-12)

Done. `qa/replay-structure.js` starts a second container with the kernel only, inserts
the stored `event schemas` and `derived behavior` events in `event_id` order, and
compares the catalog and the contracts: 62 events, 267 items match. Findings:

- A stored `schema registered` body carries its version, which the trigger rejected.
  The trigger now accepts a supplied version only if no equal or higher version is
  allocated. The entry points still reject it. A replay onto a state that already
  records an event fails (developer, added to ADR B02).
- Ajv numbered the names in generated validator code per instance, and each session
  shared one instance, so a replay created other code. Each registration now uses a
  new instance. The append path is unchanged. RFC 0038, "Registration cost", measures
  one registration with its validator.

## Step 5 (2026-11-12)

Done: ADR B04 (implemented), A03, B02, SOP 0011 (new), SOPs 0002 and 0004.

Open: how a kernel change reaches a deployed database (ADR A03).

## Minimal kernel (2026-11-28)

RFC 0037 makes the kernel smaller. The append path, the group locks and the body limit are
now lineage events, and the setup inserts its events directly. Design point 4 and the
step 3 finding on `consumer_group_lock` are replaced by it.

## Earlier questions

1. **Privilege:** answered by design point 3. The reviewer's first idea, declarative bodies,
   is option A, which was not chosen.
2. **Scope:** answered by design point 4.
3. **Replay:** answered by design points 2 and 7.
4. **Migrations:** answered by design point 6.
5. **RDS:** the owner runs DDL from a trigger, which RDS permits. Extensions and roles stay
   in the kernel, because they need more privilege than the owner has on RDS.
