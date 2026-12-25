-- event: function created
-- name: on_connection_registered
-- The channel comes from the stored token, so a replay gives each connection the same channel
-- (ADR B02). Only this routine makes the name of a channel.
CREATE FUNCTION on_connection_registered ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
    VALUES (NEW.event_id, (NEW.event_body ->> 'pg_backend_pid')::INTEGER, (NEW.event_body ->> 'pg_backend_start')::TIMESTAMPTZ, NEW.pg_session_user, 'consumer_' || (NEW.event_body ->> 'channel_token'));
  RETURN NULL;
END;
$$;
