-- event: function created
-- name: on_event_appended
-- Records the connection on each event, so a client cannot choose it. An event given a
-- connection, as in a replay, keeps it. A "connection registered" event appended here gets a
-- later ID than the event that needed it, so that event gets a new ID and a new time: a
-- replay in ID order (ADR B02) then inserts the connection first. The root of a "connection registered" event
-- is its own ID, which is the connection ID (RFC 0044).
CREATE FUNCTION on_event_appended ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  recorded NUMERIC;
BEGIN
  IF NEW.connection_id IS NULL AND NOT (NEW.aggregate = 'system connection' AND NEW.event = 'connection registered') THEN
    CALL connections_identify (recorded);
    NEW.connection_id := recorded;
    IF NEW.connection_id > NEW.event_id THEN
      NEW.event_id := pg_catalog.nextval('log_event_id')::NUMERIC;
      NEW.recorded_at := pg_catalog.clock_timestamp();
    END IF;
  ELSIF NEW.aggregate = 'system connection' AND NEW.event = 'connection registered' THEN
    NEW.root := NEW.event_id::TEXT;
  END IF;
  RETURN NEW;
END;
$$;
