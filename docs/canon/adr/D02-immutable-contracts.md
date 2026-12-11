# ADR D02: Contracts never change

Status: Accepted · 2026-11-10, terms 2026-11-29

## Context

A contract that changes after events were validated against it no longer describes them,
and every cached copy of it becomes wrong.

## Decision

- A contract is the agreed form of the events of one aggregate, event and version
  (RFC 0044). A registered contract is never modified. A changed contract is a new version.
- A contract is removed only by an event, and only if no event uses it. Its version stays
  allocated (ADR D05).

## Consequences

Stored events always match their contract, and cached contracts never go stale.
