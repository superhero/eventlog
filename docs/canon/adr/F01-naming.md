# ADR F01: One name per concept

Status: Accepted · 2026-11-08, revised 2026-11-29

## Context

Names had drifted between tables, columns, parameters and output.

## Decision

- A concept has the same name everywhere it appears.
- Names say what they hold and which domain they belong to.
- Names defined by external standards, such as PostgreSQL and JSON Schema keywords,
  are not changed.
- Contract strings are correct English.
- Events are grouped by aggregate, named in the singular for what they are about (for
  example `order`). An event is named for what happened, in the past tense. The root names
  the instance, for example `123` (RFC 0044).

## Consequences

Renames change code, contracts and tests together. Conventions are in SOP 0005.
