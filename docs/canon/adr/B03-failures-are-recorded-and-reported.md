# ADR B03: Failed writes are recorded and reported

Status: Accepted · 2026-11-10, revised 2026-11-28 (RFC 0041)

## Context

Diagnosing failures needs a durable record of what was attempted and why it failed. The
caller must still learn that it failed.

## Decision

- The caller receives the failure as a normal PostgreSQL error, with its original SQLSTATE
  and diagnostics. Failures are never hidden or turned into ordinary results.
- The server log is the record. PostgreSQL writes each error and its statement there. On
  RDS, the log goes to CloudWatch Logs.
- The log keeps its default content: no parameter values, because an event body can hold
  personal data.
- Transient failures, such as deadlocks and lock timeouts, are handled inside the write
  path where possible (ADR B01).

## Consequences

- A failure costs no extra connection or write. The database stores no failures.
- To find a failure, search the server log. The error message names the aggregate, the event
  name and the version, but not the body.
