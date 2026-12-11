# RFC 0014: Replay order

2026-11-10 · Developer and Claude Code · Outcome: ADR B02

- **Finding:** order is guaranteed only within a stream. A missing `(stream, event_id)`
  index was also raised.
- **Developer:**
  - Events are read only by ID, like a hashmap, so no stream index is needed.
  - Order exists so streams can be replayed to rebuild the same or an altered state, as in
    event sourcing (Greg Young, Martin Fowler).
  - Replay should follow commit order across streams, without one lock over all writes;
    projections keep consistency through their own transactions.
  - Which events a replay includes, and so whether notifications repeat, is chosen per
    replay.
- **Reviewer:** a transaction cannot know its own commit time, so order must be recorded
  after commit. Candidates: `track_commit_timestamp` copied into the event row (lost once
  the transaction ID is frozen), or logical decoding (exact commit order). Row locks keep
  projections consistent but do not define a replay order.
- **Outcome:** ADR B02. Mechanism open.

## Decision (developer, 2026-11-12)

- **Reviewer:** `event_id` already orders every event after the events its append could
  see, because a visible event committed before the reading transaction generated its
  ID. Since RFC 0019, decisions taken at append time (groups, selected consumer) are
  recorded in the events, so concurrent unrelated writes need no relative order.
- **Options:** A, keep `event_id` order and state the dependency rule; B, commit
  timestamps copied after commit; C, logical decoding.
- **Outcome:** A. ADR B02 is revised. SOP 0004 checks the rule for each new system event.
  `qa/replay-order.js` checks four dependency rules over the events that the probes wrote
  from several sessions. B and C remain for an exact cross-subject commit order, if a
  consumer ever needs it.
