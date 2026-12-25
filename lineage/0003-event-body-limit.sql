-- event: function created
-- name: event_body_limit
-- The largest event body that a caller can append, in bytes of its JSONB form (RFC 0034).
-- It bounds the cost of validation and storage. The build setting limits.event_body_bytes gives
-- it (RFC 0058). After a deployment, replace this function with a structure event. A replay
-- does not check the stored events again.
CREATE FUNCTION event_body_limit ()
  RETURNS INTEGER
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    build_setting ('limits.event_body_bytes')
$$;
