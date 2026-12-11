# ADR A06: Query performance is observed with pg_stat_statements

Status: Accepted · 2026-11-10

## Context

Write latency is the core concern. Client-side benchmarks show how long a call takes, but
not which statements inside it cost the time.

## Decision

- pg_stat_statements is enabled wherever the system runs: locally, in QA and in
  production.
- It covers statements inside procedures and triggers, not only top-level calls, because
  that is where the work happens.
- Performance investigations and benchmarks use it to attribute server time to statements.

## Consequences

The same statistics are available locally and on RDS, where Performance Insights uses
them. Every benchmark measurement includes the statements that took its server time.
