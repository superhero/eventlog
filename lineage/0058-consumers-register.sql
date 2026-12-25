-- event: procedure created
-- name: consumers_register
-- A consumer that comes online gets the oldest waiting work of its group (RFC 0023). The
-- consumer ID is the ID of the connection that registers it (ADR B05).
CREATE PROCEDURE consumers_register (consumer_group_name TEXT, consumer_id NUMERIC, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  CALL log_insert ('system consumer coordination', normalize_lowercased_text (consumer_group_name), 'consumer registered', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', consumer_group_name, 'consumer_id', event_id_text (consumers_register.consumer_id)), event_id, consumers_register.consumer_id);
  PERFORM
    consumer_queues_assign_waiting (ARRAY[normalize_lowercased_text (consumer_group_name)]);
END;
$$;
