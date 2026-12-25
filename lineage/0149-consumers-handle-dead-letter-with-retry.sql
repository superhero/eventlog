-- event: procedure created
-- name: consumers_handle_dead_letter_with_retry
-- granted_to: writer_log, publisher_log
-- Raises every failure to the caller (ADR B03), and retries a deadlock or lock timeout, as
-- the other entry points do. The handler is the caller's connection, a consumer of the group
-- or another connection, for example the admin portal (ADR B05, RFC 0051).
CREATE PROCEDURE consumers_handle_dead_letter_with_retry (consumer_group_name TEXT, dead_letter_event_id NUMERIC, OUT event_id NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  consumer_id NUMERIC;
  attempt INTEGER := 1;
BEGIN
  CALL connections_record (consumer_id);
  LOOP
    BEGIN
      CALL consumers_handle_dead_letter (consumer_group_name, consumer_id, dead_letter_event_id, event_id);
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
