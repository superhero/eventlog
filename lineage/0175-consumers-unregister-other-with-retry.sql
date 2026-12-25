-- event: procedure created
-- name: consumers_unregister_other_with_retry
-- granted_to: writer_log, publisher_log
-- An administrator unregisters another consumer, for example from the admin portal, and
-- releases its unconfirmed work (RFC 0051). The events reference the caller's connection, so
-- the log shows who unregistered it (ADR B05). The consumer must be online in the group.
-- This check is fast, and consumers_unregister checks again under the group lock, so a
-- consumer that unregisters itself at the same time is not unregistered twice. A retry does
-- not repeat the failed check: 55000 goes to the caller. The call needs READ COMMITTED, else
-- SQLSTATE 25000 (consumers_unregister). That check comes first, so another level always
-- gives 25000, also for a consumer that is offline, and records no connection.
-- consumers_unregister checks the level again for each other caller that gives an actor.
-- Raises every failure to the caller (ADR B03), and retries a deadlock or lock timeout, as
-- the other entry points do.
CREATE PROCEDURE consumers_unregister_other_with_retry (consumer_group_name TEXT, consumer_id NUMERIC, OUT event_id NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  actor_id NUMERIC;
  attempt INTEGER := 1;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'unregistering another consumer needs READ COMMITTED, not %', pg_catalog.upper(pg_catalog.current_setting('transaction_isolation'))
      USING ERRCODE = 'invalid_transaction_state', HINT = 'Unregister the consumer in a READ COMMITTED transaction, so the check under the group lock reads the latest state.';
  END IF;
  IF NOT EXISTS
  (
    SELECT
    FROM
      consumers AS registered
    WHERE
      registered.consumer_group_name = normalize_lowercased_text (consumers_unregister_other_with_retry.consumer_group_name)
      AND registered.consumer_id = consumers_unregister_other_with_retry.consumer_id
      AND registered.consumer_offline IS NULL
  ) THEN
    RAISE EXCEPTION 'consumer % is not online in group %', consumers_unregister_other_with_retry.consumer_id, consumers_unregister_other_with_retry.consumer_group_name
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  CALL connections_record (actor_id);
  LOOP
    BEGIN
      CALL consumers_unregister (consumers_unregister_other_with_retry.consumer_group_name, consumers_unregister_other_with_retry.consumer_id, event_id, actor_id);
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
