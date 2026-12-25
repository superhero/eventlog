-- event: procedure created
-- name: log_insert_and_queue_due_batch_with_retry
-- granted_to: publisher_log
-- Publishes one event with many roots and bodies as due work, in one call (RFC 0035, RFC
-- 0052). It is the batch form of log_insert_and_queue_due_with_retry. Each item has its own
-- due time, and its own deadline or SQL NULL for none. A NULL array of deadlines gives no
-- item a deadline. The other rules are those of log_insert_and_queue_batch_with_retry, and
-- the subscriptions are read once for the batch. After a deadlock or lock timeout, the whole
-- batch runs again after a short pause.
-- An item of an idempotent contract whose root already has the event, also from an earlier
-- item of the batch, is skipped: its place in the array holds the ID of the first such event, so
-- one ID can come twice (RFC 0057, question 4).
CREATE PROCEDURE log_insert_and_queue_due_batch_with_retry (aggregate TEXT, roots TEXT[], event TEXT, version TEXT, event_bodies JSONB[], due_ats TIMESTAMPTZ[], deadline_ats TIMESTAMPTZ[], OUT event_ids NUMERIC[])
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  attempt INTEGER := 1;
  published NUMERIC;
  -- The flag of an idempotent skip. The batch does not return it.
  skipped BOOLEAN;
  group_names TEXT[];
  item_count INTEGER := pg_catalog.cardinality(roots);
BEGIN
  IF aggregate_is_system (aggregate) THEN
    RAISE EXCEPTION 'aggregate % cannot be published', aggregate
      USING ERRCODE = 'insufficient_privilege', HINT = 'Publish only the events of your own aggregates. The system and the consumer entry points append the system events.';
  END IF;
  IF roots IS NULL OR event_bodies IS NULL OR due_ats IS NULL OR item_count <> pg_catalog.cardinality(event_bodies) OR item_count <> pg_catalog.cardinality(due_ats) OR item_count <> COALESCE(pg_catalog.cardinality(deadline_ats), item_count) THEN
    RAISE EXCEPTION 'a batch needs one root, one due time and at most one deadline for each body, not % roots, % bodies, % due times and % deadlines', item_count, pg_catalog.cardinality(event_bodies), pg_catalog.cardinality(due_ats), pg_catalog.cardinality(deadline_ats)
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF item_count > build_setting ('limits.batch_items') THEN
    RAISE EXCEPTION 'a batch has % items, and the limit is %', item_count, build_setting ('limits.batch_items')
      USING ERRCODE = 'program_limit_exceeded', HINT = 'Split the batch.';
  END IF;
  LOOP
    BEGIN
      event_ids := '{}';
      group_names := consumer_group_names_of_event (aggregate, event, version);
      FOR item IN 1 .. item_count LOOP
        CALL event_body_check (aggregate, event_bodies[item]);
        CALL contract_reject_supplied_version (aggregate, event, event_bodies[item]);
        published := NULL;
        CALL log_insert_and_queue_due (aggregate, roots[item], event, version, event_bodies[item], due_ats[item], deadline_ats[item], published, group_names, skipped);
        event_ids := event_ids || published;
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
