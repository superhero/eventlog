As the developer of a consumer, I want a consumer helper in the SDK that connects again after a
loss, so that a lost connection does not stop the consumption until a restart.

Now nothing connects again after a lost consumer connection (R6). The chaos consumer only
stops when its connection is lost. The SDK has no such helper.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md)
- **Next step:** Write the scenarios of the helper in `tests/sdk/` (SOP 0013).
- **Done when:** the SDK helper connects again with backoff as a new consumer, gives the
  side effect a stop signal, and its scenarios pass in `make check`.
- **Started:** 2026-12-19. The helper, its scenarios and its documents are done (RFC 0057,
  "Option G: the consumer helper"). Continue with the chaos consumer: use `startConsumer` in
  `tests/chaos/consumer.ts`, add the consumer ID to the messages of `protocol.ts`, and count
  each connection as a consumer in `run.ts`.
- **Estimate:**
  - Process time: about 50 minutes, and `make chaos`, which is unknown.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
    - `make check-sdk`: about 95 s (2026-12-19), 8 runs.
    - `make lint`: about 145 s, 4 runs. `make format`: about 71 s, 3 runs.
    - `make chaos`: unknown, 3 runs.
  - AI work: 400k to 700k tokens.

The helper costs nothing on the database (RFC 0057, option G).
