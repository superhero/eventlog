-- event: procedure created
-- name: consumers_finalize
-- A finalization frees a slot of the unfinished work, so in a group with limits it gives waiting
-- work to the free consumers, as a confirmation does (RFC 0069, question 6). In a group with no
-- limits it frees no slot, so it only appends the event and reads one key. When no work waits, the
-- slot stays free and no assignment pass is necessary.
-- The row of the limits is updated before the read of the waiting work, and also when none waits. Under
-- REPEATABLE READ, a finalization that does not see new waiting work, and a publication that does
-- not see the free slot, then fail with 40001 (ADR C02). Without the update, the work would
-- wait with a free slot.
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
    UPDATE
      consumer_group_limits AS limited
    SET
      limit_consumer_unconfirmed = limited.limit_consumer_unconfirmed
    WHERE
      limited.consumer_group_name = group_name;
    -- Due work whose time has passed also gets the slot (RFC 0035, design C1).
    IF consumer_queues_next_waiting (group_name, '{}', 'Infinity'::NUMERIC, pg_catalog.clock_timestamp()) IS NOT NULL OR consumer_queues_earliest_due (group_name) <= pg_catalog.clock_timestamp() THEN
      PERFORM
        consumer_queues_assign_waiting (ARRAY[group_name]);
    END IF;
  END IF;
END;
$$;
