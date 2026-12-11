-- event: function created
-- name: event_body_limit
-- The largest event body that a caller can append, in bytes of its JSONB form (RFC 0034).
-- It bounds the cost of validation and storage. To change it, replace this function with a
-- structure event. A replay does not check the stored events again.
CREATE FUNCTION event_body_limit ()
  RETURNS INTEGER
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    1048576
$$;
