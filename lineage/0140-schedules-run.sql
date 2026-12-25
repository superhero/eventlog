-- event: procedure created
-- name: schedules_run
-- One run of a schedule whose due time has passed at the clock (RFC 0035). It publishes the
-- stored event through the due publication, with the run's due time and its deadline, so the
-- step assigns it in the order of the due times, within the group's pace. Then it appends
-- "schedule run", whose projection queues the next run. The pacer calls it with
-- clock_timestamp(), one run in each transaction, and a test with a later clock. The decision
-- is stored as events, so a replay applies the runs and makes none (ADR B02). Returns the
-- published event, or null when no run is due. Private: only the owner's job runs it.
-- A schedule of an idempotent event publishes it once for its root (RFC 0057, question 4). A
-- run whose root already has the event is skipped: the append returns the event that exists
-- and sets its flag `skipped`, and "schedule run" records the skip, so its projection compares
-- only the aggregate, the root and the event name. The flag comes from the check under the
-- aggregate lock of log_insert, so the run needs no lock or read of its own (RFC 0057, review
-- W2).
CREATE PROCEDURE schedules_run (schedule_name TEXT, clock TIMESTAMPTZ, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
AS $$
DECLARE
  running TEXT := normalize_lowercased_text (schedule_name);
  scheduled schedules;
  appended NUMERIC;
  skipped BOOLEAN;
BEGIN
  IF clock IS NULL THEN
    RAISE EXCEPTION 'a schedule run needs a clock'
      USING ERRCODE = 'null_value_not_allowed', HINT = 'Pass clock_timestamp().';
  END IF;
  event_id := NULL;
  -- Read after the lock, so a registration or removal committed meanwhile is seen.
  CALL schedule_lock (running);
  SELECT
    * INTO scheduled
  FROM
    schedules AS s
  WHERE
    s.schedule_name = running
    AND s.schedule_next_due_at <= clock;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  CALL log_insert_and_queue_due (scheduled.aggregate, scheduled.root, scheduled.event, scheduled.version, scheduled.event_body, scheduled.schedule_next_due_at, scheduled.schedule_next_due_at + pg_catalog.make_interval(secs => scheduled.schedule_deadline_seconds), event_id, NULL, skipped);
  CALL log_insert ('system consumer coordination', scheduled.schedule_name, 'schedule run', '1.0', pg_catalog.jsonb_build_object('schedule_event_id', event_id_text (scheduled.schedule_event_id), 'event_id', event_id_text (event_id), 'due_at', pg_catalog.to_char(pg_catalog.timezone('UTC', scheduled.schedule_next_due_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) || CASE WHEN skipped THEN
      '{"skipped": true}'::JSONB
    ELSE
      '{}'::JSONB
    END, appended);
END;
$$;
