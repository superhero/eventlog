As an operator, I want to change the body limit, the batch limit and the write retry pause as
settings, so that I do not need a new structure for each change.

Now these values are constants in the lineage. The benchmarks of RFC 0058 chose a table lookup
in each call: it is equally fit with the constant on an append and a batch of 100, and adds
16.6 µs to a conflict.

- **Source:** [RFC 0058](../../canon/rfc/0058-central-configuration.md), "Benchmark results
  (2026-12-11)"
- **Next step:** Add the three settings to the schema, and read each with a table lookup.
- **Done when:** the three values are settings, `make check` passes, and a capacity run of the
  change against the last full run of main shows no regression (SOP 0006).
- **Estimate:** 6 hours.
  - 3 hours: add the settings and the lookups, and the tests.
  - 3 hours: the quick capacity run and `make bench-compare`.
