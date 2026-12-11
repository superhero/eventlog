As the developer of a consumer, I want a consumer helper in the SDK that connects again after a
loss, so that a lost connection does not stop the consumption until a restart.

Now nothing connects again after a lost consumer connection (R6). The chaos consumer only
stops when its connection is lost. The SDK has no such helper.

- **Source:** [RFC 0057](../../canon/rfc/0057-consumers-that-die-with-work.md)
- **Next step:** Write the scenarios of the helper in `tests/sdk/` (SOP 0013).
- **Done when:** the SDK helper connects again with backoff as a new consumer, gives the
  side effect a stop signal, and its scenarios pass in `make check`.
- **Estimate:** 1.5 days.
  - 2 hours: write the scenarios.
  - 6 hours: build the helper: keepalives, identify, listen, register, backoff and stop
    signal.
  - 2 hours: change the chaos consumer to use the helper, and update SOP 0010.
  - 2 hours: run `make check` and a review, and fix the findings.

The helper costs nothing on the database (RFC 0057, option G).
