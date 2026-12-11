# RFC 0004: Immutable contracts

2026-11-09 to 2026-11-10 · Developer and Claude Code · Outcome: ADR D02

- **Finding:** allowing UPDATE needs validator recreation, eviction notifications and a
  daily cache expiry, and can change the contract of stored events.
- **Developer:** UPDATE was for administrator corrections, but it costs too much. Delete only
  when unused. Removal must be an event, such as "schema removed", not a direct DELETE.
- **Outcome:** contracts never change; removal by event, only when unused (ADR D02).
