As an operator, I want to know if a graceful stop, a hung consumer or the dead letters need
more tools, so that options B, F and H get built only for a need.

Now `make chaos` does not cover a graceful stop, a restart of the server, a hung consumer or
long side effects. RFC 0057 builds F and H only if a chaos test shows a need. Option B, a time
limit on confirmed work for a hung consumer, stays open (ADR E04).

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md)
- **Next step:** Write the scenarios of a graceful stop and a hung consumer in
  `tests/chaos/consumers.feature` (SOP 0013).
- **Done when:** the scenarios pass in `make chaos`, and RFC 0057 records for B, F and H a
  need or no need, from their results.
- **Estimate:** 1 day.
  - 2 hours: write the scenarios.
  - 4 hours: build their steps in `tests/chaos/`.
  - 1 hour: run `make chaos`, and decide with the developer.
  - 1 hour: record the decision in RFC 0057.

F adds an entry point that gives back confirmed work that did not start. The SDK helper
`startConsumer` has a `stop()` with no time limit: a handler that does not end blocks it. A
time limit belongs to option F. H adds a handled
reason, a bulk handle and an alert on open dead letters.
