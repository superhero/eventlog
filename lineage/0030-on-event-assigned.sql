-- event: function created
-- name: on_event_assigned
-- The event records the selected consumers, so a replay does not rerun the ranking. One
-- event lists every group that the event was assigned in by one decision, with the consumer
-- at the same position. The time comes from the event (RFC 0019, P3). A dead letter is
-- not assigned again (RFC 0057), so a replay onto it fails (ADR B02).
-- The row is read by its place, with sequential scans off, so the plan does not depend on the
-- size of the queue (consumer_queues_locate, RFC 0073).
-- The COALESCE is necessary: no index can use it. With three conditions, a hash join reads all
-- unconfirmed work of all groups from an index.
CREATE FUNCTION on_event_assigned ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET enable_seqscan = OFF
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
    consumer_id = assignment.consumer_id::NUMERIC,
    consumer_assigned_queued_event = NEW.recorded_at
  FROM
    ROWS FROM (pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_ids')) AS assignment (consumer_group_name, consumer_id)
  WHERE
    queued.ctid = consumer_queues_locate (assignment.consumer_group_name, (NEW.event_body ->> 'event_id')::NUMERIC)
    AND COALESCE(queued.consumer_confirmed_queued_event, queued.consumer_expired_queued_event, queued.consumer_dead_lettered_queued_event) IS NULL;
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
    pace_assigned = (paced.pace_assigned || NEW.recorded_at)[GREATEST (1, pg_catalog.cardinality(paced.pace_assigned) + 2 - paced.pace_events) :]
  FROM
    pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_group_names') AS assignment (consumer_group_name)
  WHERE
    paced.consumer_group_name = assignment.consumer_group_name;
  RETURN NULL;
END;
$$;
