# RFC 0015: Caller session isolation

2026-11-10 · Developer and Claude Code · Outcome: ADR C02

- **Finding:** entry points run as the owner but resolve names through the caller's search
  path. A temporary `consumer_groups` or `consumers` table routes permanent events to
  groups that never subscribed, or to any consumer. A table left on a pooled connection
  does it silently. A writer with CREATE on a schema could shadow a function and run it
  as the owner.
- **Developer:** at first: callers are trusted and the flexibility is intended. After
  discussion: the gap must close, but tests still need isolation.
- **Outcome:** entry points are unaffected by the caller's session; writers cannot create
  objects; tests use separate databases (ADR C02).

## Implementation (2026-11-12)

- A probe reproduced the gap before the fix: a caller's temporary `event_streams` table
  captured an appended event. The entry point returned an `event_id`, and the event never
  reached the stream.
- `sql/7-access-control-black-list.sql` sets `search_path = public, pg_temp` on every
  SECURITY DEFINER routine in the schema, so a routine added later is pinned too. Triggers
  and functions called inside use the same path.
- Tests: `qa/write-api.js` (temporary `event_streams` and `consumer_groups`) and
  `tests/pgtap/session-isolation.sql`.
- Cost: `make bench PROFILE=capacity`, `c02-search-path.json` against `step4-group-lock.json`.
  Throughput ratio median 1.01, range 0.91 to 1.12, inside the spread between repetitions. No
  measurable cost.
