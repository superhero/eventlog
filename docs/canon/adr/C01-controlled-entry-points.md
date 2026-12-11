# ADR C01: Writers act only through controlled entry points

Status: Accepted · 2026-11-08, revised 2026-12-02 (RFC 0049)

## Context

Validation, ordering and the retry of transient failures only hold if nobody can bypass them.

## Decision

- Applications and people change data only through entry points that enforce those
  rules. They have no direct table access.
- Each application or person has its own login identity, granted the permissions it needs.
- The setup administrator runs the part of the setup that needs more privilege than the
  log owner has. Then the setup switches to the log owner, which creates and owns every
  object, the entry points too (ADR B04).
- The setup fails immediately on any error.

## Consequences

Anything new is private unless it is deliberately exposed.
