-- event: job scheduled
-- name: pacer
-- Keeps one pacer running. pg_cron never starts a second run of a job while one runs. With an
-- interval of seconds, it keeps one start ready while a run is longer than the interval, so the
-- next run starts immediately after the end of a run (RFC 0035, issue #32). After a run that ends
-- early, the next one starts one second after the start of that run, or later. A run still ends
-- after the setting pacer.run_length_seconds, which limits the memory of its session (RFC 0072).
SELECT
  cron.schedule ('pacer', '1 second', 'CALL consumer_queues_pace ()');
