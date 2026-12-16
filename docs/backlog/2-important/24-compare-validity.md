As the developer of this project, I want `make bench-compare` to judge each metric of a cell
only when its samples are valid, so that a cell with a limited generator or too few samples
does not pass as clean.

Now `compareReports` (`qa/capacity-core.js`) judges the rate and the CPU for each event of a
cell with no regard to the flags of its measurements. A cell with `generator_limited`, or with
`insufficient_p95_samples` or `insufficient_p99_samples`, gets no flag and shows as clean.

- **Source:** [issue #14](https://github.com/superhero/eventlog/issues/14); SOP 0006, step 3
- **Next step:** List the flags of a measurement that make each metric not valid, and write
  the rule in SOP 0006.
- **Done when:** each metric of a cell has a validity in the result of `compareReports`, a
  metric that is not valid shows as "not valid" with its reason, not as clean, and
  `qa/capacity-core.test.js` has a test for each flag.
- **Estimate:**
  - Process time: about 20 minutes.
    - `make check`: about 10 minutes (RFC 0064), 2 runs.
  - AI work: 60k to 120k tokens.
