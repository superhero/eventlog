-- event: function created
-- name: on_connection_closed
-- A consumer is its connection (ADR B05), so a closed connection is offline in every group.
-- A group that the consumer left before keeps its unregister time.
CREATE FUNCTION on_connection_closed ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  closed TIMESTAMPTZ := NEW.recorded_at;
BEGIN
  INSERT INTO connections_closed (connection_id, connection_closed)
    VALUES ((NEW.event_body ->> 'connection_id')::NUMERIC, closed);
  UPDATE
    consumers AS registered
  SET
    consumer_offline = closed,
    consumer_draining = EXISTS
    (
      SELECT
      FROM
        consumer_queues_unfinished (registered.consumer_group_name, ARRAY[registered.consumer_id], TRUE)
    )
  WHERE
    registered.consumer_id = (NEW.event_body ->> 'connection_id')::NUMERIC
    AND registered.consumer_offline IS NULL;
  RETURN NULL;
END;
$$;
