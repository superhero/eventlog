# ADR A02: Stay deployable on Amazon RDS for PostgreSQL

Status: Accepted · 2026-11-10, revised 2026-12-02 (RFC 0049) and 2026-12-29 (RFC 0072)

## Context

Production will run on Amazon RDS, where AWS fixes the engine build, extensions and
settings.

## Decision

Use only what RDS provides. No custom engine builds, patches or changed compile-time
settings, in production or in local experiments.

**One exception (the developer, 2026-12-29):** the image has plv8 with our correction
(`patches/plv8-context-handle.patch`). Standard plv8 keeps memory for each call until the session
ends (RFC 0072). We assume that a release of plv8 will have the correction.

- The system does not need to support RDS until RDS has a plv8 with the correction.
- The memory that standard plv8 keeps is not a reason for a design, such as a limit, a renewal of a
  connection or an end of a run.
- Remove the patch when the pinned release has the correction.

## Consequences

Performance is solved through design, not by tuning the engine.

On RDS, the main user, a member of `rds_superuser`, is the setup administrator. It runs
only the part of the setup that needs more privilege than the log owner has: the roles, the
extensions, the schemas of the validators and of the partitions, the function that returns
the start time of each connection, and the database settings. It owns the extensions and that
function. The log owner owns each other object (ADR B04, RFC 0049). The function needs the
privileges of `pg_read_all_stats`. AWS documents that `rds_superuser` sees all connections in
`pg_stat_activity`, but no live instance confirmed that the main user passes the check of
the setup.
