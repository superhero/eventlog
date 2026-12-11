# ADR C02: Entry points are not affected by the caller's session

Status: Accepted · 2026-11-10, implemented 2026-11-12, isolation levels
2026-11-25, revised 2026-12-02 (RFC 0049), 2026-12-07 (RFC 0051), 2026-12-08 (RFC 0057)

## Context

Entry points run with the rights of the log owner (ADR C01). If they resolve names through the
caller's session, a temporary table or schema in that session changes what they read
and write. That happens deliberately, or by accident on a reused connection.

## Decision

- Nothing in a caller's session changes what an entry point reads or writes.
- Writers cannot create database objects.
- A session setting does not change how an entry point runs. JIT is off in each one
  (RFC 0042), and a planner setting it needs is a `SET` clause of the routine.
- Tests get isolation from separate databases, not from session redirection.
- Under REPEATABLE READ or SERIALIZABLE, an entry point that races another writer fails
  with SQLSTATE 40001, and the caller retries. It never writes a result from an old
  snapshot (RFC 0036, DL4; RFC 0038, B1).
- Three writes need READ COMMITTED, and fail with SQLSTATE 25000 under another level:
  - The registration of a contract without a version, through any append entry point
    (ADR D05). A replay gives the stored version, so the level check does not apply to it.
    The check runs in the version allocation, after the append lock. An older snapshot can
    miss a registration or removal that committed while the call waited, and no 40001
    shows it.
  - `consumers_unregister_other_with_retry` (RFC 0051). It refuses the level before any
    lock or other check. With an older snapshot, its online check would read an old state,
    and a race would fail late with 40001.
  - An append of an event of an idempotent contract, through any append entry point (RFC
    0057). The check of the root runs under the lock of the aggregate. An older snapshot
    does not see an event of the root that committed while the append waited, so the
    append would store a second one.

## Consequences

Callers can still use temporary tables for their own queries.
