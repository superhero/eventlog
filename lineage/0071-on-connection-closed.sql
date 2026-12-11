-- event: function created
-- name: on_connection_closed
-- A consumer is its connection (ADR B05), so a closed connection is offline in every group.
-- A group that the consumer left before keeps its unregister time.
CREATE FUNCTION on_connection_closed ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  closed TIMESTAMPTZ := pg_catalog.uuid_extract_timestamp (NEW.event_id);
BEGIN
  INSERT INTO connections_closed (connection_id, connection_closed)
    VALUES ((NEW.event_body ->> 'connection_id')::UUID, closed);
  UPDATE
    consumers AS registered
  SET
    consumer_offline = closed,
    consumer_draining = EXISTS
    (
      SELECT
      FROM
        consumer_queues AS ongoing
      WHERE
        ongoing.consumer_group_name = registered.consumer_group_name
        AND ongoing.consumer_id = registered.consumer_id
        AND ongoing.consumer_confirmed_queued_event IS NOT NULL
        AND ongoing.consumer_finalized_queued_event IS NULL
        AND ongoing.consumer_dead_lettered_queued_event IS NULL
    )
  WHERE
    registered.consumer_id = (NEW.event_body ->> 'connection_id')::UUID
    AND registered.consumer_offline IS NULL;
  RETURN NULL;
END;
$$;
