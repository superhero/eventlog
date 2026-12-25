-- event: procedure created
-- name: concurrent_indexes_build
-- The index builder: a pg_cron job runs it, and its connection is a consumer of the group
-- "index builder" for the whole cycle (RFC 0031). PostgreSQL runs CREATE INDEX CONCURRENTLY
-- only as a statement of its own, so a one-time pg_cron job runs it as the owner. This run
-- commits before each check, so its own snapshot never makes the build wait. It never waits
-- for the build inside a statement. The result comes from the catalog, not from the job
-- status: a job that runs the statement again does nothing (IF NOT EXISTS, IF EXISTS). The
-- developer accepts the polling for this case. Not SECURITY DEFINER: such a procedure cannot
-- commit. pg_cron runs it as the owner.
CREATE PROCEDURE concurrent_indexes_build ()
LANGUAGE plpgsql
AS $$
DECLARE
  builder NUMERIC;
  work_event_id NUMERIC;
  scheduled JSONB;
  job_name TEXT;
  build_job BIGINT;
  failure TEXT;
  finished BOOLEAN;
  succeeded BOOLEAN;
  appended NUMERIC;
  leftover RECORD;
BEGIN
  -- The procedure schedules the definition of a deriver and reads tables that a deriver can
  -- change. So only the job of the index builder runs it, which is the only session of the
  -- owner. A setup administrator after SET ROLE owner_log has CURRENT_USER = owner_log, but
  -- RESET ROLE gives it back its own rights (RFC 0049).
  IF SESSION_USER <> 'owner_log' THEN
    RAISE EXCEPTION 'concurrent_indexes_build runs only as owner_log'
      USING ERRCODE = 'insufficient_privilege', HINT = 'The index builder job runs it.';
  END IF;
  -- The build job of a dead letter has no builder. It is removed when no run of it is active.
  FOR leftover IN
    SELECT
      j.jobid,
      j.jobname
    FROM
      cron.job AS j
    WHERE
      j.jobname LIKE 'index build %'
  LOOP
    IF EXISTS
    (
      SELECT
      FROM
        consumer_queues AS q
      WHERE
        q.consumer_group_name = 'index builder'
        AND q.consumer_dead_lettered_queued_event IS NOT NULL
        AND leftover.jobname = 'index build ' || q.event_id::TEXT
    )
    AND NOT EXISTS
    (
      SELECT
      FROM
        cron.job_run_details AS d
      WHERE
        d.jobid = leftover.jobid
        AND d.status IN ('starting', 'running')
    ) THEN
      DELETE FROM cron.job_run_details
      WHERE jobid = leftover.jobid;
      PERFORM
        cron.unschedule (leftover.jobid);
    END IF;
  END LOOP;
  -- pg_cron never removes run rows, and this job adds one in each interval.
  DELETE FROM cron.job_run_details AS d
  WHERE d.jobid IN
  (
      SELECT
        j.jobid
      FROM
        cron.job AS j
      WHERE
        j.jobname = 'index builder'
  )
    AND d.end_time < pg_catalog.now() - build_setting ('index_builder.run_log_seconds') * INTERVAL '1 second';
  -- Work of a run that crashed before it confirmed is still assigned to it, so the check
  -- counts each row that is not done, not only the waiting ones (G2). Each test matches a
  -- partial index that leads with the group, because the queue is never emptied. A dead
  -- letter is not work, so the tests exclude it, as the partial indexes do (RFC 0057). An idle
  -- run appends nothing (developer).
  IF NOT EXISTS
  (
    SELECT
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name = 'index builder'
      AND q.consumer_id IS NULL
      AND q.consumer_expired_queued_event IS NULL
  )
  AND NOT EXISTS
  (
    SELECT
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name = 'index builder'
      AND q.consumer_id IS NOT NULL
      AND q.consumer_confirmed_queued_event IS NULL
      AND q.consumer_dead_lettered_queued_event IS NULL
  )
  AND NOT EXISTS
  (
    SELECT
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name = 'index builder'
      AND q.consumer_confirmed_queued_event IS NOT NULL
      AND q.consumer_finalized_queued_event IS NULL
      AND q.consumer_dead_lettered_queued_event IS NULL
  ) THEN
    RETURN;
  END IF;
  CALL connections_record (builder);
  CALL consumers_register ('index builder', builder, appended);
  SELECT
    q.event_id INTO work_event_id
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = 'index builder'
    AND q.consumer_id = builder
    AND q.consumer_confirmed_queued_event IS NULL
    AND q.consumer_dead_lettered_queued_event IS NULL
  ORDER BY
    q.event_id
  LIMIT 1;
  IF work_event_id IS NULL THEN
    CALL consumers_unregister ('index builder', builder, appended);
    RETURN;
  END IF;
  -- Only concurrent_indexes_schedule queues work for this group, and only a client name check
  -- keeps other work out (ADR C04). So the run takes only "concurrent index scheduled". Other
  -- work becomes a dead letter at once, unconfirmed and not run. A dead letter does not come
  -- back to the group, so the next run does not take it again, and the dead-letter list shows
  -- it to an administrator (RFC 0029, RFC 0057).
  SELECT
    CASE WHEN stored.aggregate = 'system derived behavior'
      AND stored.event = 'concurrent index scheduled' THEN
      stored.event_body
    END INTO scheduled
  FROM
    log AS stored
  WHERE
    stored.event_id = work_event_id;
  IF scheduled IS NULL THEN
    appended := NULL;
    CALL log_insert ('system consumer coordination', 'index builder', 'event dead-lettered', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (work_event_id), 'consumer_group_name', 'index builder', 'consumer_id', event_id_text (builder)), appended);
    CALL consumers_unregister ('index builder', builder, appended);
    RETURN;
  END IF;
  CALL consumers_confirm ('index builder', builder, work_event_id, appended);
  job_name := 'index build ' || work_event_id;
  build_job := cron.schedule (job_name, pg_catalog.format('%s seconds', build_setting ('index_builder.build_interval_seconds')), scheduled ->> 'definition');
  COMMIT;
  -- The build job runs in each interval until it is removed, so a later run can retry a run
  -- that failed. The wait ends when a run has ended, no run is active, and no run process is
  -- alive. pg_cron records the end of a run before the run commits (F3). A process started
  -- after the end of a run only reuses its pid. A job removed by hand also ends the wait.
  LOOP
    PERFORM
      pg_catalog.pg_sleep(build_setting_seconds ('index_builder.wait_poll_ms'));
    COMMIT;
    SELECT
      NOT EXISTS
      (
        SELECT
        FROM
          cron.job_run_details AS d
          JOIN pg_catalog.pg_stat_activity AS activity ON activity.pid = d.job_pid
        WHERE
          d.jobid = build_job
          AND (d.end_time IS NULL OR activity.backend_start <= d.end_time)
      )
      AND
      (
        NOT EXISTS
        (
          SELECT
          FROM
            cron.job AS j
          WHERE
            j.jobid = build_job
        )
          OR
          (
            EXISTS
            (
              SELECT
              FROM
                cron.job_run_details AS d
              WHERE
                d.jobid = build_job
                AND d.status IN ('succeeded', 'failed')
            )
              AND NOT EXISTS
              (
                SELECT
                FROM
                  cron.job_run_details AS d
                WHERE
                  d.jobid = build_job
                  AND d.status IN ('starting', 'running')
              )
          )
      ) INTO finished;
    COMMIT;
    EXIT WHEN finished;
  END LOOP;
  -- No run starts after this. The launcher ends a run that started since the check.
  IF EXISTS
  (
    SELECT
    FROM
      cron.job AS j
    WHERE
      j.jobid = build_job
  ) THEN
    PERFORM
      cron.unschedule (build_job);
  END IF;
  COMMIT;
  LOOP
    EXIT
    WHEN NOT EXISTS
    (
        SELECT
        FROM
          cron.job_run_details AS d
          JOIN pg_catalog.pg_stat_activity AS activity ON activity.pid = d.job_pid
        WHERE
          d.jobid = build_job
          AND (d.end_time IS NULL OR activity.backend_start <= d.end_time)
    );
    PERFORM
      pg_catalog.pg_sleep(build_setting_seconds ('index_builder.wait_poll_ms'));
    COMMIT;
  END LOOP;
  SELECT
    COALESCE(NULLIF (d.return_message, ''), 'the index is not valid') INTO failure
  FROM
    cron.job_run_details AS d
  WHERE
    d.jobid = build_job
    AND d.status = 'failed'
  ORDER BY
    d.runid DESC
  LIMIT 1;
  IF scheduled ->> 'action' = 'create' THEN
    SELECT
      EXISTS
      (
        SELECT
        FROM
          pg_catalog.pg_index AS i
          JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
        WHERE
          c.relname = scheduled ->> 'name'
          AND c.relnamespace = pg_catalog.current_schema()::REGNAMESPACE
          AND i.indisvalid
      ) INTO succeeded;
  ELSE
    succeeded := derived_behavior_object_count ('index', scheduled ->> 'name') = 0;
  END IF;
  -- The aggregate lock, then the group lock, as when the build was scheduled (G9).
  IF succeeded THEN
    CALL log_insert ('system derived behavior', scheduled ->> 'name', 'concurrent index succeeded', '1.0', pg_catalog.jsonb_build_object('name', scheduled ->> 'name', 'scheduled_event_id', event_id_text (work_event_id)), appended);
  ELSE
    CALL log_insert ('system derived behavior', scheduled ->> 'name', 'concurrent index failed', '1.0', pg_catalog.jsonb_build_object('name', scheduled ->> 'name', 'scheduled_event_id', event_id_text (work_event_id), 'message', COALESCE(failure, 'the index is not valid')), appended);
  END IF;
  appended := NULL;
  CALL log_insert ('system consumer coordination', 'index builder', 'event finalized', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (work_event_id), 'consumer_group_name', 'index builder', 'consumer_id', event_id_text (builder)), appended);
  DELETE FROM cron.job_run_details
  WHERE jobid = build_job;
  COMMIT;
  CALL consumers_unregister ('index builder', builder, appended);
END;
$$;
