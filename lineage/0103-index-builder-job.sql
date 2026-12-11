-- event: job scheduled
-- name: index builder
-- Runs the index builder every 10 seconds. The setting index_builder.interval_seconds changes
-- the interval: the setup appends its value after the lineage, and its projection reschedules
-- this job (RFC 0058). pg_cron never starts a second run of a job while one runs, so builds run
-- one at a time, in queue order (RFC 0031). An interval queues at most one run that comes due
-- during a build (G7).
SELECT
  cron.schedule ('index builder', '10 seconds', 'CALL concurrent_indexes_build ()');
