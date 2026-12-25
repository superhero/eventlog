-- event: function created
-- name: event_body_redacted
-- The body of an event as a client can read it. The token of a "connection registered" event
-- gives the notification channel of a consumer, and each login can LISTEN on a channel that it
-- knows. Thus no client reads the token, only the log owner does (ADR E03). Each routine that
-- returns the body of any event to a client calls this function.
CREATE FUNCTION event_body_redacted (aggregate TEXT, event_body JSONB)
  RETURNS JSONB
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    CASE WHEN $1 = 'system connection' THEN
      $2 - 'channel_token'
    ELSE
      $2
    END;
$$;
