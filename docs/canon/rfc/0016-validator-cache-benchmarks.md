# RFC 0016: Validator cache and engine benchmarks

2026-11-10 · Developer and Claude Code · Relates to: ADR D01, D03 · Outcome: ADR A09

Summary of the reports in the local `.agents/benchmarks/event-writes/` (raw data stays there
during development; the benchmarks will later feed the QA and test suite).
Setup: PostgreSQL 18.6, plv8 3.2.4, Ajv 8.20.0, avro-js 1.12.2, 8 CPUs; seven workloads
(1–4 writers, same or different streams, with and without a 250 ms held lock); four
alternating pairs of three-second windows.

- **Cache vs no cache (Ajv):** paired ratios 0.97–1.02. No measurable end-to-end gain from
  the session cache. These runs include insert, commit and transport; they do not isolate
  validation time.
- **Avro vs Ajv (warm):** paired ratios 0.96–1.05. No consistent winner. Cold-backend cost
  and binary storage were not measured. Registration was not measured here; RFC 0038,
  "Registration cost", measures one registration of each kind.
- **Validity:** all runs within the provisional limits, except four Avro comparisons with
  too much spread. No failed calls; over 2 million committed events verified.
- **Unsourced figures** (closed 2026-11-18): the code comments claimed about 3 times (cached
  lookup plus validation) and 23 times (Map against `find_function`) faster, without a
  report.
- **Whole writes, with and without the cache** (`b21` to `b24`, run as cache, cache, no
  cache, cache): no difference outside the drift between the cache runs. Other sessions
  raised the machine load from 3 to 6 during the runs, and the database CPU time for each
  event rose by about 40 % with the same code.
- **Isolated** (`make bench-micro`, reports `m04` to `m07` in `.agents/benchmarks/micro/`):
  one session, both designs alternating in 40 short rounds after 5 warm-up rounds, so a
  cold start is not measured. Ratios are the median and the middle half of the rounds:

  | Step            | With cache           | Without cache                | Without ÷ with        |
  | --------------- | -------------------- | ---------------------------- | --------------------- |
  | Validation call | 5.8–6.2 µs           | 7.3–7.6 µs                   | 1.17–1.23 (1.07–1.32) |
  | Lookup only     | 0.016 µs (`Map.get`) | 1.4–2.4 µs (`find_function`) | 81–150 (51–170)       |

- **Developer:** compare the cached step in isolation. The rest of a write changes over time.
- **Outcome:** keep the session cache. It makes validation about 1.2 times faster. The
  comments now cite these figures. The "x3" claim was too high, and "x23" too low.
- **Developer:** the cache is clearly faster, so keep it. Benchmarks must report isolated
  and overall results. Outcome: ADR A09.
- **First `make bench-latency` run (2026-12-03, commit `1a887df`, report
  `.agents/benchmarks/latency/2026-12-03T01-32-17.290Z.json`):** the same seven workloads
  and four alternating pairs, with a new copy of a template database for each window. The
  database had 0.5 CPU and 1 GiB. The run took 12 minutes. All comparisons were conclusive.
  - Whole writes, cached against `find_function` on each append: median throughput ratios
    1.13 to 1.23. This is a measurable gain, unlike the runs `b21` to `b24`. The cause of
    the difference is not known yet.
  - Avro against Ajv, cached: median throughput ratios 0.94 to 1.03. Still no consistent
    winner.
