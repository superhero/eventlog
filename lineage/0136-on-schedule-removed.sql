-- event: function created
-- name: on_schedule_removed
-- Called by on_time_work_event, which dispatches the rare events of RFC 0035.
-- The schedule runs no more (RFC 0035). Its published runs are normal events, so they stay
-- queued. A schedule that does not exist stays as it is, as a removed subscription that does
-- not exist does.
CREATE FUNCTION on_schedule_removed (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
BEGIN
  DELETE FROM schedules AS scheduled
  WHERE scheduled.schedule_name = normalize_lowercased_text (recorded.event_body ->> 'schedule_name');
  RETURN;
END;
$$;
