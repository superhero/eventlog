-- event: job scheduled
-- name: connection watcher
-- Starts the connection watcher each minute. The run loops until second 59 of the minute by default, with
-- a round each interval (RFC 0057, question 7). Each run reads the interval from the setting
-- connection_watcher.interval_ms (RFC 0058). pg_cron never
-- starts a second run of a job while one runs, and the watcher takes a transaction lock, so one
-- watcher runs at a time. One process each minute, not one each round, so an idle watcher
-- costs about 0.2 % of one core at 1000 consumers, not 1.1 % (RFC 0057, run e).
SELECT
  cron.schedule ('connection watcher', '* * * * *', 'CALL connections_watch ()');
