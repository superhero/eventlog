# ADR B01: The log is the source of truth

Status: Accepted · 2026-11-10, aligned 2026-11-12, renamed 2026-11-29

## Context

The project follows event sourcing (Greg Young, Martin Fowler). State must be
rebuildable, unchanged or altered, from the history of what happened.

## Decision

- Clients only append events. Every other piece of state, such as contracts, consumers,
  subscriptions and queues, is derived from events.
- The log is the one ordered record of all events (RFC 0044). A failed write never became
  an event, so the PostgreSQL server log records it, not the log (ADR B03).
- Clients do not deal with retries, lock waits or transient failures; the write path does.

## Consequences

- Every derived state must be reproducible from the log (ADR B02).
- Contracts for the system's own events must exist before the first such event.
- Permissions are expressed in terms of which events someone may append.
