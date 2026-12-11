# ADR D01: JSON Schema by default, Avro supported

Status: Accepted · 2026-11-10

## Context

Avro is a common format for event contracts, and producers can require it. Existing
contracts are JSON Schema.

## Decision

- Each contract is either JSON Schema (the default) or Avro, chosen when it is registered.
- Events are stored the same way whatever the format.
- Existing contracts need no conversion.

## Consequences

On the warm write path Avro and JSON Schema perform alike (RFC 0016).
