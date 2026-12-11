# ADR A03: Validation is portable; no migrations during development

Status: Accepted · 2026-11-08, migrations 2026-11-09, revised 2026-11-12

## Context

Validation must work on any machine and in CI. No database has been deployed yet.

## Decision

- Project validation runs anywhere Docker runs. Personal infrastructure stays out of the
  project.
- Capacity is measured as workload curves, not judged against invented thresholds.
- Until a database is deployed, no migrations are written. A fresh database is the only
  supported setup, and structure events are changed in place.
- After the first deployment, a structure change is a new structure event (ADR B04).

## Consequences

How a kernel change reaches a deployed database is not decided yet (RFC 0020).
