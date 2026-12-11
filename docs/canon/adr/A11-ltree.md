# ADR A11: Subscription patterns use the ltree extension

Status: Accepted · 2026-11-25

## Context

Subscriptions need word-level wildcards on the aggregate and the event (ADR E01).
PostgreSQL has no built-in wildcards of this type. Regular expressions are searches, and
they are case-sensitive (RFC 0036, E4). On Amazon RDS for PostgreSQL 18, `ltree` 1.3 is the
only extension that matches one name against many word patterns (RFC 0038).

## Decision

- The `ltree` extension is part of the deployed system. It is a contrib extension and needs
  no preloading.
- A subscription pattern is an `lquery`. A name becomes a path with each space as a dot.
- Nothing is granted to the writer roles. Only the routing projections use `ltree`.

## Consequences

QA fails if the extension or its version changes. Pattern syntax follows `ltree`, so the
separator is a dot and a word has only letters, digits, `_` and `-` (ADR D04).
