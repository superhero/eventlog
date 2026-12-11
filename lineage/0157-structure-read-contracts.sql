-- event: function created
-- name: structure_read_contracts
-- granted_to: reader_structure
-- The registered contracts, with their schemas, for an administrator (RFC 0051). The system
-- contracts are in the list too: the caller decides what to show. The versions of one event
-- are in numeric order, so 1.10 comes after 1.9. An idempotent contract skips an append to a
-- root that has the event (RFC 0057).
CREATE FUNCTION structure_read_contracts ()
  RETURNS TABLE
  (
    aggregate TEXT,
    event TEXT,
    version TEXT,
    format TEXT,
    schema JSONB,
    idempotent BOOLEAN
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  AS $$
  SELECT
    c.aggregate,
    c.event,
    c.version,
    c.format,
    c.schema,
    c.idempotent
  FROM
    contract AS c
  ORDER BY
    c.aggregate,
    c.event,
    pg_catalog.split_part(c.version, '.', 1)::INTEGER,
  pg_catalog.split_part(c.version, '.', 2)::INTEGER;
$$;
