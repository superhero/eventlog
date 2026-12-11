-- event: function created
-- name: on_consumer_registered
-- The consumer ID is the ID of the connection that appends the registration, so a connection
-- can register only itself (ADR B05). The times come from the event ID, so a replay rebuilds
-- them (RFC 0019, P3).
CREATE FUNCTION on_consumer_registered ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF (NEW.event_body ->> 'consumer_id')::UUID IS DISTINCT FROM NEW.connection_id THEN
    RAISE EXCEPTION 'consumer % is not the connection that registers it', NEW.event_body ->> 'consumer_id'
      USING ERRCODE = 'insufficient_privilege', HINT = 'Register with consumers_register_with_retry, which names the caller''s connection.';
  END IF;
  INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, pg_session_user)
    VALUES (normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name'), NEW.connection_id, pg_catalog.uuid_extract_timestamp (NEW.event_id), NEW.pg_session_user)
    -- An unregistered consumer registers again on its connection and comes back online.
  ON CONFLICT (consumer_group_name, consumer_id)
    DO UPDATE SET
      consumer_online = EXCLUDED.consumer_online, consumer_offline = NULL;
  RETURN NULL;
END;
$$;
