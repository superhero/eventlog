-- event: procedure created
-- name: login_profiles_save_with_retry
-- granted_to: writer_profile
-- Saving the own profile is a capability of its own (ADR C04, RFC 0051). Raises every failure to the caller (ADR B03), and retries a deadlock or lock
-- timeout, as the other entry points do.
CREATE PROCEDURE login_profiles_save_with_retry (name TEXT, title TEXT, email TEXT, OUT event_id NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  attempt INTEGER := 1;
BEGIN
  LOOP
    BEGIN
      CALL login_profiles_save (name, title, email, event_id);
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
