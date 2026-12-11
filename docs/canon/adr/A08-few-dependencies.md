# ADR A08: Depend on as little as the job allows

Status: Accepted · 2026-11-18

## Context

Each dependency adds code to review, update and trust. Runtime packages are bundled into
the database and run inside every write. A package that is not used still costs updates
and audit findings. A weak tool chosen only to avoid a dependency costs more.

## Decision

- Add a dependency only when it is clearly the best tool for the job, and the platform or
  an existing dependency does not already do it well.
- Remove a dependency when nothing uses it.
- Runtime dependencies, which run in the database, need the strongest reason.

## Consequences

Each dependency has a recorded reason (RFC 0025). Adding, removing and reviewing follow
SOP 0012.
