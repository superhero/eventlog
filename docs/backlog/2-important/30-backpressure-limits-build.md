As an operator, I want the decided backpressure limits in the assignment, so that a consumer
group gets no more work than its consumers can process.

Now no limit applies to the unfinished or the ongoing work of a consumer, and a finalization
starts no assignment pass.

- **Source:** [RFC 0069](../../canon/rfc/0069-lifecycle-measurements-and-backpressure-limits.md);
  issues [#25](https://github.com/superhero/eventlog/issues/25) and
  [#26](https://github.com/superhero/eventlog/issues/26)
- **Blocked by:**
  - `backpressure-limits-decision`
- **Blocks:**
  - `backpressure-prefetch-benchmark`
- **Next step:** Build the decided limits by SOP 0004, SOP 0002, SOP 0011 and SOP 0021.
- **Done when:** each acceptance criterion of issues #25 and #26 that the decision keeps has a
  tagged scenario with a pgTAP test or a probe, `make check` and `make chaos` pass, and the
  control of the `bench-micro` step of the change is from 0.98 to 1.02.
- **Estimate:**
  - Process time: about 50 minutes, and one run that is unknown.
    - `make check`: about 690 s (RFC 0066), 4 runs.
    - `make chaos`: 126 to 160 s (RFC 0057), 2 runs.
    - The `bench-micro` step: unknown, 1 run.
  - AI work: 600k to 1,200k tokens.
