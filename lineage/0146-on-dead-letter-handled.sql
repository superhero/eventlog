-- event: function created
-- name: on_dead_letter_handled
-- Called by on_time_work_event, which dispatches the rare events of consumer coordination.
-- A service or an administrator marks a dead letter as handled, so it leaves the
-- dead-letter list (RFC 0029, RFC 0051). The handler is the connection that appends the
-- event, any connection: a consumer of the group, or the admin portal. The event references
-- it, so the log shows who handled it (ADR B05). A replay onto a state where the row is not
-- a dead letter, or is already handled, fails (ADR B02). The time comes from the event ID.
CREATE FUNCTION on_dead_letter_handled (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
DECLARE
  target_group TEXT := normalize_lowercased_text (recorded.event_body ->> 'consumer_group_name');
  target_event UUID := (recorded.event_body ->> 'event_id')::UUID;
  queued consumer_queues;
BEGIN
  SELECT
    * INTO queued
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = target_group
    AND q.event_id = target_event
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
    consumer_handled_queued_event = pg_catalog.uuid_extract_timestamp (recorded.event_id)
  WHERE
    q.consumer_group_name = target_group
    AND q.event_id = target_event;
  RETURN;
END;
$$;
