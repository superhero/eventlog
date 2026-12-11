-- event: function created
-- name: on_event_expired
-- Called by on_time_work_event, which dispatches the rare events of RFC 0035.
-- Only unassigned work expires: work assigned before its deadline continues (RFC 0035). The
-- step decided it from the clock, so the projection does not read the clock, and a replay
-- onto a state where the row is assigned or expired fails (ADR B02). The time comes from the
-- event ID.
CREATE FUNCTION on_event_expired (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
BEGIN
  UPDATE
    consumer_queues AS queued
  SET
    consumer_expired_queued_event = pg_catalog.uuid_extract_timestamp (recorded.event_id)
  WHERE
    queued.consumer_group_name = normalize_lowercased_text (recorded.event_body ->> 'consumer_group_name')
    AND queued.event_id = (recorded.event_body ->> 'event_id')::UUID
    AND queued.consumer_id IS NULL
    AND queued.consumer_expired_queued_event IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event % is not unassigned and unexpired in group %', recorded.event_body ->> 'event_id', recorded.event_body ->> 'consumer_group_name'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN;
END;
$$;
