As the developer of a consumer, I want a time limit for `stop()`, so that a service with a hung
handler exits and its work follows the recovery mode.

Now `stop()` waits for the handler with no limit, and the application cannot abort the signal of
the helper. The handbook has no procedure for a hung consumer.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md), "Decision of
  questions 10 to 12"
- **Next step:** Add `stop({ timeoutMilliseconds })` to the SDK by SOP 0004 and SOP 0021.
- **Done when:**
  - After the limit, the helper aborts the stop signal and closes the connection. A test proves
    that the recovery mode then applies.
  - `stop()` with no limit does the same as now.
  - The handbook has the procedure for a hung consumer: find the work in the ongoing list, end
    the connection, and the recovery mode applies.
  - `make check` and `make chaos` pass.
- **Estimate:**
  - Process time: about 30 minutes.
    - `make check`: about 690 s (RFC 0066), 2 runs.
    - `make chaos`: 126 to 160 s (RFC 0057), 2 runs.
  - AI work: 150k to 300k tokens.
