-- event: function created
-- name: on_event_progressed
-- Only the assigned consumer, appending on its own connection, can report progress (ADR
-- B05). Confirmation comes once, and before finalization (RFC 0019, P4).
CREATE FUNCTION on_event_progressed ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  target_group TEXT := normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name');
  target_event UUID := (NEW.event_body ->> 'event_id')::UUID;
  target_consumer UUID := (NEW.event_body ->> 'consumer_id')::UUID;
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
  IF NOT FOUND OR queued.consumer_id IS DISTINCT FROM target_consumer THEN
    RAISE EXCEPTION 'event % is not assigned to consumer % in group %', target_event, target_consumer, target_group
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF target_consumer IS DISTINCT FROM NEW.connection_id THEN
    RAISE EXCEPTION 'consumer % in group % is registered by another connection', target_consumer, target_group
      USING ERRCODE = 'insufficient_privilege', HINT = 'Report progress on the connection that registered the consumer.';
  END IF;
  IF NEW.event = 'event confirmed' THEN
    IF queued.consumer_confirmed_queued_event IS NOT NULL THEN
      RAISE EXCEPTION 'event % is already confirmed in group %', target_event, target_group
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    UPDATE
      consumer_queues AS q
    SET
      consumer_confirmed_queued_event = pg_catalog.uuid_extract_timestamp (NEW.event_id)
    WHERE
      q.consumer_group_name = target_group
      AND q.event_id = target_event;
  ELSE
    IF queued.consumer_confirmed_queued_event IS NULL THEN
      RAISE EXCEPTION 'event % must be confirmed before it is finalized in group %', target_event, target_group
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF queued.consumer_finalized_queued_event IS NOT NULL THEN
      RAISE EXCEPTION 'event % is already finalized in group %', target_event, target_group
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    UPDATE
      consumer_queues AS q
    SET
      consumer_finalized_queued_event = pg_catalog.uuid_extract_timestamp (NEW.event_id)
    WHERE
      q.consumer_group_name = target_group
      AND q.event_id = target_event;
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
  END IF;
  RETURN NULL;
END;
$$;
