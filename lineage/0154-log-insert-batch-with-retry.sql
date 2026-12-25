-- event: procedure created
-- name: log_insert_batch_with_retry
-- granted_to: writer_log, publisher_log, deriver_log
-- Appends one event with many roots and bodies, in one call (RFC 0052). It is the batch form
-- of log_insert_with_retry, with the same roles and checks. A batch has one aggregate, event
-- and version, because a batch of different events would lock more aggregates until the
-- commit. The checks of the event and the roles run once for the batch, and the checks of
-- the root and the body run for each item. The event IDs have the order of the items. One
-- failure fails the whole batch, and the error stays unchanged (ADR B03), so it does not name
-- the item. The limit of items bounds the time that the aggregate stays locked. The build
-- setting limits.batch_items gives it (RFC 0058). After a deadlock or lock timeout, the whole
-- batch runs again after a short pause, as the single append does.
-- An item of an idempotent contract whose root already has the event, also from an earlier
-- item of the batch, is skipped: its place in the array holds the ID of the first such event, so
-- one ID can come twice (RFC 0057, question 4).
CREATE PROCEDURE log_insert_batch_with_retry (aggregate TEXT, roots TEXT[], event TEXT, version TEXT, event_bodies JSONB[], OUT event_ids NUMERIC[])
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  attempt INTEGER := 1;
  appended NUMERIC;
  item_count INTEGER := pg_catalog.cardinality(roots);
BEGIN
  IF roots IS NULL OR event_bodies IS NULL OR item_count <> pg_catalog.cardinality(event_bodies) THEN
    RAISE EXCEPTION 'a batch needs one root for each body, not % roots and % bodies', item_count, pg_catalog.cardinality(event_bodies)
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF item_count > build_setting ('limits.batch_items') THEN
    RAISE EXCEPTION 'a batch has % items, and the limit is %', item_count, build_setting ('limits.batch_items')
      USING ERRCODE = 'program_limit_exceeded', HINT = 'Split the batch.';
  END IF;
  LOOP
    BEGIN
      event_ids := '{}';
      CALL log_insert_check_event (aggregate, event);
      FOR item IN 1 .. item_count LOOP
        appended := NULL;
        CALL log_insert_checked (aggregate, roots[item], event, version, event_bodies[item], appended);
        event_ids := event_ids || appended;
      END LOOP;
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
