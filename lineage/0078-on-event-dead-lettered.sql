-- event: function created
-- name: on_event_dead_lettered
-- Work of a closed connection that is not finalized becomes a dead letter (RFC 0029). It is
-- confirmed work, or with NO_RECOVERY, or after the last recovery, also unconfirmed work
-- (RFC 0057). It keeps its consumer, and leaves the ongoing or the unconfirmed list for the
-- dead-letter list.
-- The row is read by its place, with sequential scans off, so the plan does not depend on the
-- size of the queue (consumer_queues_locate, RFC 0073).
CREATE FUNCTION on_event_dead_lettered ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET enable_seqscan = OFF
  AS $$
BEGIN
  UPDATE
    consumer_queues AS queued
  SET
    consumer_dead_lettered_queued_event = NEW.recorded_at
  WHERE
    queued.ctid = consumer_queues_locate (normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name'), (NEW.event_body ->> 'event_id')::NUMERIC)
    AND queued.consumer_id = (NEW.event_body ->> 'consumer_id')::NUMERIC
    AND queued.consumer_finalized_queued_event IS NULL
    AND queued.consumer_dead_lettered_queued_event IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event % is not unfinished for consumer % in group %', NEW.event_body ->> 'event_id', NEW.event_body ->> 'consumer_id', NEW.event_body ->> 'consumer_group_name'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- The consumer stops draining when its last unfinished work in the group ends.
  UPDATE
    consumers AS registered
  SET
    consumer_draining = FALSE
  WHERE
    registered.consumer_group_name = normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name')
    AND registered.consumer_id = (NEW.event_body ->> 'consumer_id')::NUMERIC
    AND registered.consumer_draining
    AND NOT EXISTS
    (
      SELECT
      FROM
        consumer_queues_unfinished (registered.consumer_group_name, ARRAY[registered.consumer_id], TRUE)
    );
  RETURN NULL;
END;
$$;
