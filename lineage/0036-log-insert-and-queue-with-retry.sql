-- event: procedure created
-- name: log_insert_and_queue_with_retry
-- granted_to: publisher_log
-- Raises every failure to the caller, and the server log records it (ADR B03). After a
-- deadlock or lock timeout, the publication runs again after a short pause, before the error is
-- raised, as log_insert_with_retry does. A serialization failure needs a new transaction, so it
-- is raised at once.
CREATE PROCEDURE log_insert_and_queue_with_retry (aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, OUT event_id NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  attempt INTEGER := 1;
BEGIN
  LOOP
    BEGIN
      -- The system appends the events of its own aggregates, so no one publishes them (RFC
      -- 0032). The rule is one compare, so it stays here, not in a shared routine (RFC 0036,
      -- SC7).
      IF aggregate_is_system (aggregate) THEN
        RAISE EXCEPTION 'aggregate % cannot be published', aggregate
          USING ERRCODE = 'insufficient_privilege', HINT = 'Publish only the events of your own aggregates. The system and the consumer entry points append the system events.';
      END IF;
      CALL event_body_check (aggregate, event_body);
      CALL contract_reject_supplied_version (aggregate, event, event_body);
      CALL log_insert_and_queue (aggregate, root, event, version, event_body, event_id);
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
