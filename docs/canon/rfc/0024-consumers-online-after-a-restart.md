# RFC 0024: Consumers online after a restart

2026-11-17 · Developer and Claude Code · Outcome: connection identity built (ADR B05),
closures built (RFC 0026), RDS check open

Raised in RFC 0023.

## Problem

A consumer is online from its registration until it unregisters. After a restart of the
database, every connection is closed, but the consumers are still recorded as online. New
work then goes to consumers that are probably not connected.

## Open questions

- Is it safe to assume that no consumer is connected after a restart?
- What records the change: an event for each consumer, or one event for the restart?
- What starts it? PostgreSQL has no trigger that runs at start-up. A login event trigger
  (PostgreSQL 17 and later) runs at the first connection after the restart.
- What happens to their unconfirmed work: is it released, as on an unregister?

## Discussion, 2026-11-19 and 2026-11-20

- A restart is one case of a wider problem: being online has no link to a connection. A
  consumer that stops without unregistering also stays online.
- PostgreSQL has no trigger when a connection closes. A login event trigger runs only at
  the open. An advisory lock released at the close can be taken by any connection, so it
  does not prove which connection holds it.
- `pg_stat_activity` names each connection by its process ID and start time. The server
  sets both, and the pair is never used again. A client cannot fake it.
- The login is the owner of a consumer today (lineage 0012, 0014, 0022). Replicas that
  share a login can confirm, unregister or take over each other's consumers. Connection
  identity is a general question, not only a consumer question.

## Outcome so far

- **Decided, 2026-11-20:** each connection is recorded by a "connection registered" event, and
  every event references it (ADR B05). The connection owns the consumer that it
  registers. `consumers_is_online` reads whether that connection is still open. The
  answer is live state: it is never stored, and a replay does not ask it.
- **Developer:** record the connection as an event, and use its ID as the identity, also
  as the consumer ID. No registration again from a new connection: a new
  connection is a new consumer. Use a projection table and a foreign key from the event
  table. The lineage was to add the
  column, but PostgreSQL does not let a structure event alter the event table that it is
  inserted in. So the table and the column are in the kernel.
- **Open:**
  - ~~Detect consumers that are no longer online, and unregister them, so their work is
    released.~~ Done 2026-11-29: RFC 0026 built the closed-connection check, measured
    alone and in whole writes.
  - ~~The cost of the connection against no connection at all is not measured.~~ Closed
    2026-11-29: ADR B05 makes the connection mandatory, so there is no design without it
    to compare. Only the cache is measured (below).
  - The capacity benchmark confirms through the private routine for stand-in consumers, so
    its results are not comparable with earlier runs. Run since then (RFC 0027, RFC 0035).
  - RDS, checked from documents on 2026-11-20, not on a live instance:
    - `pg_read_all_stats`: the main user has it through `rds_superuser` and `pg_monitor`,
      without the ADMIN option. So the grant runs only when the owner lacks the role.
- **Login trigger, tried and dropped on 2026-11-20:** a login event trigger recorded each
  connection. It also ran for the failure recorder's loopback login, which waited on a
  table lock that the failing transaction held, so the call hung and the server
  restarted when the login was cut off. It would also fail every login on a read replica,
  and RDS documents no way to switch off a broken login trigger. The developer chose to
  record the connection on its first append instead, with no fallback and no error
  handling.
- **Connection cache, measured on 2026-11-20** (`make bench-micro`, 40 rounds, both designs
  alternated in one session, host load about 2). `connections_identify` caches the ID once
  its registration is committed. Against a lookup on each call:

  | Step                                    | Cache   | Lookup  | Lookup over cache, median (p25–p75) |
  | --------------------------------------- | ------- | ------- | ----------------------------------- |
  | Identify alone (isolated)               | 3.7 µs  | 89.9 µs | 22.7 (15.5–26.3)                    |
  | Whole append, in the database (overall) | 57.3 µs | 94.4 µs | 1.70 (1.50–2.13)                    |

  Outcome: keep the cache. Report: `.agents/benchmarks/micro/connection-cache-a.json`.
