-- event: procedure created
-- name: log_insert_with_retry
-- granted_to: writer_log, publisher_log, deriver_log
-- Raises every failure to the caller, and the server log records it (ADR B03). After a
-- deadlock or lock timeout, the append runs again after a short pause, before the error is
-- raised. The build settings writes.retry_attempts and writes.retry_pause_ms give the number of
-- attempts and the pause (RFC 0058). A serialization failure needs a new transaction, so it is
-- raised at once.
-- The two blocks in the loop are the bodies of log_insert_check_event and log_insert_checked,
-- which the batch append calls (RFC 0052). They are inline here, because two calls cost the
-- single append about 7 % (RFC 0052, benchmark). The pgTAP test batch-writes.sql fails when
-- a block differs from its procedure. The root comes after the aggregate (RFC 0044).
CREATE PROCEDURE log_insert_with_retry (aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, OUT event_id NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  attempt INTEGER := 1;
BEGIN
  LOOP
    BEGIN
      BEGIN
        IF NOT pg_catalog.pg_has_role(SESSION_USER, 'writer_log', 'MEMBER') AND NOT aggregate_is_system (aggregate) THEN
          RAISE EXCEPTION 'only writers can append to aggregate %', aggregate
            USING ERRCODE = 'insufficient_privilege', HINT = 'Publishers can append only to system aggregates.';
        END IF;
        -- The word "system" starts only the four system aggregates that a client appends to (RFC 0044).
        -- "system login" has its own entry point, login_profiles_save_with_retry, so it is refused here.
        IF aggregate_is_system (aggregate) AND aggregate NOT IN ('system contract', 'system consumer coordination', 'system derived behavior', 'system connection') THEN
          RAISE EXCEPTION 'aggregate % is reserved for the system', aggregate
            USING ERRCODE = 'insufficient_privilege', HINT = 'An aggregate that starts with the word system is a system aggregate.';
        END IF;
        -- One test of the aggregate for each append: the checks below it are for rare events.
        IF aggregate = 'system derived behavior' THEN
          IF NOT pg_catalog.pg_has_role(SESSION_USER, 'deriver_log', 'MEMBER') THEN
            RAISE EXCEPTION 'only derivers can append to aggregate %', aggregate
              USING ERRCODE = 'insufficient_privilege', HINT = 'Derived behavior runs as the owner, so it needs deriver_log.';
          END IF;
          IF event IN ('concurrent index scheduled', 'concurrent index succeeded', 'concurrent index failed') THEN
            RAISE EXCEPTION 'only the system appends %', event
              USING ERRCODE = 'insufficient_privilege', HINT = 'The index builder appends the result. Schedule a build with concurrent_indexes_schedule_with_retry, which needs indexer_log (RFC 0031).';
          END IF;
        END IF;
        IF aggregate = 'system connection' THEN
          RAISE EXCEPTION 'only the system appends %', event
            USING ERRCODE = 'insufficient_privilege', HINT = 'A connection is recorded by the first append from it.';
        END IF;
        IF aggregate = 'system consumer coordination' AND event IN ('event dead-lettered', 'event recovered') THEN
          RAISE EXCEPTION 'only the system appends %', event
            USING ERRCODE = 'insufficient_privilege', HINT = 'An assignment recovers or dead-letters the unfinished work of a closed connection.';
        END IF;
        IF aggregate = 'system consumer coordination' AND event = 'dead letter handled' THEN
          RAISE EXCEPTION 'only the handle entry point can append %', event
            USING ERRCODE = 'insufficient_privilege', HINT = 'Handle a dead letter with consumers_handle_dead_letter_with_retry, on any connection.';
        END IF;
        -- The step decides these from the clock, in the live path only (RFC 0035).
        IF aggregate = 'system consumer coordination' AND event IN ('event expired', 'schedule run') THEN
          RAISE EXCEPTION 'only the system appends %', event
            USING ERRCODE = 'insufficient_privilege', HINT = 'The step expires work after its deadline, and runs a schedule after its due time.';
        END IF;
        -- A pace limits the work of a whole group, so it is a capability of its own (ADR C04,
        -- RFC 0035). The role adds to the role that calls this procedure, and grants nothing alone.
        IF aggregate = 'system consumer coordination' AND event IN ('consumer group paced', 'consumer group unpaced') AND NOT pg_catalog.pg_has_role(SESSION_USER, 'pacer_consumer_group', 'MEMBER') THEN
          RAISE EXCEPTION 'only pacers can append %', event
            USING ERRCODE = 'insufficient_privilege', HINT = 'Pacing a group needs pacer_consumer_group.';
        END IF;
        -- A limit reduces the work of a whole group too, and has a role of its own (RFC 0069).
        IF aggregate = 'system consumer coordination' AND event IN ('consumer group limited', 'consumer group unlimited') AND NOT pg_catalog.pg_has_role(SESSION_USER, 'limiter_consumer_group', 'MEMBER') THEN
          RAISE EXCEPTION 'only limiters can append %', event
            USING ERRCODE = 'insufficient_privilege', HINT = 'Limiting a group needs limiter_consumer_group.';
        END IF;
        -- A schedule publishes its event later, as the system, so it needs both the right to
        -- publish and its own role (ADR C04, RFC 0035).
        IF aggregate = 'system consumer coordination' AND event IN ('schedule registered', 'schedule removed') THEN
          IF NOT (pg_catalog.pg_has_role(SESSION_USER, 'publisher_log', 'MEMBER') AND pg_catalog.pg_has_role(SESSION_USER, 'scheduler_log', 'MEMBER')) THEN
            RAISE EXCEPTION 'only schedulers that are publishers can append %', event
              USING ERRCODE = 'insufficient_privilege', HINT = 'A schedule publishes events, so it needs scheduler_log and publisher_log.';
          END IF;
        END IF;
        IF aggregate = 'system consumer coordination' AND event IN ('consumer unregistered', 'event released') THEN
          RAISE EXCEPTION 'only the unregister entry point can append %', event
            USING ERRCODE = 'insufficient_privilege', HINT = 'Unregister with consumers_unregister_with_retry, which also reassigns unconfirmed work.';
        END IF;
        IF aggregate = 'system consumer coordination' AND event IN ('consumer registered', 'event confirmed', 'event finalized') THEN
          RAISE EXCEPTION 'only the % entry point can append %', CASE event
            WHEN 'consumer registered' THEN
              'register'
            WHEN 'event confirmed' THEN
              'confirm'
            ELSE
              'finalize'
            END, event
            USING ERRCODE = 'insufficient_privilege', HINT = 'Use consumers_register_with_retry, consumers_confirm_with_retry or consumers_finalize_with_retry, which also assign waiting work.';
        END IF;
        IF aggregate = 'system consumer coordination' AND event IN ('event queued', 'event assigned') THEN
          RAISE EXCEPTION 'only a publication can append %', event
            USING ERRCODE = 'insufficient_privilege', HINT = 'Publish the event with the publish procedure.';
        END IF;
      END;
      DECLARE
        expected_root TEXT;
      BEGIN
        -- The schedule lock comes before the event ID, so a run and a registration or removal of
        -- the schedule commit in ID order.
        IF aggregate = 'system consumer coordination' AND event IN ('schedule registered', 'schedule removed') THEN
          CALL schedule_lock (event_body ->> 'schedule_name');
        END IF;
        -- A system contract that no event uses yet can be removed, and then the system's own
        -- append fails (RFC 0032).
        IF aggregate = 'system contract' AND aggregate_is_system (normalize_lowercased_text (event_body ->> 'aggregate')) THEN
          RAISE EXCEPTION 'only the system registers or removes contracts of aggregate %', event_body ->> 'aggregate'
            USING ERRCODE = 'insufficient_privilege', HINT = 'The system appends its own events, so their contracts are part of the setup.';
        END IF;
        -- A structure or coordination event has the root of the object that it is about (RFC
        -- 0044). The system sets the root of a contract event. A body without the name is left
        -- for validation to reject.
        IF aggregate IN ('system derived behavior', 'system consumer coordination') THEN
          expected_root := CASE WHEN aggregate = 'system derived behavior' THEN
            event_body ->> 'name'
          WHEN event IN ('schedule registered', 'schedule removed') THEN
            normalize_lowercased_text (event_body ->> 'schedule_name')
          ELSE
            normalize_lowercased_text (event_body ->> 'consumer_group_name')
          END;
          IF root IS DISTINCT FROM expected_root AND expected_root IS NOT NULL THEN
            RAISE EXCEPTION 'the root of % is %, not %', event, expected_root, root
              USING ERRCODE = 'invalid_parameter_value', HINT = 'The root of a structure event is the name of its object. The root of a coordination event is the normalized name of its consumer group or schedule.';
          END IF;
          -- The system queues the work of the group "index builder", and the builder gives the
          -- definition of each item to pg_cron, which runs it as the owner. A subscription of that
          -- group would let a client run any SQL as the owner (ADR C04, RFC 0031). The system
          -- needs no subscription for it, so the name is refused for everyone. A limit could stop
          -- the builds, because the builder finalizes with no assignment pass (RFC 0069).
          IF event IN ('consumer group subscription registered', 'consumer group limited') AND expected_root = 'index builder' THEN
            RAISE EXCEPTION 'consumer group % is reserved for the system', expected_root
              USING ERRCODE = 'insufficient_privilege', HINT = 'The index builder is the only consumer of this group. Use a different name.';
          END IF;
        END IF;
        -- A subscription without a recovery mode or limit gets the build settings of the defaults in its body
        -- before the insert. Thus the projection reads only the body, and a replay gives the
        -- subscription the values of its registration (ADR B02, RFC 0058, review round 6).
        IF aggregate = 'system consumer coordination' AND event = 'consumer group subscription registered' AND pg_catalog.jsonb_typeof(event_body) = 'object' THEN
          event_body := pg_catalog.jsonb_build_object('recovery_mode', build_setting ('recovery.default_mode'), 'recovery_limit', build_setting ('recovery.default_limit')) || event_body;
        END IF;
        CALL event_body_check (aggregate, event_body);
        CALL contract_reject_supplied_version (aggregate, event, event_body);
        CALL log_insert (aggregate, root, event, version, event_body, event_id);
        -- An append of an idempotent event that its root already has is skipped, and gives the ID
        -- of the event that exists (RFC 0057, question 4).
        IF event_id IS NULL THEN
          event_id := aggregate_root_event_id (aggregate, root, event);
        END IF;
        -- The pacer steps only paced groups, so an unpaced group gets its waiting work here, as
        -- after a registration (developer). A change of the limits can free slots, so it does the
        -- same (RFC 0069). The projections only change the pace or the limits, so a replay assigns
        -- nothing (ADR B02).
        IF aggregate = 'system consumer coordination' AND event IN ('consumer group unpaced', 'consumer group limited', 'consumer group unlimited') THEN
          PERFORM
            consumer_queues_assign_waiting (ARRAY[normalize_lowercased_text (event_body ->> 'consumer_group_name')]);
        END IF;
      END;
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
