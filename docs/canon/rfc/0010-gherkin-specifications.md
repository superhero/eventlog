# RFC 0010: Gherkin specifications without a harness

2026-11-09 · Developer and Claude Code · Outcome: ADR A10, SOP 0013

- **Finding:** about 2,700 lines of Gherkin have no harness, while pgTAP runs.
- **Developer:** intentional. Tests follow once the model skeleton is aligned.
- **Outcome:** keep them. Revisit when the model is aligned. Never report them as passing.
- **Finding (2026-11-18):** the behavior built on 2026-11-18 has pgTAP tests or probes,
  but no scenarios: grouped validation errors, and the loopback with TLS off and required.
- **Developer:** the feature files are part of the documents. What is built must be
  covered by scenarios, so the developer can check that the expected outcomes are covered.
- **Outcome:** ADR A10 and SOP 0013. SOP 0005 updates the feature files with each change.
  The missing scenarios are the first item of the next walkthrough.
- **Review of SOP 0013 (2026-11-18, reviewer agent at high effort):** coverage could not be
  reviewed in either direction, scenarios had drifted from the code, and the SOP gave no
  method to find the outcomes. Outcome: each scenario carries a tag that names its test
  (`@pgtap:`, `@qa:`, `@untested`, `@planned`), with a coverage check in SOP 0013. Next:
  tag the existing scenarios, then move the check into `make lint`.
- **Tagging pass (2026-11-18):** 292 scenarios in 16 files. Each pgTAP file and probe is
  named by a tag. `make lint` checks the coverage. About 116 tags are `@untested` (built,
  no test proves it). Two are `@planned`: the paired cached and uncached windows of
  `event-latency.feature`, and the engine comparison of `schema-validation-latency.feature`
  have no runner. New files: `replay.feature`, `structure-from-events.feature`.
- **Latency runner (2026-12-03, commit `92a6107`):** `make bench-latency` runs the two
  `@planned` rules, now tagged `@qa:latency`. No feature has `@planned` or `@untested`
  now. SOP 0006 and SOP 0013 say so.
- Drift fixed in the pass, for example: consumers register and unregister through entry
  points, not appended events; the capacity feature said confirmation was not built; the
  access-control feature listed routines that no longer exist.
- Some tagged scenarios have a step that their test does not check. **Developer:** mark
  them with their own label. Outcome: `@partial` with the test tag, and a
  `# Not checked:` comment that names the steps. `make lint` requires both. 15 scenarios.
- **Developer:** do not write the missing tests yet. The tagged scenarios are the
  preparation: they list what is to be tested and confirmed later.
