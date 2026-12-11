# ADR D04: Contract names are normalized; events must match exactly

Status: Accepted · 2026-11-10, name rule 2026-11-25, terms 2026-11-29

## Context

People type names with varying case and spacing. Each event must match exactly one
contract.

## Decision

- Aggregate, event and group names are normalized when contracts, subscriptions and
  consumers are registered.
- An aggregate or event is words of `a`–`z`, `0`–`9`, `_` and `-`, with single spaces
  (RFC 0038). Registration rejects other names.
- Events must use the normalized names. Otherwise they match no contract.
- Subscription patterns are lowercased, each run of spaces becomes a dot, and the pattern
  is stored in the canonical `lquery` form.

## Consequences

Writers must send normalized names. Two spellings of one pattern are one subscription.
