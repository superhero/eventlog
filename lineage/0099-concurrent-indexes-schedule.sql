-- event: procedure created
-- name: concurrent_indexes_schedule
-- Schedules a concurrent index build, and queues it for the index builder, as a publication
-- does (RFC 0031). A replay copies "event queued", so this queues only once (G1). The
-- builder runs the definition as the owner, as its only statement, so it must be exactly one
-- CREATE or DROP INDEX CONCURRENTLY of the named index (CI5).
CREATE PROCEDURE concurrent_indexes_schedule (index_name TEXT, action TEXT, definition TEXT, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
AS $$
DECLARE
  chosen JSONB;
  queued NUMERIC;
  -- PL/pgSQL ends an IF condition at the first THEN, so the CASE is a variable. The name is
  -- part of a pattern, so it must be a plain identifier.
  expected BOOLEAN := index_name ~ '^[a-z_][a-z0-9_]*$' AND CASE action
  WHEN 'create' THEN
    definition ~ ('^CREATE (UNIQUE )?INDEX CONCURRENTLY IF NOT EXISTS ' || index_name || ' ON [^;]+$')
  WHEN 'drop' THEN
    definition = 'DROP INDEX CONCURRENTLY IF EXISTS ' || index_name
  ELSE
    FALSE
  END;
BEGIN
  IF expected IS NOT TRUE THEN
    RAISE EXCEPTION 'concurrent index % has an unexpected definition', index_name
      USING ERRCODE = 'invalid_object_definition', HINT = 'Use one statement: CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS <name> ON ..., or DROP INDEX CONCURRENTLY IF EXISTS <name>.';
  END IF;
  CALL log_insert ('system derived behavior', index_name, 'concurrent index scheduled', '1.0', pg_catalog.jsonb_build_object('name', index_name, 'action', action, 'definition', definition), event_id);
  chosen := consumer_queues_assign_waiting (ARRAY['index builder'], event_id);
  CALL log_insert ('system consumer coordination', event_id::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (event_id), 'aggregate', 'system derived behavior', 'consumer_group_names', pg_catalog.jsonb_build_array('index builder')) || CASE WHEN chosen <> '{}' THEN
      pg_catalog.jsonb_build_object('consumer_ids', pg_catalog.jsonb_build_array(chosen -> 'index builder'))
    ELSE
      '{}'::JSONB
    END, queued);
END;
$$;
