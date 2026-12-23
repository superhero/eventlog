As an operator, I want the body limit, the batch limit and the write retry as build settings,
so that one config file holds them and no call reads a setting.

Now these values are constants in the lineage. The schema has two levels and no `build`
object. The developer decided on 2026-12-21 that they are build settings (issue #22).

- **Source:** [RFC 0058](../../canon/rfc/0058-central-configuration.md), "Build settings and
  runtime settings (2026-12-21)"
- **Blocks:**
  - `remaining-settings`
- **Next step:** The developer decides the open points of RFC 0058, "Open for the
  developer": the identifiers, the old config files, the render step and the capacity
  baseline.
- **Done when:**
  - The schema, the defaults and the loader have the objects `build` and `runtime`.
  - The body limit, the batch limit, the retry attempts and the retry pause are build
    settings.
  - Scenario 1 of RFC 0058, "Evidence", passes with a fixture that reads no file and no
    variable of the developer.
  - RFC 0058 lists each difference between the rendered definitions at the defaults and
    the definitions at the commit before the work starts. No difference adds work to a
    write path.
  - `make check` passes.
- **Estimate:**
  - Process time: about 40 minutes.
    - `make check`: about 10 minutes (RFC 0064), 4 runs.
  - AI work: 500k to 1,000k tokens.

If the developer keeps the capacity baseline, it is `capacity/main-2026-12-23.json`
(RFC 0061, "Capacity reference R"). Item `capacity-and-latency-on-reserved-cpus` is done.
