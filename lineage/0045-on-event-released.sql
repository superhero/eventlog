-- event: function created
-- name: on_event_released
-- Only work that the consumer did not confirm is released: confirmed work was accepted, so
-- it stays with its consumer. A dead letter is not released (RFC 0057). The row is waiting
-- again, with no consumer.
-- The row is read by its place, with sequential scans off, so the plan does not depend on the
-- size of the queue (consumer_queues_locate, RFC 0073).
CREATE FUNCTION on_event_released ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET enable_seqscan = OFF
  AS $$
BEGIN
  UPDATE
    consumer_queues AS queued
  SET
    consumer_id = NULL,
    consumer_assigned_queued_event = NULL
  WHERE
    queued.ctid = consumer_queues_locate (normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name'), (NEW.event_body ->> 'event_id')::NUMERIC)
    AND queued.consumer_id = (NEW.event_body ->> 'consumer_id')::NUMERIC
    AND queued.consumer_confirmed_queued_event IS NULL
    AND queued.consumer_dead_lettered_queued_event IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event % is not assigned without confirmation or dead letter to consumer % in group %', NEW.event_body ->> 'event_id', NEW.event_body ->> 'consumer_id', NEW.event_body ->> 'consumer_group_name'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NULL;
END;
$$;
