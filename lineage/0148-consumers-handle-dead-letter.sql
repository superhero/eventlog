-- event: procedure created
-- name: consumers_handle_dead_letter
-- The group's service marks a dead letter as handled (RFC 0029). What it did with the work
-- depends on its domain. The log records only that it is handled.
CREATE PROCEDURE consumers_handle_dead_letter (consumer_group_name TEXT, consumer_id NUMERIC, dead_letter_event_id NUMERIC, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  CALL log_insert ('system consumer coordination', normalize_lowercased_text (consumer_group_name), 'dead letter handled', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (dead_letter_event_id), 'consumer_group_name', consumer_group_name), event_id, consumers_handle_dead_letter.consumer_id);
END;
$$;
