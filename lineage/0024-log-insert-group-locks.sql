-- event: routine replaced
-- name: log_insert
-- Consumer coordination is ordered within each consumer group instead of the aggregate, so
-- unrelated groups do not wait for each other. Groups are locked in name order to avoid
-- deadlocks.
-- Without a connection, a trigger records the caller's (ADR B05). Only the private consumer
-- routines pass one: the consumer's, which the public entry points take from the caller.
CREATE OR REPLACE PROCEDURE log_insert (aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, INOUT event_id NUMERIC DEFAULT NULL, connection_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  group_name TEXT;
BEGIN
  IF aggregate = 'system consumer coordination' THEN
    FOR group_name IN
      SELECT DISTINCT
        normalize_lowercased_text (listed.value)
      FROM
        pg_catalog.jsonb_array_elements_text(
          CASE WHEN pg_catalog.jsonb_typeof(event_body -> 'consumer_group_names') = 'array' THEN
            event_body -> 'consumer_group_names'
          WHEN pg_catalog.jsonb_typeof(event_body -> 'consumer_group_name') = 'string' THEN
            pg_catalog.jsonb_build_array(event_body -> 'consumer_group_name')
          ELSE
            '[]'::JSONB
          END) AS listed (value)
      ORDER BY
        1
    LOOP
      CALL consumer_group_lock (group_name);
    END LOOP;
  ELSIF aggregate <> 'system connection' THEN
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
