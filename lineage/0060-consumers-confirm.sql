-- event: procedure created
-- name: consumers_confirm
-- A confirmation frees the consumer, so it gets the next waiting work of the group (RFC
-- 0023).
CREATE PROCEDURE consumers_confirm (consumer_group_name TEXT, consumer_id UUID, confirmed_event_id UUID, INOUT event_id UUID DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  CALL log_insert ('system consumer coordination', normalize_lowercased_text (consumer_group_name), 'event confirmed', '1.0', pg_catalog.jsonb_build_object('event_id', confirmed_event_id, 'consumer_group_name', consumer_group_name, 'consumer_id', consumers_confirm.consumer_id), event_id, consumers_confirm.consumer_id);
  PERFORM
    consumer_queues_assign_waiting (ARRAY[normalize_lowercased_text (consumer_group_name)]);
END;
$$;
