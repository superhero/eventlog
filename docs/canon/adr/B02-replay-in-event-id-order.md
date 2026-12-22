# ADR B02: Events replay in event_id order

Status: Accepted · 2026-11-10, revised 2026-11-12, consequences revised 2026-11-29 and
2026-12-22 (the sequence of RFC 0056)

## Context

Replay rebuilds state from the log (ADR B01). It gives the same result only if
events are applied in the order they originally took effect.

## Decision

- Events replay in `event_id` order.
- Within an aggregate, and within a consumer group for consumer coordination, that order is
  commit order.
- Across them, an event always comes after every event that its append could see.
  Unrelated concurrent writes do not wait for each other, and their relative order does
  not matter.
- A projection therefore depends only on its own event body, on events in the same
  aggregate or group, and on events that its append could see. Values decided at append
  time, such as matched groups or a selected consumer, are recorded in the event.
- Events are retrieved by identity, not scanned by aggregate.
- A replay chooses which events it includes, and can control whether side effects such
  as notifications happen again.
- A replay applies an event only to a state that does not record it yet. If the state
  already records the event, the replay fails. It never skips the event (developer).
- Values decided at append time are replayed as stored. Callers never supply them.

## Consequences

- Only the replay of the structure and the contracts is built, as a QA check. A full
  replay that chooses its events and switches side effects off is deferred.
- The order comes from the sequence `log_event_id` with a cache of 1, taken after the lock
  of the append (RFC 0056). It does not depend on the server clock. Exact commit order across
  aggregates would need logical decoding or commit timestamps (RFC 0014).
- A replay inserts the stored IDs, so it then moves the sequence above the highest ID.
