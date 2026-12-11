As an operator, I want to change the body limit, the batch limit and the write retry (attempts
and pause) as settings, so that I do not need a new structure for each change.

Now these values are constants in the lineage. The benchmarks of RFC 0058 chose a table lookup
in each call: about 16.6 µs for one read, about 2 % of one append on sds-01.

- **Source:** [RFC 0058](../../canon/rfc/0058-central-configuration.md), "Benchmark results
  (2026-12-11)"
- **Blocked by:** the full capacity run of main on sds-01, `main-2026-12-11.json` (backlog
  `2-important/030-roots-capacity-bench.md`). The newest full run before it is from another
  host and cannot be the reference.
- **Next step:** Add the four settings to the schema, and read each with
  `system_setting_value`.
- **Done when:** the four values are settings, `make check` passes, and a quick capacity run
  against the full run of main shows no error and no large regression (SOP 0006). A quick run
  with a margin of 25 % cannot show a cost of 2 %; the isolated step is the evidence for that.
- **Estimate:** 10 hours.
  - 6 hours: the settings, and the lookups in the 14 lineage files that hold the retry, with
    the tests.
  - 4 hours: the quick capacity run and `make bench-compare`.

Read a limit one time for each call or batch, not for each item.
