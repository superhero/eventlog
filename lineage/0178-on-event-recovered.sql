-- event: function created
-- name: on_event_recovered
-- Called by on_time_work_event, which dispatches the rare events of consumer coordination.
-- The closure of a connection gives the unfinished work of its consumer back to the group
-- (RFC 0057). The row is waiting again, with no consumer and no confirmation, in its place in
-- the event order, as released work is. The recovery count goes up by 1, so the next
-- notification of the work gives the next attempt number. The confirmation time is in the
-- log. A replay onto a state where the work is not unfinished for that consumer fails
-- (ADR B02).
-- The row is read by its place, with sequential scans off, so the plan does not depend on the
-- size of the queue (consumer_queues_locate, RFC 0073).
CREATE FUNCTION on_event_recovered (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  SET enable_seqscan = OFF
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
    queued.ctid = consumer_queues_locate (target_group, (recorded.event_body ->> 'event_id')::NUMERIC)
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
        consumer_queues_unfinished (registered.consumer_group_name, ARRAY[registered.consumer_id], TRUE)
    );
  RETURN;
END;
$$;
