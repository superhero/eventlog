# RFC 0005: Validator naming

2026-11-09 · Developer and Claude Code · Outcome: ADR D03

- **Finding:** version, event and stream are concatenated without separators and cut to 63
  characters, so keys collide (`ab`+`c` vs `a`+`bc`; event `1x` v1 vs `x` v11).
- **Developer:** names must stay readable and derivable on every write. Worried that hashing
  multiplies latency.
- **Proposal:** cache by the raw key (version, event and stream joined with `chr(31)`,
  which constraints already forbid in names). A hit costs one concatenation, less than
  today. Only a miss derives `v{version}_{readable prefix}_{short hash}`, for example
  FNV-1a.
- **Outcome:** unique readable names (ADR D03). Proposal to evaluate with the latency
  workloads.
- **Developer (2026-11-19):** the name must be recognizable and fast to compose. Put an
  underscore between the version, the event and the subject. No hash.
- **Outcome:** `v{version}_{event}_{subject}`, each part with only letters and digits, cut
  at 63 characters. The underscore marks each boundary, so `ab` + `c` and `a` + `bc` get
  their own names. Keys that differ only in punctuation, or after 63 characters, still
  share a name: registration rejects the second key, as before. The cost is the same
  join, replace and cut. ADR D03 revised. The cache proposal is not needed.
