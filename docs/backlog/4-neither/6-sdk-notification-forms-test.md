As the developer of a consumer, I want each notification form of the SDK tested, so that
`completeNotification` reads the values that a large notification leaves out.

Now `tests/sdk/` has no scenario for form 3 (the names left out) and form 4 (the groups left
out) of `src/sdk/notifications.ts`. The read of the groups when they did not fit is also not
tested. A probe needs a payload above 8000 bytes without the body.

- **Source:** [RFC 0046](../../canon/rfc/0046-typescript-sdk.md), "Not tested";
  [RFC 0047](../../canon/rfc/0047-executable-sdk-features.md), "Not done"
- **Next step:** Write the two scenarios in `tests/sdk/consumer.feature` (SOP 0013).
- **Done when:** one scenario for each form, with a payload above 8000 bytes, passes in
  `make check`.
- **Estimate:**
  - Process time: about 30 minutes.
    - `make check`: about 10 minutes (RFC 0064), 3 runs.
  - AI work: 60k to 120k tokens.
