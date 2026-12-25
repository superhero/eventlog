As an operator, I want the decided backpressure limits in the assignment, so that a consumer
group gets no more work than its consumers can process.

The limits are built, with no limit by default. In a group with limits, a finalization starts an
assignment pass. The cost for a group with no limits is not measured on the benchmark host.

- **Source:** [RFC 0069](../../canon/rfc/0069-lifecycle-measurements-and-backpressure-limits.md);
  issues [#25](https://github.com/superhero/eventlog/issues/25) and
  [#26](https://github.com/superhero/eventlog/issues/26)
- **Blocks:**
  - `backpressure-prefetch-benchmark`
- **Started:** 2026-12-25
- **Next step:** Run the `bench-micro` step `backpressure-limits` on sds-01, with the commands and the
  limits L1 to L3 of RFC 0069, "Benchmark: method and limits". Then record the result there.
- **Done when:** each acceptance criterion of issues #25 and #26 that the decision keeps has a
  tagged scenario with a pgTAP test or a probe, `make check` and `make chaos` pass, and the
  control of the `bench-micro` step of the change is from 0.98 to 1.02.
- **Estimate:**
  - Process time: the `bench-micro` step, 2 runs, unknown.
  - AI work: 30k to 60k tokens.
