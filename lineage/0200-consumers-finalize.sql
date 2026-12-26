-- event: procedure created
-- name: consumers_finalize
-- A finalization frees a slot of the unfinished work, so in a group with limits it gives waiting
-- work to the free consumers, as a confirmation does (RFC 0069, question 6). In a group with no
-- limits it frees no slot, so it only appends the event and reads one key.
CREATE PROCEDURE consumers_finalize (consumer_group_name TEXT, consumer_id NUMERIC, finalized_event_id NUMERIC, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  group_name TEXT := normalize_lowercased_text (consumer_group_name);
BEGIN
  CALL log_insert ('system consumer coordination', group_name, 'event finalized', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (finalized_event_id), 'consumer_group_name', consumer_group_name, 'consumer_id', event_id_text (consumers_finalize.consumer_id)), event_id, consumers_finalize.consumer_id);
  IF EXISTS
  (
    SELECT
    FROM
      consumer_group_limits AS limited
    WHERE
      limited.consumer_group_name = group_name
  ) THEN
    PERFORM
      consumer_queues_assign_waiting (ARRAY[group_name]);
  END IF;
END;
$$;
