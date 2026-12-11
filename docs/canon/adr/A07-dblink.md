# ADR A07: Failure records use a separate connection through dblink

Status: Superseded by RFC 0041 · 2026-11-28 (accepted 2026-11-12)

A failed write is no longer stored in the database. The server log is the record, so
`dblink` is removed (ADR B03).

## Context

A failed write must be recorded and then raised (ADR B03). The raise rolls back the
caller's transaction, and PostgreSQL has no autonomous transactions. On Amazon RDS, the
supported way to commit work outside the current transaction is `dblink` (ADR A02).

## Decision

- The `dblink` extension is part of the deployed system.
- Failure records are written over a `dblink` connection to the same database, by a login
  that can only record failures.

## Consequences

Recording costs a connection for each failure, and only on the failure path. The
connection target is part of deployment: on RDS it must reach the instance itself.
