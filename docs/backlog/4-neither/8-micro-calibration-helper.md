As the developer of this project, I want one helper that calibrates the calls of a micro
round, so that each new step uses the same method.

Now method change 3 of RFC 0061 asks for one helper. The lowest of 3 warm-up calls gives the
calls of a round. A round takes 1 s or more, with 2 warm-up rounds, 28 rounds or more, and a
balanced order. The calibration is only inline, in one step of `qa/microbench.js`.

- **Source:** [RFC 0061](../../canon/rfc/0061-isolated-benchmark-host.md), "Method changes",
  change 3
- **Next step:** Move the inline calibration of `qa/microbench.js` into a helper with a test.
- **Done when:** the helper exists with a test, SOP 0006 names it, and the inline calibration
  uses it.
- **Estimate:**
  - Process time: about 20 minutes.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
  - AI work: 40k to 80k tokens.

An older step moves to the helper only before it decides something (RFC 0061).
