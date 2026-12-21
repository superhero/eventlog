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
- **Started:** 2026-12-21
- **Estimate:**
  - Process time: about 80 minutes.
    - `make chaos`: 77 to 121 s now (RFC 0057), about 3 to 5 minutes with the new
      scenarios; about 9 runs while the steps are built, 4 mutation runs and 3 runs in a row.
    - `make lint`: about 165 s (RFC 0064), 5 runs.
  - AI work: 550k to 900k tokens, with the plan and the reviews. Option G used 760k.

F adds an entry point that gives back confirmed work that did not start. The SDK helper
`startConsumer` has a `stop()` with no time limit: a handler that does not end blocks it. A
time limit belongs to option F. H adds a handled
reason, a bulk handle and an alert on open dead letters.
