As the developer of this project, I want the tests to count the attempts of each consumer entry
point with a retry, so that a wrong number of attempts fails `make check` on any machine.

Now `qa/transactions.js` proves only that a call with a lock timeout of 100 ms lasts 300 ms or
more. A slow machine gives the same time with two attempts, and four attempts pass too. No test
proves that an append succeeds on a later attempt: `qa/write-api.js` releases the lock after
150 ms. The scenarios have the tag `@partial`.

- **Source:** [RFC 0066](../../canon/rfc/0066-deterministic-tests.md), "Findings and
  decisions", item 4; `tests/pgtap/write-retry.sql`; `tests/event-transactions.feature`
- **Next step:** In `tests/pgtap/write-retry.sql`, make the fixture fail only the first
  attempts of an append, and add a fixture for the events of the consumer entry points
  (SOP 0021, step 3).
- **Done when:** pgTAP counts three attempts for SQLSTATE 55P03 of each consumer entry point
  with a retry, and proves one append that succeeds on attempt 3. The scenarios have no
  `@partial` for the number of attempts. `make check` passes.
- **Estimate:**
  - Process time: about 20 minutes.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
  - AI work: 60k to 120k tokens.
