-- event: procedure created
-- name: log_insert_and_queue
-- Publishes in the caller transaction: the event, and `event queued` with every matching
-- group, when at least one group matches. The new rows wait behind the groups' older waiting
-- work, and go to free consumers in publication order (RFC 0023). `event queued` also lists
-- the consumer chosen in each group, or null, so the event needs no `event assigned` (RFC
-- 0019).
CREATE PROCEDURE log_insert_and_queue (aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, INOUT event_id NUMERIC DEFAULT NULL, group_names TEXT[] DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  coordination_event_id NUMERIC;
  chosen JSONB;
  queued JSONB;
BEGIN
  CALL log_insert (aggregate, root, event, version, event_body, event_id);
  -- An idempotent event that its root already has is not appended, so it is not published
  -- either. The call gives the ID of the event that exists (RFC 0057, question 4).
  IF event_id IS NULL THEN
    event_id := aggregate_root_event_id (aggregate, root, event);
    RETURN;
  END IF;
  -- A publish batch gives the groups, because it reads them once for all items (RFC 0052).
  group_names := COALESCE(group_names, consumer_group_names_of_event (aggregate, event, version));
  -- Without a matching group, the publication is only the event.
  IF group_names = '{}' THEN
    RETURN;
  END IF;
  chosen := consumer_queues_assign_waiting (group_names, event_id);
  queued := pg_catalog.jsonb_build_object('event_id', event_id_text (event_id), 'aggregate', aggregate, 'consumer_group_names', pg_catalog.to_jsonb (group_names));
  -- Without a free consumer, the event waits in every group, and the list is left out.
  IF chosen <> '{}' THEN
    queued := queued || pg_catalog.jsonb_build_object
    (
      'consumer_ids',
      (
        SELECT
          pg_catalog.jsonb_agg(chosen -> listed.group_name ORDER BY listed.ordinal)
        FROM pg_catalog.unnest(group_names)
        WITH ORDINALITY AS listed (group_name, ordinal)
      )
    );
  END IF;
  CALL log_insert ('system consumer coordination', event_id::TEXT, 'event queued', '1.0', queued, coordination_event_id);
  IF chosen <> '{}' THEN
    CALL consumer_queues_notify (event_id, aggregate, root, event, version, event_body, chosen);
  END IF;
END;
$$;
