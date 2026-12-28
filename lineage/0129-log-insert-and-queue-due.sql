-- event: procedure created
-- name: log_insert_and_queue_due
-- Publishes work that becomes due at a time, in the caller transaction (RFC 0035). The due
-- time is the earliest time the work may be assigned, and the optional deadline the latest.
-- Both are stored in "event queued", in UTC, so a replay knows them and the session time zone
-- does not change the body (ADR B02, C02). It never assigns the event, even when its time has
-- passed: the step or a consumer that becomes free gets it, in the order of the due times, within the group's pace. So it
-- passes no event to the assignment, and "event queued" lists no consumer.
-- `skipped` is true when the event is idempotent and its root has it already, so nothing is
-- appended, and false otherwise. A schedule run records the skip from it (RFC 0057).
CREATE PROCEDURE log_insert_and_queue_due (aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, due_at TIMESTAMPTZ, deadline_at TIMESTAMPTZ, INOUT event_id NUMERIC DEFAULT NULL, group_names TEXT[] DEFAULT NULL, INOUT skipped BOOLEAN DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  coordination_event_id NUMERIC;
  queued JSONB;
BEGIN
  IF due_at IS NULL OR NOT pg_catalog.isfinite(due_at) THEN
    RAISE EXCEPTION 'due time % is not a finite time', due_at
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- At its deadline, unassigned work expires before the step assigns, so a deadline at the due
  -- time or before it would expire the work unseen.
  IF deadline_at IS NOT NULL AND (NOT pg_catalog.isfinite(deadline_at) OR deadline_at <= due_at) THEN
    RAISE EXCEPTION 'deadline % is not a finite time after the due time %', deadline_at, due_at
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  CALL log_insert (aggregate, root, event, version, event_body, event_id);
  -- An idempotent event that its root already has is not appended, so it is not published
  -- either. The call gives the ID of the event that exists (RFC 0057, question 4).
  IF event_id IS NULL THEN
    skipped := TRUE;
    event_id := aggregate_root_event_id (aggregate, root, event);
    RETURN;
  END IF;
  skipped := FALSE;
  -- A publish batch gives the groups, because it reads them once for all items (RFC 0052).
  group_names := COALESCE(group_names, consumer_group_names_of_event (aggregate, event, version));
  -- Without a matching group, the publication is only the event.
  IF group_names = '{}' THEN
    RETURN;
  END IF;
  queued := pg_catalog.jsonb_build_object('event_id', event_id_text (event_id), 'aggregate', aggregate, 'consumer_group_names', pg_catalog.to_jsonb (group_names), 'due_at', pg_catalog.to_char(pg_catalog.timezone('UTC', due_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  IF deadline_at IS NOT NULL THEN
    queued := queued || pg_catalog.jsonb_build_object('deadline_at', pg_catalog.to_char(pg_catalog.timezone('UTC', deadline_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  END IF;
  CALL log_insert ('system consumer coordination', event_id::TEXT, 'event queued', '1.0', queued, coordination_event_id);
END;
$$;
