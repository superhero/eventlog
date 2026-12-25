-- event: function created
-- name: on_dead_letter_handled
-- Called by on_time_work_event, which dispatches the rare events of consumer coordination.
-- A service or an administrator marks a dead letter as handled, so it leaves the
-- dead-letter list (RFC 0029, RFC 0051). The handler is the connection that appends the
-- event, any connection: a consumer of the group, or the admin portal. The event references
-- it, so the log shows who handled it (ADR B05). A replay onto a state where the row is not
-- a dead letter, or is already handled, fails (ADR B02). The time comes from the event.
-- The row is read by its place, with sequential scans off, so the plan does not depend on the
-- size of the queue (consumer_queues_locate, RFC 0073).
CREATE FUNCTION on_dead_letter_handled (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  SET enable_seqscan = OFF
  AS $$
DECLARE
  target_group TEXT := normalize_lowercased_text (recorded.event_body ->> 'consumer_group_name');
  target_event NUMERIC := (recorded.event_body ->> 'event_id')::NUMERIC;
  target TID := consumer_queues_locate (target_group, target_event);
  queued consumer_queues;
BEGIN
  SELECT
    * INTO queued
  FROM
    consumer_queues AS q
  WHERE
    q.ctid = target
  FOR UPDATE;
  IF NOT FOUND OR queued.consumer_dead_lettered_queued_event IS NULL THEN
    RAISE EXCEPTION 'event % is not a dead letter in group %', target_event, target_group
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF queued.consumer_handled_queued_event IS NOT NULL THEN
    RAISE EXCEPTION 'dead letter % is already handled in group %', target_event, target_group
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE
    consumer_queues AS q
  SET
    consumer_handled_queued_event = recorded.recorded_at
  WHERE
    q.ctid = target;
  RETURN;
END;
$$;
