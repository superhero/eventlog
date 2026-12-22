-- event: procedure created
-- name: log_insert
-- Generates the event ID after acquiring the lock, so event_id order is commit order within an
-- aggregate. Without a connection, a trigger records the caller's (ADR B05). Only the private
-- consumer routines pass one: the consumer's, which the public entry points take from the
-- caller. The queue layer replaces it, so consumer coordination is ordered by group.
CREATE PROCEDURE log_insert (aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, INOUT event_id NUMERIC DEFAULT NULL, connection_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF aggregate <> 'system connection' THEN
    -- A connection event has no order to keep, so first appends from different connections
    -- do not wait for each other.
    PERFORM
      pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(aggregate, 0));
  END IF;
  INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id)
    VALUES (pg_catalog.nextval('log_event_id')::NUMERIC, aggregate, root, event, version, event_body, log_insert.connection_id)
  RETURNING
    log.event_id INTO event_id;
END;
$$;
