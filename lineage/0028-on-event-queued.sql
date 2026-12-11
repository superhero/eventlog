-- event: function created
-- name: on_event_queued
-- A publication records the matching groups once, so a replay rebuilds the same queue even
-- if subscriptions changed since (RFC 0019). The body carries the published event's aggregate,
-- so the projection needs no lookup in the log (ADR B02). `consumer_ids` lists the
-- consumer chosen in each group, or null, at the same positions. The row is inserted with
-- its consumer, and the assignment time comes from the event ID. A due time and a deadline
-- come from the body, so a replay knows them (RFC 0035). Due work is never assigned when it is
-- queued: the step assigns it after its time.
CREATE FUNCTION on_event_queued ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.event_body ? 'consumer_ids' AND pg_catalog.jsonb_array_length(NEW.event_body -> 'consumer_ids') <> pg_catalog.jsonb_array_length(NEW.event_body -> 'consumer_group_names') THEN
    RAISE EXCEPTION 'event queued lists % groups and % consumers', pg_catalog.jsonb_array_length(NEW.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_length(NEW.event_body -> 'consumer_ids')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NEW.event_body ? 'due_at' AND NEW.event_body ? 'consumer_ids' THEN
    RAISE EXCEPTION 'event queued with a due time lists consumers'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_due_queued_event, consumer_deadline_queued_event)
  SELECT
    queued.consumer_group_name,
    (NEW.event_body ->> 'event_id')::UUID,
    NEW.event_body ->> 'aggregate',
    queued.consumer_id::UUID,
    CASE WHEN queued.consumer_id IS NOT NULL THEN
      pg_catalog.uuid_extract_timestamp (NEW.event_id)
    END,
    (NEW.event_body ->> 'due_at')::TIMESTAMPTZ,
    (NEW.event_body ->> 'deadline_at')::TIMESTAMPTZ
  FROM
    ROWS FROM (pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(COALESCE(NEW.event_body -> 'consumer_ids', '[]'::JSONB))) AS queued (consumer_group_name, consumer_id);
  -- A paced group keeps the time of each assignment, and only the last `pace_events` of them
  -- (RFC 0035). One lookup for each group with a consumer: a group that is not paced has no
  -- row. Work that waits changes no window.
  IF NEW.event_body ? 'consumer_ids' THEN
    UPDATE
      consumer_group_paces AS paced
    SET
      pace_assigned = (paced.pace_assigned || pg_catalog.uuid_extract_timestamp (NEW.event_id))[GREATEST (1, pg_catalog.cardinality(paced.pace_assigned) + 2 - paced.pace_events) :]
    FROM
      ROWS FROM (pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(NEW.event_body -> 'consumer_ids')) AS queued (consumer_group_name, consumer_id)
    WHERE
      paced.consumer_group_name = queued.consumer_group_name
      AND queued.consumer_id IS NOT NULL;
  END IF;
  RETURN NULL;
END;
$$;
