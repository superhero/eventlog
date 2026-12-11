# RFC 0003: Subscription matching

2026-11-09 to 2026-11-10 · Developer and Claude Code · Outcome: ADR E01

- **Finding:** every publish evaluates the stream's regex patterns. Writers can register
  any regex, which then runs in other writers' transactions.
- **Proposal:** restrict patterns to wildcards; resolve matches into a
  `(stream, event, version) -> group` table when subscriptions or schemas are registered.
- **Developer:** the need is wildcards (all events, `foo.*.baz`), but regex flexibility may
  be kept. A routing cache was always planned; solve it once the model works.
- **Outcome:** regex for now; benchmark it against wildcards and a routing table
  (ADR E01). Earlier lookup benchmarks: RFC 0017.
- **Later outcome (2026-11-25):** `ltree` patterns and a routing table (RFC 0038, ADR A11).
