-- event: procedure created
-- name: system_settings_change
-- Appends a change of one setting (RFC 0058). The root is the key, which the body names. The
-- contract of each event fixes its key and, for a pg_cron job, the job, so the body of one event
-- cannot change another setting. log_insert_with_retry refuses the aggregate, so only this
-- procedure appends it.
CREATE PROCEDURE system_settings_change (event TEXT, event_body JSONB, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  CALL log_insert ('system setting', event_body ->> 'setting', event, '1.0', event_body, event_id);
END;
$$;
