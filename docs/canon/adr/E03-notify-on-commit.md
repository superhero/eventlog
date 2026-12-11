# ADR E03: Consumers are notified when an event commits

Status: Accepted · 2026-11-10, revised 2026-11-29, 2026-12-07 (RFC 0051)

## Context

Push delivery (ADR E02) needs a signal that reaches the consumer without polling.
Proving this model is a goal of the project.

## Decision

- An assigned consumer is notified once per event, when the event commits, and never for
  a rolled-back event.
- The notification says which groups it is for, and carries the event or enough to fetch
  it by identity.
- A consumer that another connection unregisters is notified when the unregistration
  commits. The payload is a JSON object, so the consumer can tell it apart from work
  (RFC 0051, SOP 0010).

## Consequences

PostgreSQL serializes the commits of all notifying transactions.
