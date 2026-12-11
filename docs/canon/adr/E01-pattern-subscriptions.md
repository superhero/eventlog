# ADR E01: Subscriptions select events by pattern and version

Status: Accepted · 2026-11-10, patterns decided 2026-11-25, version patterns 2026-11-25, terms 2026-11-29

## Context

Groups must be able to subscribe to many events at once, and to events that do not
exist yet.

## Decision

- A subscription has an `lquery` pattern for the aggregate, the event and the version
  (ADR A11, ADR D05, RFC 0038). `2.*` selects each 2.x version.
- Subscriptions can target future events and versions.
- Subscribing and unsubscribing are events (ADR B01).
- Matches are resolved into routes when a subscription or a contract is registered, not
  when an event is published. The routes are projections, so a replay builds them again.
- An aggregate is a system aggregate when its first word is `system`, for example
  `system contract` (RFC 0044). Clients cannot register a contract or append an event of
  any other aggregate that starts with that word.
- System aggregates get no routes. A pattern such as `system.*` is accepted, but routes
  nothing.
- A subscription does not select by root (RFC 0044).

## Consequences

- A publication finds its groups with one index lookup, and patterns cost nothing there.
- A registration costs a match against each contract or each subscription of that version.
- A pattern runs only in the transaction that registers it, not in other writers' work.
