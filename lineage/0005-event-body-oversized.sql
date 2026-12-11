-- event: function created
-- name: event_body_oversized
-- Whether a caller's body is over the limit. Structure events are not limited, so a low
-- limit cannot block the event that raises it again (RFC 0036, BL5). A limit of NULL
-- rejects each body, so a wrong replacement does not turn the limit off.
CREATE FUNCTION event_body_oversized (aggregate TEXT, event_body JSONB)
  RETURNS BOOLEAN
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    aggregate IS DISTINCT FROM 'system derived behavior'
    AND event_body IS NOT NULL
    AND (body_limit.value IS NULL OR event_body_size (event_body) > body_limit.value)
  FROM
  (
    SELECT
      event_body_limit () AS value
  ) AS body_limit
$$;
