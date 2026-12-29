As the operator of an event log, I want the memory of a long database session to stay bounded, so
that a writer or a consumer that runs for days does not reach the memory limit.

Now a writer and a consumer do not grow, because the image has plv8 with our correction. The pacer
grows by 16 bytes for each commit, because PostgreSQL does not free an empty list. The item was closed
on 2026-12-26 with a workaround. The developer opened it again, and 0.1.0 waits for it.

- **Source:** [RFC 0072](../../canon/rfc/0072-instrument-cost.md), "Plan of the research", and
  issue #31
- **plv8:** the cause is a handle that plv8 does not reset. A correction of four lines removes all
  growth from plv8.
- **Level 1:** `tests/pgtap/plv8-calls.sql` counts the plv8 calls of each operation.
- **Level 2:** passed on 2026-12-29. With the corrected plv8, no session grew in 1,000,000 events:
  a writer, batches, a consumer, several groups and a slow handler. All held one connection.
  On 2026-12-30 it also passed with the image: 1,000,000 appends, and 250,000 events of a consumer.
- **Decision (2026-12-29):** the image has the corrected plv8, and its memory is not a reason for a
  design. Support for RDS waits for a plv8 with the correction (ADR A02).
- **Removed (2026-12-29):** the end of each pacer run, and the option `renewAfterEvents` of the SDK.
- **PostgreSQL:** a correction of one word, two times, removes the growth of the pacer (RFC 0072,
  "PostgreSQL keeps 16 bytes for each commit in a procedure").
- **Next step:** The developer decides if the image gets PostgreSQL with this correction. It needs a
  build from the source package of Debian.
- **Done when:** levels 1 and 2 passed with the image, also for the pacer, and no code or document
  gives the growth as a reason for a limit, a renewal or an end of a run.
- **Estimate:**
  - Process time: `make check`: 10 to 15 minutes, 2 runs. The build of plv8 and the long runs:
    unknown.
  - AI work: unknown.
