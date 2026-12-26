# RFC 0046: TypeScript SDK

2026-11-29 · Developer and Claude Code · Outcome: accepted, built

## Problem

- Each client writes its own SQL for the entry points, the lists and the system events.
- A changed parameter or column then fails in the client, not in the QA of this project.

## Decisions (developer, 2026-11-29)

- The SDK is in `src/sdk/` in this repository, so a change to `lineage/` and the SDK is one
  change.
- The application gives a node-postgres (`pg`) client or pool. `pg` is a peer dependency.
  The SDK adds no runtime dependency.
- The SDK covers:
  - one function for each routine that a lineage file grants to a client role;
  - the notifications of a consumer: listen, parse the four payload forms, and read the
    values that a notification left out;
  - helpers for the system events that a client appends with `log_insert_with_retry`.

## Design (Claude Code)

- **Names.** Each function keeps the name of its routine, in camel case, for example
  `logInsertWithRetry`. The rows have camel-case keys. The helpers have domain names, for
  example `registerContract`.
- **Parameters.** Each call names the parameters of the routine (`event_id => NULL`), so a
  renamed parameter fails at once. A list sends only the given filters, so the defaults of
  the routine apply.
- **Connections.** The consumer functions take a client, not a pool, because the connection
  ID is the consumer ID (ADR B05).
- **Consumer helper (2026-12-19).** `startConsumer` takes a function that makes a new client
  for each connection, not a client config. So the application still gives the client, and
  the SDK imports only the types of `pg` (RFC 0057, "Option G: the consumer helper").
  Its option `renewAfterEvents` limits the memory of a session (RFC 0072, 2026-12-26).
- **Latency.** The lists return an INTERVAL. node-postgres gives it as an object without a
  standard type, so the SDK returns milliseconds as a number.
- **Roots.** The root of a coordination event is the normalized name of its group or
  schedule (RFC 0044). The helpers normalize the name with the rule of
  `normalize_lowercased_text`. The kernel does not grant that function to clients.
- **Errors.** The SDK catches nothing. Each failure keeps its SQLSTATE and message
  (ADR B03).
- **Drift.** `make lint` runs `qa/sdk-coverage.js`. It fails when a routine with
  `granted_to` has no function, when a function lists other roles, or when it does not name
  each parameter of the routine. The feature files in `tests/sdk/` test each function on a
  disposable database (RFC 0047).
- **Not covered.** The TypeScript files have no formatter or ESLint check. The compiler runs
  in strict mode. Add a check when the SDK grows.

## Dependencies (SOP 0012)

| Package              | Job                               | Candidates                                   | Why this one                                                                                                                              |
| -------------------- | --------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `typescript` 7.0.2   | Compile and type-check `src/sdk/` | `typescript`, esbuild (already a dependency) | esbuild removes types without a check. Only the compiler checks the types and writes the `.d.ts` files. Version 7 is the native compiler. |
| `@types/pg` 8.23.1   | Types of node-postgres            | None                                         | node-postgres has no own types. The version matches `pg` 8.23.1.                                                                          |
| `@types/node` 26.6.6 | Types of Node.js                  | None                                         | `@types/pg` needs it. Pinned, not left to the tree.                                                                                       |

## Layout (developer, 2026-11-29)

- `src/` holds the authored code by where it runs: `src/plv8/` runs in PostgreSQL, and
  `src/sdk/` runs in the client. The bundles for plv8 and the assembled `init/` are in
  `build/`. The compiled SDK is in `dist/`, because it is the distributed package.

## Review (2026-11-29)

- The coverage check read only `CREATE`, so a `CREATE OR REPLACE` of a routine passed lint.
  It now reads the latest definition, and keeps the earlier grants when the replacement
  has no `granted_to`. It also checks that each function calls the routine of its comment.
- `listen` sends a payload that does not parse, and an error of the handler, to `onError`,
  or else to the `error` event of the client. Before, the error stopped the process.
- `completeNotification` raises when it finds no groups. An empty list means that the
  consumer confirmed first, or that another connection called it.
- `normalizeName` trims only ASCII white space, as PostgreSQL does. Names with other letters
  can lowercase differently, so use ASCII names.
- Only `logInsertWithRetry` accepts a null root.
- Not tested then: the notification forms 3 and 4, and the read of the groups when they did
  not fit. Two scenarios of `tests/sdk/consumer.feature` test them since 2026-12-21 (RFC 0047,
  "Notification forms 3 and 4").
