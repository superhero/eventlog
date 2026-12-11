-- event: function created
-- name: event_body_size
-- The size of an event body, in bytes of its JSONB form before compression (RFC 0034). A
-- body from a client is not compressed, so its stored size costs nothing to read. A body
-- read from a table can be compressed, so it is expanded first (RFC 0036, BL3).
CREATE FUNCTION event_body_size (event_body JSONB)
  RETURNS INTEGER
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    pg_catalog.pg_column_size(
      CASE WHEN pg_catalog.pg_column_compression (event_body) IS NULL THEN
        event_body
      ELSE
        event_body::TEXT::JSONB
      END)
$$;
