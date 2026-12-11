-- event: function created
-- name: on_schedule_registered
-- Called by on_time_work_event, which dispatches the rare events of RFC 0035.
-- A registration replaces the schedule of the same name, and queues its first run at its due
-- time (RFC 0035). It reads no clock and creates no job: the pacer runs the schedule in the
-- live path. The stored body is checked against its contract here, so a run cannot fail on
-- it later, and a replay gives the same answer (ADR B02). The system appends its own events,
-- so no one schedules them (RFC 0032).
CREATE FUNCTION on_schedule_registered (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
DECLARE
  scheduled_aggregate TEXT := normalize_lowercased_text (recorded.event_body ->> 'aggregate');
  scheduled_event TEXT := normalize_lowercased_text (recorded.event_body ->> 'event');
  -- A schedule of an idempotent event is allowed: a run after the first publishes nothing, and
  -- records the ID of the event that exists (RFC 0057, question 4).
  idempotent BOOLEAN;
BEGIN
  IF aggregate_is_system (scheduled_aggregate) THEN
    RAISE EXCEPTION 'aggregate % cannot be scheduled', scheduled_aggregate
      USING ERRCODE = 'insufficient_privilege', HINT = 'Schedule only the events of your own aggregates. The system appends its own events.';
  END IF;
  CALL contract_validate (scheduled_aggregate, scheduled_event, recorded.event_body ->> 'version', recorded.event_body -> 'body', idempotent);
  INSERT INTO schedules (schedule_name, schedule_event_id, aggregate, root, event, version, event_body, schedule_next_due_at, schedule_interval_seconds, schedule_deadline_seconds)
    VALUES (normalize_lowercased_text (recorded.event_body ->> 'schedule_name'), recorded.event_id, scheduled_aggregate, recorded.event_body ->> 'root', scheduled_event, recorded.event_body ->> 'version', recorded.event_body -> 'body', (recorded.event_body ->> 'due_at')::TIMESTAMPTZ, (recorded.event_body ->> 'interval_seconds')::INTEGER, (recorded.event_body ->> 'deadline_seconds')::INTEGER)
  ON CONFLICT (schedule_name)
    DO UPDATE SET
      schedule_event_id = EXCLUDED.schedule_event_id, aggregate = EXCLUDED.aggregate, root = EXCLUDED.root, event = EXCLUDED.event, version = EXCLUDED.version, event_body = EXCLUDED.event_body, schedule_next_due_at = EXCLUDED.schedule_next_due_at, schedule_interval_seconds = EXCLUDED.schedule_interval_seconds, schedule_deadline_seconds = EXCLUDED.schedule_deadline_seconds;
  RETURN;
END;
$$;
