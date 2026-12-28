As the operator of an event log, I want the memory of a long database session to stay bounded, so
that a writer or a consumer that runs for days does not reach the memory limit.

Now a writer keeps 64.5 bytes for each append, and a consumer 264 to 281 bytes for each event. A
consumer with no plv8 call keeps 1.1 to 1.4 bytes for each event. The item was closed on 2026-12-26
with a workaround. The developer opened it again, and 0.1.0 waits for it.

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Plan of the research", and
  issue #31
- **plv8:** the cause is a handle that plv8 does not reset. A correction of four lines removes all
  growth from plv8. The developer decides on a pull request.
- **Next step:** Find why the step `plv8-memory` shows 1 to 3 bytes for each event with no plv8 call,
  and a test with no samples in the session shows almost none.
- **Done when:** the cause of each part of the growth is known, the parts that are not from plv8
  meet the limit L1 with no renewal, levels 1 and 2 passed, and the developer decided on the plv8
  part.
- **Estimate:**
  - Process time: `make check`: 10 to 15 minutes, 2 runs. The build of plv8 and the long runs:
    unknown.
  - AI work: unknown.
