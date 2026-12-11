-- event: job scheduled
-- name: pacer
-- Runs the pacer each minute. pg_cron never starts a second run of a job while one runs, and
-- a run ends before the next minute (the setting pacer.run_length_seconds is at most 59), so one
-- pacer runs at a time (RFC 0035, RFC 0058).
SELECT
  cron.schedule ('pacer', '* * * * *', 'CALL consumer_queues_pace ()');
