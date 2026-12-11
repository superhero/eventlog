-- event: procedure created
-- name: event_body_check
-- Rejects a caller's body over the limit (RFC 0034). The entry points call it before the
-- validation, so an oversized body costs neither the lock nor the validation. The system's
-- own appends are not checked: their bodies do not come from a caller, and a low limit must not block them.
CREATE PROCEDURE event_body_check (aggregate TEXT, event_body JSONB)
LANGUAGE plpgsql
AS $$
BEGIN
  IF event_body_oversized (aggregate, event_body) THEN
    RAISE EXCEPTION 'event body of % bytes exceeds the limit of % bytes', event_body_size (event_body), event_body_limit ()
      USING ERRCODE = 'program_limit_exceeded', HINT = 'Store large content elsewhere, and put a reference to it in the event.';
  END IF;
END;
$$;
