-- event: function created
-- name: on_connection_registered
CREATE FUNCTION on_connection_registered ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)
    VALUES (NEW.event_id, (NEW.event_body ->> 'pg_backend_pid')::INTEGER, (NEW.event_body ->> 'pg_backend_start')::TIMESTAMPTZ, NEW.pg_session_user);
  RETURN NULL;
END;
$$;
