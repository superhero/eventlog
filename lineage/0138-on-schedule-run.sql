-- event: function created
-- name: on_schedule_run
-- Called by on_time_work_event, which dispatches the rare events of RFC 0035.
-- Queues the next run of the schedule: its due time plus the interval, counted from the run's
-- due time, not from the time it ran (RFC 0035). The pacer decided the run from the clock, so
-- the projection does not read the clock. The run must be the schedule's next one, and its
-- event the stored one, so a replay onto a state that already has the run fails (ADR B02).
-- A skipped run of an idempotent event names the event that its root already has, which can
-- have another version and body (RFC 0057, question 4). So for a skipped run, only the
-- aggregate, the root and the event name must agree.
CREATE FUNCTION on_schedule_run (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
BEGIN
  UPDATE
    schedules AS scheduled
  SET
    schedule_next_due_at = (recorded.event_body ->> 'due_at')::TIMESTAMPTZ + pg_catalog.make_interval(secs => scheduled.schedule_interval_seconds)
  FROM
    log AS published
  WHERE
    scheduled.schedule_event_id = (recorded.event_body ->> 'schedule_event_id')::NUMERIC
    AND scheduled.schedule_next_due_at = (recorded.event_body ->> 'due_at')::TIMESTAMPTZ
    AND published.event_id = (recorded.event_body ->> 'event_id')::NUMERIC
    AND published.aggregate = scheduled.aggregate
    AND published.root = scheduled.root
    AND published.event = scheduled.event
    AND (COALESCE((recorded.event_body ->> 'skipped')::BOOLEAN, FALSE)
      OR (published.version = scheduled.version
        AND published.event_body = scheduled.event_body));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the schedule of event % has no run due at % that published event %', recorded.event_body ->> 'schedule_event_id', recorded.event_body ->> 'due_at', recorded.event_body ->> 'event_id'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN;
END;
$$;
