# RFC 0018: PostgreSQL extensions

2026-11-10 · Developer and Claude Code · Outcome: ADR A05, A06, A07 (A07 superseded by RFC 0041)

- **Developer:** the solution includes pgTAP and pg_stat_statements. pgvector, hstore and
  ltree are being considered (local note in `.agents/notes/`).
- **Current state:** pgTAP 1.3.4 exists only in the QA image and is created by the QA
  harness. pg_stat_statements ships with PostgreSQL but is neither preloaded nor created.
- **Reviewer's understanding of why:**
  - pgTAP: the logic lives in SQL and PLV8, so it is tested in the database, in SQL, on
    the same engine as production. It is already the executable test suite, and it is the
    natural runner for the Gherkin specifications once a harness exists.
  - pg_stat_statements: write latency is the core concern. Benchmarks measure from the
    client; this attributes server time to individual statements, the same way locally,
    in QA and on RDS, where Performance Insights builds on it.
- **Reviewer:** most of the work now happens in procedures and triggers, and will happen
  even more once projections are triggers (ADR B01). The default `track = top` only
  records the top-level CALL, so `pg_stat_statements.track = all` is needed to see the
  statements inside them.
- **Answers:**
  - pgTAP stays a QA tool for development; it is not installed in deployed databases.
  - Benchmark reports include a pg_stat_statements snapshot, since it improves the output.
    The first smoke run showed it does: for single-writer appends, validation took about
    23% of server time, the foreign-key check about 5% and the stream lock about 2%.
- **RDS parameter group:** `shared_preload_libraries` includes `pg_stat_statements`
  (preloaded by default) and `pg_stat_statements.track = all` (default `top`).
- **Outcome:** ADR A05 and A06. The procedure for future extensions is SOP 0008.
- **dblink (2026-11-12):** added for failure records (RFC 0006, ADR A07). Contrib, so it is
  in both images. Amazon RDS supports dblink 1.2 on PostgreSQL 18. No preloading or
  parameter group setting is needed.
