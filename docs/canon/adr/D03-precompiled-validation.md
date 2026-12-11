# ADR D03: Contracts are compiled once and reused

Status: Accepted · 2026-11-08, revised 2026-11-19

## Context

Every event is validated when written. Compiling a contract on each write is too slow.

## Decision

- A contract is compiled when it is registered and kept in the database.
- Writers reuse compiled contracts, so the cost of a write is the validation itself.
- Each compiled contract has a readable name, composed from its key on each write, without
  a lookup.
- A registration whose name another key already has is rejected. A contract never uses
  the validator of another key.

## Consequences

Two keys share a name only when they differ in punctuation, or after 63 characters. The
second of them cannot register (RFC 0005). Reusing compiled contracts
within a session makes validation about 1.2 times faster in isolation. The difference in
whole writes is too small to measure (RFC 0016, ADR A09).
