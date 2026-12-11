-- event: function created
-- name: on_event_dead_lettered
-- Work of a closed connection that is not finalized becomes a dead letter (RFC 0029). It is
-- confirmed work, or with NO_RECOVERY, or after the last recovery, also unconfirmed work
-- (RFC 0057). It keeps its consumer, and leaves the ongoing or the unconfirmed list for the
-- dead-letter list.
CREATE FUNCTION on_event_dead_lettered ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  UPDATE
    consumer_queues AS queued
  SET
    consumer_dead_lettered_queued_event = pg_catalog.uuid_extract_timestamp (NEW.event_id)
  WHERE
    queued.consumer_group_name = normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name')
    AND queued.event_id = (NEW.event_body ->> 'event_id')::UUID
    AND queued.consumer_id = (NEW.event_body ->> 'consumer_id')::UUID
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
    AND registered.consumer_id = (NEW.event_body ->> 'consumer_id')::UUID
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
  RETURN NULL;
END;
$$;
