-- event: function created
-- name: on_event_progressed
-- Only the assigned consumer, appending on its own connection, can report progress (ADR
-- B05). Confirmation comes once, and before finalization (RFC 0019, P4).
-- The read of the row has the order of the key, and the update reads the row by its place. With
-- the settings of the function, each has one plan that does not depend on the statistics or
-- the size of the queue, as in consumer_queues_locate (RFC 0073).
CREATE FUNCTION on_event_progressed ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET enable_seqscan = OFF
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
DECLARE
  target_group TEXT := normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name');
  target_event NUMERIC := (NEW.event_body ->> 'event_id')::NUMERIC;
  target_consumer NUMERIC := (NEW.event_body ->> 'consumer_id')::NUMERIC;
  queued RECORD;
BEGIN
  SELECT
    q.ctid,
    q.consumer_id,
    q.consumer_confirmed_queued_event,
    q.consumer_finalized_queued_event INTO queued
  FROM
    consumer_queues AS q
  WHERE (q.consumer_group_name, q.event_id) >= (target_group, target_event)
    AND (q.consumer_group_name, q.event_id) <= (target_group, target_event)
  ORDER BY
    q.consumer_group_name,
    q.event_id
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
      consumer_confirmed_queued_event = NEW.recorded_at
    WHERE
      q.ctid = queued.ctid;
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
      consumer_finalized_queued_event = NEW.recorded_at
    WHERE
      q.ctid = queued.ctid;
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
  END IF;
  RETURN NULL;
END;
$$;
