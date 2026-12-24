# PostgreSQL quality pipeline

The project requires Node 24+ and a Docker-capable development or CI host.
From the repository root:

```sh
make depend             # install dependencies
make images             # build the application, static tools and PostgreSQL QA images
make check              # selftest -> static checks -> PostgreSQL integration -> behavior
```

Targeted commands (all targets: `make help`, SOP 0007):

```sh
make lint               # static checks
make check-integration
make check-integration ONLY=pacer   # one integration probe, after the same build
make check-sdk          # the SDK feature files (RFC 0047)
make check-make         # the plan of each make target, with make -n (RFC 0059)
make check-deep         # check, then check-portal, chaos and check-make-deep (on demand)
make chaos              # consumers that die with work (RFC 0057)
make chaos EVENTS=400 KILLS=40   # a larger chaos run
make check-selftest
make format-check       # all format checks; make format-check md for one
make format             # all formatters; make format sql js for some
```

Commands use the current environment's Docker daemon. They require no SSH
aliases, cluster membership or host-specific authorization variables. Choose
an execution environment with sufficient capacity; the first PLV8 image build
can take tens of minutes. Subsequent SQL-only builds can reuse its cached layer.
The compiler defaults to two jobs; static containers are capped at 0.5 CPU /
512 MiB and PostgreSQL at 0.5 CPU / 1 GiB. Image-builder and orchestration limits
belong to the execution environment. CI supplies a bounded builder.

Environment-specific launchers may wrap these commands outside project history.
They should preserve exit status, apply independent limits to sibling Docker
workloads and perform cleanup. The project does not select a particular host.
`QA_RUN_ID` optionally identifies owned containers in diagnostics and cleanup;
it is not an authorization requirement.

No command resets or mounts the development data volume. Testcontainers creates
a fresh PostgreSQL database on a random port, removes it in `finally`, and
retains its resource reaper for abrupt exits. Local helper directories and
runtime files are excluded from Docker build contexts.

## Checks and source scope

- pgFormatter 5.5 is the sole SQL formatter. Its version-pinned project profile
  emits Allman layout for table definitions, RETURNS TABLE, CTEs and query/relation
  wrappers: opening and closing parentheses start separate aligned lines, with
  their contents below the opener. Short nonstructural expression, function-call
  and key-column groups stay inline. The profile customizes token emission and
  line breaks inside pgFormatter; it does not run a second SQL formatter. Private
  rendering hooks are version-checked: upgrading pgFormatter requires reviewing
  the profile and passing the layout/token-preservation regressions.
  Keywords and recognized built-in types
  use uppercase; function names retain their case. SQL and PL/pgSQL routine
  bodies are formatted. A lexical adapter protects other dollar-quoted bodies
  and SQL data strings, restoring them with token-integrity checks.
  Acorn extracts literal/template SQL passed directly to `plv8.execute` in
  authored PLV8 routines and to `client.query` / `pool.query` in
  `qa/integration.js`; that SQL also goes through pgFormatter, with template
  expressions preserved. JavaScript data strings and validator templates stay intact.
  SQL assembled through variables, concatenation or helper calls is outside
  this static formatting scope and requires review. Generated bundles are
  excluded. pgFormatter has no native `--check`; the adapter compares output
  with original bytes, reports the first changed line and exits nonzero.
  No SQLFluff fixing or formatting commands are used. `qa:format` writes both
  SQL and authored JavaScript; `qa:format:check` compares without writing.
- ESLint 10.14.0 with ESLint Stylistic 5.10.0 owns JavaScript block-brace layout
  (`allman`, no single-line block exception), two-space indentation and trailing
  whitespace cleanup outside comments. Configure it in `qa/eslint.config.js`.
  The shared format/check commands cover `build.js`, `src/plv8/*.js` and
  `qa/*.js`, plus authored dollar-quoted PLV8 bodies. Object literals and
  destructuring braces do not follow the block-brace rule. Generated bundles
  and generated validator strings remain excluded from style formatting.
  Acorn compares ASTs, raw tokens and comments before/after JavaScript fixes;
  SQL token signatures preserve literal/quoted-identifier bytes and recursively
  validate SQL/PLpgSQL bodies. Significant newlines between adjacent SQL string
  literals are preserved. An independent structural-layout guard rejects any
  non-Allman wrapper still produced by the profile. Checks never write files.
- A lint-only guard checks PostgreSQL reserved keyword capitalization, including
  words pgFormatter 5.5 leaves unchanged in PL/pgSQL predicates. Its vocabulary
  is pinned to PostgreSQL 18.6 in `qa/reserved-keywords.json`; review it when
  upgrading the server. It also checks `RETURNS VOID`. Quoted identifiers,
  qualified attribute names and data strings are excluded. Findings in embedded
  SQL point to the containing JavaScript argument. Correct remaining spelling
  manually; this guard never rewrites files. Unreserved words used as syntax
  still depend on pgFormatter's contextual recognition.
- A lexical `CREATE TABLE` guard requires each named `CONSTRAINT` to start
  a separate comma-delimited table entry on its own line. A newline inside a
  column definition is insufficient. Every `PRIMARY KEY` and `FOREIGN KEY`,
  named or unnamed, also starts its own table entry and line. Inline `PRIMARY KEY`
  and column-level `REFERENCES` fail. Order entries as columns, other table
  constraints (such as CHECK/UNIQUE), foreign keys, then the primary key last.
  Composite keys follow the same rule. Unnamed `NOT NULL` remains inline.
  Comments, quoted identifiers, literals and routine bodies cannot trigger
  this rule. It reports filename, line and column and fails static validation;
  moving a constraint requires an explicit edit, since that may change meaning.
- Explicit indexes are separate `CREATE INDEX` statements, grouped directly after
  their table definition (whose final entry is the primary key). The lexical
  index guard rejects delayed or interrupted blocks, interleaving tables and
  statements that share a line. Comments and blank lines may separate indexes.
  Index-only migrations for existing tables are supported, with one contiguous
  block per table per file. Matching respects quoted identifier case and explicit
  schemas; unqualified names can match uniquely identifiable same-file tables.
  Cross-file placement and runtime search-path resolution are outside this guard.
  Constraint backing indexes stay implicit; no duplicate indexes are generated.
  Violations report filename, line and column and fail static validation.
- SQLFluff 3.5.0 uses the PostgreSQL dialect and raw templating on every authored
  `.sql` file in `sql/`, `migrations/` and `tests/pgtap/`.
  Only AM04, AM05, AM08, ST03, ST05, ST10 and ST11 are enabled: wildcard
  ambiguity, explicit INNER/OUTER join types, implicit cross joins, unused CTEs,
  subqueries in FROM/JOIN, constant predicates and apparently unused outer joins. Layout and
  capitalization belong to pgFormatter. `.sqlfluff` explicitly sets `fully_qualify_join_types = both`
  and `forbid_subquery_in = both`: use `INNER JOIN` or explicit `OUTER JOIN`,
  and name derived relations as CTEs. Parser errors still fail validation;
  no blanket parse ignores.
- Squawk runs on all application initialization SQL (including DDL inside the
  files) and incremental `migrations/*.sql`. Bootstrap exceptions in
  `qa/squawk.toml` apply only to fresh initialization. Migrations use defaults.
  Squawk does not analyze dynamic DDL embedded inside routine strings.
- Acorn checks dollar-quoted PLV8 bodies in application SQL and generated Ajv /
  Avro bundles as JavaScript, using an ES2021 syntax ceiling. The format check
  parses build, adapter and QA modules, so it also rejects their syntax
  errors. This is syntax validation, not
  proof of JavaScript correctness; database behavior tests exercise validators.
- Testcontainers uses the project's PLV8 image with pgTAP and plpgsql_check
  added only in the Dockerfile QA target; the default production target excludes them. The
  server must exactly match the PostgreSQL version pinned in the production Dockerfile
  (currently 18.6). This repository pin is the deployment contract; update it when the real
  deployment changes. Generated initialization runs in filename order, followed by migrations.
  `psql -X -v ON_ERROR_STOP=1` retains filenames, line numbers and server errors.
- plpgsql_check analyzes application PL/pgSQL routines and trigger relations;
  errors fail, warnings are printed. If unavailable in an alternative QA image,
  it is explicitly reported as skipped. The supplied QA image installs it.
- pg_prove enforces pgTAP assertions and plans, so TAP failures fail the process
  even when PostgreSQL itself successfully executes the assertion query.
  Tests cover contracts, normalization, versions, validation, subscriptions,
  queues, consumer registration, Avro and permissions.

Statement and lock timeouts bound SQL execution; container startup is bounded
at two minutes. CI bounds the whole job at 100 minutes. Diagnostics go to
stdout/stderr and any failed stage exits nonzero. Static failures stop the full
pipeline before database startup. Separate stage commands are for diagnosis.

Generated SQL bundles are excluded from formatter/linter input because they
are build output; the build checks unsupported Unicode escapes, Acorn checks
their JavaScript and PostgreSQL executes both complete generated files.
The `.feature` files in `tests/` remain specifications without a Gherkin executor.
Only `tests/sdk/`, `tests/portal/` and `tests/chaos/` have one (Vitest with quickpickle);
pgTAP is a separate executable regression suite. `make check-selftest` checks
formatter preservation, Allman layout, idempotence, check-mode immutability and failure
propagation. Fresh-database tests do not prove upgrades against existing production data, nor concurrent
writer/cache behavior across sessions. Add targeted pgTAP/Node coverage when changing those
contracts. The pipeline does not silently create production migration history.

## Development and CI

After changing SQL, PLV8 JavaScript, the bundler or database tooling, run the
smallest relevant stage during iteration, then `make check` before delivery.
Correct diagnostics and rerun the affected checks. Never use SQLFluff `fix`,
`make reset` or the development database to make QA pass. Add a behavior test
for changed contracts. New migrations require review of Squawk findings, plus
an upgrade fixture when changing populated tables.

`.github/workflows/sql-quality.yml` runs the same stages unattended on a dedicated
CI runner with a bounded BuildKit builder and capped static/database containers.
It invokes internal stage scripts directly because it is already on a CI worker.
Separate GitHub Actions build caches retain the tools and PostgreSQL layers,
including the expensive PLV8 compilation. The workflow has not been executed on
GitHub because this repository has no remote.
CI first runs static validation, then builds the QA image and runs integration.
The repository currently has no remote, so the workflow is prepared locally.

References: [Testcontainers PostgreSQL](https://node.testcontainers.org/modules/postgresql/),
[pgFormatter](https://github.com/darold/pgFormatter),
[SQLFluff rules](https://docs.sqlfluff.com/en/stable/configuration/rules),
[Squawk CLI](https://squawkhq.com/docs/cli/),
[pgTAP](https://pgtap.org/documentation.html),
[plpgsql_check](https://github.com/okbob/plpgsql_check).

Subscription-version regressions cover required positive versions, regex case
and escape preservation, overlapping-pattern deduplication, version-isolated
publication, complete-key removal and registration before contracts exist.

Write API integration probes use actual non-owner logins. They verify direct denial
of the private helpers for the writer and publisher roles, raised failures with their
original SQLSTATE and message, earlier writes that roll back with the caller's transaction,
retried lock timeouts, and rollback of an event when queue insertion fails. Role
separation: writers cannot publish, publishers cannot append to domain aggregates, both can
append system events and register contracts, and only readers can read with `event_read`.
Session isolation: a caller's temporary tables cannot capture or reroute writes. No live
databases are upgraded by these disposable checks.

Structure replay (`qa/replay-structure.js`) starts a second container with the kernel only,
inserts the stored `system contract` and `system derived behavior` events in `event_id` order, and
compares tables, columns, constraints, indexes, triggers, routines, grants and contracts
with the source. A second insert of a recorded registration must fail.

Consumer unregister (`qa/consumer-unregister.js`): a consumer unregisters through its entry
point. Its unconfirmed work goes to the other online consumer, which gets the publication's
notification tuple only after the commit.

Queue assignment coverage checks online/group filtering, NULL/oldest/latest confirmation
ranking, pending assignment penalties, busy fallback, tie ordering, no-consumer fallback,
assignment timestamps and multi-row visibility. The pgTAP ranking cases use a QA-only
trigger that calls `consumer_queues_select_consumer`, as the publish procedure does. Two
non-owner connections publish to one group across different aggregates and verify advisory
lock waiting plus commit/rollback visibility. Publications to unrelated groups must not
wait. Tests run in the same disposable resource-limited PostgreSQL instance.

A separate non-owner LISTEN connection verifies `consumer_<consumer ID>` routing and full
seven-position event tuples from the publisher, with the consumer's groups last. Probes
cover multiple assigned groups and an unassigned matching group, one notification for a
consumer in two groups, JSON-null bodies, exact
7999/8000-byte boundaries, multibyte body overflow and metadata-only overflow. Stored
body integrity is checked after fallback. They also cover deferred commit delivery,
rollback, skipped duplicates, no matching subscriptions and no online consumers.
The obsolete queue notification function and the queue assignment trigger are absent.

Notification probes also publish real contract versions 1 and 2, retain the version in
oversized fallbacks, commit several events to the same consumer channels in order,
roll back a multi-event batch and reject a later matching group without partial queue
rows or leaked notifications. A failed publication raises its original error.

Recipient-availability probes explicitly observe committed events from a separate
connection in three cases: mixed online/offline/unregistered matching groups; no
online consumers anywhere in the disposable database; and no matching subscription
while unrelated consumers are online. They check exact queue group membership, NULL
assignment/lifecycle fields for inactive groups, continued notification to active
groups, and notification silence when no recipient exists.

## Opt-in capacity measurements

`make bench` runs a small smoke profile in a fresh Testcontainers database. The database
cluster is kept in a Docker volume for each structure and each `BENCH_CACHE`: the structure
and each seed are built once as template databases, and each measurement runs on a new copy. `make
bench-clean` deletes the volumes of other structures, and `ALL=1` also the current one.
Use a Docker-capable execution environment with resource limits; where it runs depends
on the workstation (see the ignored local execution notes). It never connects to an existing database.
Prepare the normal QA PostgreSQL image first. This runner is separate from `make check`
and from the cached/uncached latency comparison specifications.

```sh
make bench
make bench PROFILE=capacity OUTPUT=.agents/benchmarks/capacity/run.json
```

The capacity runner's unit tests run as part of `make lint`.

The sustained profile measures ten workloads at 1/2/4 writers, three repetitions
and five-second windows: distinct/shared-aggregate appends; appends that all fail, which
measure failures per second and their latency; publication with no
subscriptions, unassigned groups, one online group or four online groups; retained
confirmed histories of 1000/10000 rows; and a body requiring notification fallback.
Levels reverse order on alternate repetitions. Each phase has fresh connections,
warmed validators and restored live rows; setup and seeding are excluded. Fixture
history is inserted directly into the queue of the disposable database. No production
SQL is changed.

CLI options: `--profile smoke|capacity`, `--seconds` (0.2–15), `--writers` (comma-separated
integers 1–4), `--repetitions` (1–3), `--max-seconds` (30–900), `--explain`, `--probe <name>`
(RFC 0036, OL3), and `--output`. Defaults
are conservative; the database always verifies 0.5 CPU, 1 GiB RAM, no swap and 4096 PIDs
(each plv8 backend has one V8 thread for each host CPU).
There is no SLA or performance pass threshold. The smoke profile fails on any write
error; sustained runs retain overload errors as observations. Setup, reconciliation,
notification or deadline failures exit nonzero. Ordinary QA runs only the lightweight
configuration/metric unit checks, never the sustained workload.

JSON reports contain source fingerprints, engine versions/settings, actual limits,
shared-host load, per-phase commits/sec, in-window call/notification latency and sample
counts, drain completions, error diagnostics, queue growth, database size, CPU quota
use/throttling, memory and generator CPU/event-loop delay. CPU/memory counters use
Linux cgroup v2 when available; missing counters are flagged. Memory peak is explicitly
the container lifetime peak, not a per-phase maximum. Latency samples below 200 for
p95 or 1000 for p99 are marked insufficient; values remain descriptive. Summaries
report each workload/concurrency median and range using nearest-rank quantiles,
without claiming host maximum or SLA capacity. CPU counter intervals bracket the
measurement and bounded drain, and include their interval length. Generator use near its CPU budget
is flagged as potentially limiting.
`environment.generator` gives the CPU list of the generator in effect, its label, the CPUs
of the database or their siblings that it can use, its cgroup, and its CPU time at the start
and the end. In a container the process sees only its own cgroup, so the caller gives its
path under the cgroup root in `QA_GENERATOR_CGROUP`; with no known cgroup, the CPU time and
the neighbor share are null. `environment.neighbors` gives the CPU share of the other work in
the slice of the run, less the generator when it is in that slice, and the package throttle
events for each minute (RFC 0061, R5). `make bench-latency` records the same two blocks.

The driver is closed-loop, with one outstanding call per writer. With `RATES`, it is an open
loop instead (RFC 0065): arrivals at a fixed rate, a bounded queue, and one hold for each step
of the sweep, each with its four rates, its criteria and its disturbance (`kind: 'open'`). The
rules are pure functions in `qa/capacity-open.js`. Each registered consumer confirms every
notification on its own connection, because a consumer gets new work only after it confirms
(RFC 0023). In the lifecycle workloads it also finalizes the event. In the closed loop, the
writer waits for that; in the open loop, a connection is free at the commit, and a committed
event that is not finalized after the drain counts as failed. Queue growth is reported
explicitly. Compare reports only with their workload, source, limits and
shared-host conditions. Results default to Git-ignored `.agents/benchmarks/capacity/`.
See `tests/event-capacity.feature` for the capacity contract; feature files remain
specifications rather than executable Gherkin tests.
