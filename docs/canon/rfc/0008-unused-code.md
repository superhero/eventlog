# RFC 0008: Unused code

2026-11-09 · Developer and Claude Code

- **Finding:** the `underscore` dependency is unused; only avro-js's unbundled, deprecated
  validator needs it. `failure_raise`: see RFC 0006.
- **Outcome:** keep `underscore`. It was removed on 2026-11-18 and restored the same day: the
  Avro browser bundle loads the deprecated validator, which loads `underscore` when the
  bundle loads. A clean install could not build without it (RFC 0025, SOP 0012).
