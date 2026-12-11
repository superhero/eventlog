# ADR A12: Scheduled work uses pg_cron, with one event database per cluster

Status: Accepted · 2026-11-25, revised 2026-11-29, 2026-12-02 (RFC 0049) and 2026-12-09 (RFC 0058)

## Context

Some work must run after a commit, or on a schedule, inside the database (RFC 0031,
RFC 0035). PostgreSQL has no hook after a commit. On Amazon RDS, pg_cron is the supported
scheduler. It runs jobs in one database of a cluster, which `cron.database_name` names.

## Decision

- The `pg_cron` extension is part of the deployed system, at the RDS version (1.6.7), with
  background workers.
- Each event database has its own cluster. Environments that need more databases use more
  containers, not more databases in one cluster.
- Jobs are structure events (ADR B04), so a replay schedules them too. QA compares the
  jobs of the replay with the jobs of the source.
- pg_cron runs each job as the role that scheduled it. The log owner schedules the jobs,
  so they run as the log owner. No client logs in as the log owner, so the jobs need the
  background workers.
- PUBLIC has no access to the schema `cron`. The log owner gets USAGE on it, and DELETE on
  `cron.job_run_details`. The row security of pg_cron limits both to the jobs of the log
  owner.
- The log owner gets EXECUTE on `cron.alter_job`, because a setting of the kind `SCHEDULE`
  changes the interval of a system job (RFC 0058). pg_cron lets a role that is not a
  superuser change only its own jobs, so the log owner can change only the jobs of the log.
  The setup stops when the log owner cannot call it.

## Consequences

QA fails if the version or the settings change. Benchmarks that copy template databases
turn job runs off. No live RDS instance confirmed yet that pg_cron uses background
workers there (RFC 0049).
