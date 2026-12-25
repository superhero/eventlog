-- event: procedure created
-- name: concurrent_indexes_schedule_with_retry
-- granted_to: indexer_log
-- Raises every failure to the caller (ADR B03), and retries a deadlock or lock timeout, as
-- the other entry points do. Scheduling an index build is a capability of its own, so it
-- has its own role (ADR C04, RFC 0031).
CREATE PROCEDURE concurrent_indexes_schedule_with_retry (index_name TEXT, action TEXT, definition TEXT, OUT event_id NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  attempt INTEGER := 1;
BEGIN
  LOOP
    BEGIN
      CALL concurrent_indexes_schedule (index_name, action, definition, event_id);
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
