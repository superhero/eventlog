-- event: function created
-- name: on_event_assigned
-- The event records the selected consumers, so a replay does not rerun the ranking. One
-- event lists every group that the event was assigned in by one decision, with the consumer
-- at the same position. The time comes from the event ID (RFC 0019, P3). A dead letter is
-- not assigned again (RFC 0057), so a replay onto it fails (ADR B02).
CREATE FUNCTION on_event_assigned ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  listed INTEGER := pg_catalog.jsonb_array_length(NEW.event_body -> 'consumer_group_names');
  updated INTEGER;
BEGIN
  IF pg_catalog.jsonb_array_length(NEW.event_body -> 'consumer_ids') <> listed THEN
    RAISE EXCEPTION 'event assigned lists % groups and % consumers', listed, pg_catalog.jsonb_array_length(NEW.event_body -> 'consumer_ids')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE
    consumer_queues AS queued
  SET
    consumer_id = assignment.consumer_id::UUID,
    consumer_assigned_queued_event = pg_catalog.uuid_extract_timestamp (NEW.event_id)
  FROM
    ROWS FROM (pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_ids')) AS assignment (consumer_group_name, consumer_id)
  WHERE
    queued.consumer_group_name = assignment.consumer_group_name
    AND queued.event_id = (NEW.event_body ->> 'event_id')::UUID
    AND queued.consumer_confirmed_queued_event IS NULL
    AND queued.consumer_expired_queued_event IS NULL
    AND queued.consumer_dead_lettered_queued_event IS NULL;
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated <> listed THEN
    RAISE EXCEPTION 'event % is not queued, or is already confirmed, expired or dead-lettered, in every group of %', NEW.event_body ->> 'event_id', NEW.event_body -> 'consumer_group_names'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- A paced group keeps the time of each assignment, as for "event queued" (RFC 0035). A
  -- released assignment stays in the window: the pace limits the work that was delivered.
  UPDATE
    consumer_group_paces AS paced
  SET
    pace_assigned = (paced.pace_assigned || pg_catalog.uuid_extract_timestamp (NEW.event_id))[GREATEST (1, pg_catalog.cardinality(paced.pace_assigned) + 2 - paced.pace_events) :]
  FROM
    pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_group_names') AS assignment (consumer_group_name)
  WHERE
    paced.consumer_group_name = assignment.consumer_group_name;
  RETURN NULL;
END;
$$;
