-- event: procedure created
-- name: system_settings_change_with_retry
-- granted_to: writer_setting
-- A change of a setting is a capability of its own (ADR C04, RFC 0058): make config connects with
-- a login that has writer_setting. Raises every failure to the caller (ADR B03), and retries a
-- deadlock or lock timeout, as the other entry points do.
CREATE PROCEDURE system_settings_change_with_retry (event TEXT, event_body JSONB, OUT event_id NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  attempt INTEGER := 1;
BEGIN
  LOOP
    BEGIN
      CALL system_settings_change (event, event_body, event_id);
      RETURN;
    EXCEPTION
      WHEN deadlock_detected OR lock_not_available THEN
        IF attempt >= build_setting ('writes.retry_attempts') THEN
          RAISE;
        END IF;
    END;
    attempt := attempt + 1;
    PERFORM
      pg_catalog.pg_sleep(build_setting_seconds ('writes.retry_pause_ms') * attempt);
  END LOOP;
END;
$$;
