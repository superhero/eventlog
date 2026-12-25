-- event: function created
-- name: on_consumer_unregistered
-- The row stays, so queue history keeps its consumer. An absent or offline consumer is a no-op.
-- The consumer is the one in the body. The entry points decide who can unregister it: its
-- own connection, or an administrator through consumers_unregister_other_with_retry. The
-- event references the connection that appended it (ADR B05, RFC 0051).
CREATE FUNCTION on_consumer_unregistered ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  UPDATE
    consumers AS registered
  SET
    consumer_offline = NEW.recorded_at,
    consumer_draining = EXISTS
    (
      SELECT
      FROM
        consumer_queues_unfinished (registered.consumer_group_name, ARRAY[registered.consumer_id], TRUE)
    )
  WHERE
    registered.consumer_group_name = normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name')
    AND registered.consumer_id = (NEW.event_body ->> 'consumer_id')::NUMERIC
    AND registered.consumer_offline IS NULL;
  RETURN NULL;
END;
$$;
