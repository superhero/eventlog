-- event: procedure created
-- name: consumer_queues_pace
-- The pacer: the system job keeps one run active, which loops with no end (RFC 0035). It ends only
-- when this procedure is replaced, because a run that loops keeps its old definition. pg_cron then
-- starts the next run with the new one. The routines that it calls need no new run.
-- One connection for each run, not for each round, so a busy pacer appends at most one
-- "connection registered" in a run. The connection is identified by its first append, so an
-- idle pacer appends nothing (ADR B05). Each round first runs the schedules whose time has
-- passed, the earliest first, so the steps after them can assign the published work. Each
-- schedule runs once in a round, so missed runs follow each other in order, one each round,
-- and a schedule that fails cannot take the round. Then each step is one group, in name order.
-- After a round that appended an event, the next round follows with no sleep, because more work
-- can wait. Else the pacer sleeps until the next time that can give it work
-- (consumer_queues_pace_sleep). The rows that a step inserted into the log show its progress. The ID
-- of its transaction does not: a step updates the pace row and the limits row of its group also when
-- it can assign nothing, and the pacer would then never sleep.
-- Each run and each step is one transaction, with the clock read when it starts. A failure is
-- logged and the loop goes on, so one schedule or group cannot stop the others (ADR B03). Not
-- SECURITY DEFINER: such a procedure cannot commit. pg_cron runs it as the owner. A test runs
-- it for a limited time.
CREATE PROCEDURE consumer_queues_pace (run_for INTERVAL DEFAULT NULL)
LANGUAGE plpgsql
AS $$
DECLARE
  -- Null when the run has no end.
  ending CONSTANT TIMESTAMPTZ := pg_catalog.clock_timestamp() + run_for;
  -- The version of this procedure: each replacement gives its row another xmin.
  own_version XID;
  stepped TEXT;
  running TEXT;
  published NUMERIC;
  item TEXT;
  failures INTEGER;
  started_at TIMESTAMPTZ;
  failed_at TIMESTAMPTZ;
  retry_at TIMESTAMPTZ;
  round_at TIMESTAMPTZ;
  progressed BOOLEAN;
  inserted BIGINT;
  -- A schedule or group that failed waits before it is tried again. The pause doubles after
  -- each next failure, up to a limit (consumer_queues_pace_pause). Each is
  -- logged at most once in pacer.failure_log_seconds, 60 s by default, also when it recovers and
  -- fails again. Each failed try sends a DEBUG message with
  -- its number, its start, its failure and the earliest time of the next try, so a test counts
  -- the tries and checks each start (issues #21, #23). At the defaults no one gets it. Only in the run, so
  -- no event-sourced state changes: the next run starts again.
  waiting JSONB := '{}';
  reported JSONB := '{}';
BEGIN
  SELECT
    p.xmin INTO own_version
  FROM
    pg_catalog.pg_proc AS p
  WHERE
    p.oid = 'consumer_queues_pace (INTERVAL)'::REGPROCEDURE;
  -- pg_cron never removes run rows, and this job adds one for each run. A run that fails at its
  -- start is followed by the next one after about a second, and each of them adds a row.
  DELETE FROM cron.job_run_details AS d
  WHERE d.jobid IN
  (
      SELECT
        j.jobid
      FROM
        cron.job AS j
      WHERE
        j.jobname = 'pacer'
  )
    AND d.end_time < pg_catalog.now() - build_setting ('pacer.run_log_seconds') * INTERVAL '1 second';
  COMMIT;
  WHILE COALESCE(pg_catalog.clock_timestamp() < ending, TRUE) LOOP
    EXIT
    WHEN NOT EXISTS
    (
        SELECT
        FROM
          pg_catalog.pg_proc AS p
        WHERE
          p.oid = 'consumer_queues_pace (INTERVAL)'::REGPROCEDURE
          AND p.xmin = own_version
    );
    round_at := pg_catalog.clock_timestamp();
    progressed := FALSE;
    -- A limit of the schedules in each round, so the steps keep their pace after downtime.
    FOR running IN
      SELECT
        s.schedule_name
      FROM
        schedules AS s
      WHERE
        s.schedule_next_due_at <= pg_catalog.clock_timestamp()
      ORDER BY
        s.schedule_next_due_at,
        s.schedule_name
      LIMIT build_setting ('pacer.round_schedules')
    LOOP
      item := 'schedule ' || running;
      CONTINUE WHEN (waiting -> item ->> 'until')::TIMESTAMPTZ > pg_catalog.clock_timestamp();
      BEGIN
        published := NULL;
        started_at := pg_catalog.clock_timestamp();
        CALL schedules_run (running, started_at, published);
        waiting := waiting - item;
        progressed := progressed OR published IS NOT NULL;
      EXCEPTION
        WHEN OTHERS THEN
          failures := COALESCE((waiting -> item ->> 'failures')::INTEGER, 0) + 1;
          failed_at := pg_catalog.clock_timestamp();
          retry_at := failed_at + consumer_queues_pace_pause (failures);
          waiting := waiting || pg_catalog.jsonb_build_object(item, pg_catalog.jsonb_build_object('failures', failures, 'until', retry_at));
          RAISE DEBUG 'the pacer run of schedule % started at % and failed at %, try %: the next try is not before %', running, pg_catalog.to_char(pg_catalog.timezone('UTC', started_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), pg_catalog.to_char(pg_catalog.timezone('UTC', failed_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), failures, pg_catalog.to_char(pg_catalog.timezone('UTC', retry_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
          IF COALESCE((reported ->> item)::TIMESTAMPTZ <= failed_at - build_setting ('pacer.failure_log_seconds') * INTERVAL '1 second', TRUE) THEN
            reported := reported || pg_catalog.jsonb_build_object(item, failed_at);
            RAISE WARNING 'the pacer run of schedule % failed: % (SQLSTATE %)', running, SQLERRM, SQLSTATE
              USING HINT = 'The pacer tries it again after a pause, and logs a failure that continues at an interval.';
          END IF;
      END;
      COMMIT;
    END LOOP;
    FOREACH stepped IN ARRAY consumer_queues_step_groups (pg_catalog.clock_timestamp())
    LOOP
      item := 'group ' || stepped;
      CONTINUE WHEN (waiting -> item ->> 'until')::TIMESTAMPTZ > pg_catalog.clock_timestamp();
      BEGIN
        inserted := pg_catalog.pg_stat_get_xact_tuples_inserted('log'::REGCLASS);
        started_at := pg_catalog.clock_timestamp();
        CALL consumer_queues_step (stepped, started_at);
        waiting := waiting - item;
        progressed := progressed OR pg_catalog.pg_stat_get_xact_tuples_inserted('log'::REGCLASS) > inserted;
      EXCEPTION
        WHEN OTHERS THEN
          failures := COALESCE((waiting -> item ->> 'failures')::INTEGER, 0) + 1;
          failed_at := pg_catalog.clock_timestamp();
          retry_at := failed_at + consumer_queues_pace_pause (failures);
          waiting := waiting || pg_catalog.jsonb_build_object(item, pg_catalog.jsonb_build_object('failures', failures, 'until', retry_at));
          RAISE DEBUG 'the pacer step of group % started at % and failed at %, try %: the next try is not before %', stepped, pg_catalog.to_char(pg_catalog.timezone('UTC', started_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), pg_catalog.to_char(pg_catalog.timezone('UTC', failed_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), failures, pg_catalog.to_char(pg_catalog.timezone('UTC', retry_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
          IF COALESCE((reported ->> item)::TIMESTAMPTZ <= failed_at - build_setting ('pacer.failure_log_seconds') * INTERVAL '1 second', TRUE) THEN
            reported := reported || pg_catalog.jsonb_build_object(item, failed_at);
            RAISE WARNING 'the pacer step of group % failed: % (SQLSTATE %)', stepped, SQLERRM, SQLSTATE
              USING HINT = 'The pacer tries it again after a pause, and logs a failure that continues at an interval.';
          END IF;
      END;
      COMMIT;
    END LOOP;
    IF NOT progressed THEN
      PERFORM
        pg_catalog.pg_sleep(consumer_queues_pace_sleep (round_at, pg_catalog.clock_timestamp()));
      COMMIT;
    END IF;
  END LOOP;
END;
$$;
