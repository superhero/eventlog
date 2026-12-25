-- event: procedure created
-- name: consumers_register_with_retry
-- granted_to: writer_log, publisher_log
-- Raises every failure to the caller (ADR B03), and retries a deadlock or lock timeout, as
-- the other entry points do. The consumer is the caller's connection: its ID
-- is the connection ID (ADR B05). The group "index builder" is reserved for the system: its
-- run gives the definition of each item to pg_cron, which runs it as the owner. Only that run
-- registers a consumer of the group, with consumers_register (ADR C04, RFC 0031).
CREATE PROCEDURE consumers_register_with_retry (consumer_group_name TEXT, OUT event_id NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  consumer_id NUMERIC;
  attempt INTEGER := 1;
BEGIN
  IF normalize_lowercased_text (consumer_group_name) = 'index builder' THEN
    RAISE EXCEPTION 'consumer group % is reserved for the system', normalize_lowercased_text (consumer_group_name)
      USING ERRCODE = 'insufficient_privilege', HINT = 'The index builder is the only consumer of this group. Use a different name.';
  END IF;
  CALL connections_record (consumer_id);
  LOOP
    BEGIN
      CALL consumers_register (consumer_group_name, consumer_id, event_id);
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
