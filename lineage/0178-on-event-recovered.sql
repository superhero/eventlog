-- event: function created
-- name: on_event_recovered
-- Called by on_time_work_event, which dispatches the rare events of consumer coordination.
-- The closure of a connection gives the unfinished work of its consumer back to the group
-- (RFC 0057). The row is waiting again, with no consumer and no confirmation, in its place in
-- the event order, as released work is. The recovery count goes up by 1, so the next
-- notification of the work gives the next attempt number. The confirmation time is in the
-- log. A replay onto a state where the work is not unfinished for that consumer fails
-- (ADR B02).
CREATE FUNCTION on_event_recovered (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
DECLARE
  target_group TEXT := normalize_lowercased_text (recorded.event_body ->> 'consumer_group_name');
  target_consumer NUMERIC := (recorded.event_body ->> 'consumer_id')::NUMERIC;
BEGIN
  UPDATE
    consumer_queues AS queued
  SET
    consumer_id = NULL,
    consumer_assigned_queued_event = NULL,
    consumer_confirmed_queued_event = NULL,
    consumer_recoveries = queued.consumer_recoveries + 1
  WHERE
    queued.consumer_group_name = target_group
    AND queued.event_id = (recorded.event_body ->> 'event_id')::NUMERIC
    AND queued.consumer_id = target_consumer
    AND queued.consumer_finalized_queued_event IS NULL
    AND queued.consumer_dead_lettered_queued_event IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event % is not unfinished for consumer % in group %', recorded.event_body ->> 'event_id', target_consumer, target_group
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- The consumer stops draining when its last unfinished work in the group ends.
  UPDATE
    consumers AS registered
  SET
    consumer_draining = FALSE
  WHERE
    registered.consumer_group_name = target_group
    AND registered.consumer_id = target_consumer
    AND registered.consumer_draining
    AND NOT EXISTS
    (
      SELECT
      FROM
        consumer_queues AS ongoing
      WHERE
        ongoing.consumer_group_name = registered.consumer_group_name
        AND ongoing.consumer_id = registered.consumer_id
        AND ongoing.consumer_confirmed_queued_event IS NOT NULL
        AND ongoing.consumer_finalized_queued_event IS NULL
        AND ongoing.consumer_dead_lettered_queued_event IS NULL
    );
  RETURN;
END;
$$;
