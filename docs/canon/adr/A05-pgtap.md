# ADR A05: Database behavior is tested with pgTAP

Status: Accepted · 2026-11-10

## Context

The system's logic lives in SQL and PLV8 inside PostgreSQL. Tests outside the database
can only observe it indirectly.

## Decision

- Database behavior is tested with pgTAP: in the database, in SQL, on the same engine
  and extensions as production.
- pgTAP is the executable test suite, and the target for the specifications once they
  get a harness.

## Consequences

pgTAP is a development and QA tool. It is not installed in deployed databases (RFC 0018).
