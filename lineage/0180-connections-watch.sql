-- event: procedure created
-- name: connections_watch
-- The connection watcher: the system job starts it each minute, and it loops until a second of
-- that minute, as the pacer does: the build setting connection_watcher.end_second, 59 by default
-- (lineage 0181, RFC 0057, question 7, RFC 0058). Without it, a group with
-- no new events or registrations keeps the work of a closed consumer until its next one (RFC
-- 0027). Each round calls the assignment of waiting work for each group of
-- consumers_closed_groups, in name order. The assignment runs the closure. The closure
-- recovers the work or makes it a dead letter, as the recovery mode and limit say. Then the
-- assignment gives the waiting work to the online consumers. They get their notifications at
-- the commit. Then the round sleeps for the interval `every`. The job gives no interval, so a run
-- reads the setting connection_watcher.interval_ms at its start (RFC 0058). A test gives it.
-- - One process each minute, not one each round: the start of a process of pg_cron costs
--   about 10 ms of CPU, and an idle round about 0.1 to 1 ms (RFC 0057, run d).
-- - The run ends at that second of the minute in which it started, at most 59, so it ends before
--   the next run starts. The last round runs at the end, so by default the gap between two runs is
--   about 1 second and the start of the next run. A test gives `run_for`: then the run ends after that time,
--   and with zero it runs one round.
-- - The interval must be at least 100 ms, so a wrong value cannot make the loop use much CPU.
-- - An idle round appends nothing, so its connection is not recorded (ADR B05).
-- - Each group is one transaction: the run commits before each group after the first, and at
--   the end of each round. The assignment of one group can lock other groups of the closed
--   consumer, so one transaction for two groups could hold a later group while it waits for
--   an earlier one (RFC 0036). The sleep is a transaction of its own, so the next round reads
--   a new clock.
-- - A failure of the scan or of a group is logged once in a run, and the run goes on with the
--   next group or round (ADR B03). A failure of the delete of old run rows gives a warning in
--   each run.
-- - A transaction lock makes a second run return at once while one runs, so a slow run cannot
--   stack. pg_cron also starts no second run of a job while one runs. A manual call that holds
--   the lock when the job starts its run gets the minute of the job: the run of the job
--   returns, and no run watches after the manual call ends, until the next minute.
-- - In a procedure, a new transaction starts at once after each COMMIT. So the run takes the
--   lock at its start and again after each COMMIT, and returns if it cannot. The lock is then
--   held through each group and each sleep, until the next COMMIT. Each COMMIT and each abort
--   releases it, so an error or a cancel leaves no lock, also in a long session. A test stops
--   a running run in this way: it takes a session lock on the same key, which waits for the
--   next COMMIT of the run, and holds it until the run ends.
-- - With `run_for` zero and one group or less, the run makes no COMMIT. The lock is then
--   released when the CALL ends, or in a transaction block when the block ends.
-- - An idle round makes 2 try-locks: after the COMMIT before and after the sleep.
-- - The pacer only paces. Both take the group lock, so they wait for each other.
-- Not SECURITY DEFINER: such a procedure cannot commit. pg_cron runs it as the owner.
CREATE PROCEDURE connections_watch (every INTERVAL DEFAULT NULL, run_for INTERVAL DEFAULT NULL)
LANGUAGE plpgsql
AS $$
DECLARE
  started TIMESTAMPTZ := pg_catalog.clock_timestamp();
  ending TIMESTAMPTZ := COALESCE(started + run_for, pg_catalog.date_trunc('minute', started) + build_setting ('connection_watcher.end_second') * INTERVAL '1 second');
  watched TEXT;
  closed_groups TEXT[];
  position INTEGER;
  scan_reported BOOLEAN := FALSE;
  reported TEXT[] := '{}';
BEGIN
  IF every IS NULL THEN
    every := pg_catalog.make_interval(secs => (system_setting_value ('connection_watcher.interval_ms'))::INTEGER / 1000.0);
  END IF;
  IF every < INTERVAL '100 milliseconds' THEN
    RAISE EXCEPTION 'the interval of the connection watcher must be at least 100 milliseconds, not %', every
      USING ERRCODE = '22023', HINT = 'Give an interval such as ''1 second''.';
  END IF;
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
    RETURN;
  END IF;
  -- pg_cron never removes run rows, and this job adds one each minute.
  BEGIN
    DELETE FROM cron.job_run_details AS d
    WHERE d.jobid IN
    (
        SELECT
          j.jobid
        FROM
          cron.job AS j
        WHERE
          j.jobname = 'connection watcher'
    )
      AND d.end_time < pg_catalog.now() - build_setting ('connection_watcher.run_log_seconds') * INTERVAL '1 second';
  EXCEPTION
    WHEN OTHERS THEN
      RAISE WARNING 'the connection watcher could not delete its old run rows: % (SQLSTATE %)', SQLERRM, SQLSTATE
        USING HINT = 'The next run tries again.';
  END;
  LOOP
    BEGIN
      position := 0;
      closed_groups := '{}';
      closed_groups := consumers_closed_groups ();
    EXCEPTION
      WHEN OTHERS THEN
        IF NOT scan_reported THEN
          scan_reported := TRUE;
          RAISE WARNING 'the connection watcher could not find the closed consumers: % (SQLSTATE %)', SQLERRM, SQLSTATE
            USING HINT = 'The watcher tries again in each round, and logs it again in its next run.';
        END IF;
    END;
    FOREACH watched IN ARRAY closed_groups LOOP
      position := position + 1;
      IF position > 1 THEN
        COMMIT;
        IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
          RETURN;
        END IF;
      END IF;
      BEGIN
        PERFORM
          consumer_queues_assign_waiting (ARRAY[watched]);
      EXCEPTION
        WHEN OTHERS THEN
          IF watched <> ALL (reported) THEN
            reported := reported || watched;
            RAISE WARNING 'the connection watcher failed in group %: % (SQLSTATE %)', watched, SQLERRM, SQLSTATE
              USING HINT = 'The watcher tries the group again in each round, and logs it again in its next run.';
          END IF;
      END;
    END LOOP;
    EXIT WHEN pg_catalog.clock_timestamp() >= ending;
    COMMIT;
    IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
      RETURN;
    END IF;
    -- The last sleep ends at the end of the run, so the last round runs then.
    PERFORM
      pg_catalog.pg_sleep(EXTRACT(EPOCH FROM LEAST (every, ending - pg_catalog.clock_timestamp())));
    COMMIT;
    IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
      RETURN;
    END IF;
  END LOOP;
END;
$$;
