-- event: function created
-- name: event_path
-- An aggregate or event as an ltree path: each space is a dot (RFC 0038).
CREATE FUNCTION event_path (name TEXT)
  RETURNS ltree
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    pg_catalog.replace(name, ' ', '.')::ltree
$$;
