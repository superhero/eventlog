As the developer of this project, I want to decide the backpressure limits of the consumers, so
that a build of the limits has one agreed design.

Now a consumer gets one unconfirmed queued event in a group, and no limit applies to the
unfinished or the ongoing work. Issues #25 and #26 propose the limits, and RFC 0069 gives the
options with one recommendation each.

- **Source:** [RFC 0069](../../canon/rfc/0069-lifecycle-measurements-and-backpressure-limits.md);
  issues [#25](https://github.com/superhero/eventlog/issues/25) and
  [#26](https://github.com/superhero/eventlog/issues/26)
- **Blocks:**
  - `backpressure-limits-build`
- **Next step:** The developer decides questions 1 to 8 of RFC 0069.
- **Done when:** RFC 0069 records a decision for each of questions 1 to 8.
- **Estimate:**
  - Process time: about 3 minutes.
    - `make lint`: 189 s (commit 039885e), 1 run.
  - AI work: 40k to 80k tokens.
