# RFC 0017: Subscription lookup benchmarks

2026-11-10 · Developer and Claude Code · Relates to: ADR E01

Summary of the reports in the local `.agents/benchmarks/consumer-subscriptions/` (raw data
stays there during development; the benchmarks will later feed the QA and test suite).
Synthetic fixtures with prepared generic plans and counterbalanced rounds; median server time.

- **Distinct-pattern matcher (current):** deduplicates the stream's patterns before matching.
  A wide stream with 320,000 subscriptions tests 64 patterns instead of every row.
  Misses: about 16 ms vs about 370–400 ms for the original GROUP BY. Not fastest
  everywhere: grouped arrays win on some stream misses and dense matches.
- **First join version:** 64 index scans and about 446 ms for a dense match. The `IS TRUE`
  membership form gives a hashed subplan instead. That is a measured plan choice, not an
  optimizer guarantee.
- **Extra CTEs:** materializing `has_matches` gave no gain. Materializing
  `matching_subscriptions` spilled to disk and rose from about 56 ms to about 80 ms. Only
  the pattern CTEs are materialized.
- **Limits:** synthetic pattern mixes; production subscriptions with mostly unique patterns
  need their own measurement. Verified on local PostgreSQL 18.6, not on RDS.
