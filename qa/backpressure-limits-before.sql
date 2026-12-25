-- The routines that RFC 0069 changed, as they were at commit cb4c325, before the limits:
-- lineage/0057, lineage/0060 and lineage/0008. `make bench-micro STEP=backpressure-limits` installs the
-- first two as the designs `before` and `control`. The third has a name of its own, because only
-- the finalization of these designs calls it. Do not change them.
CREATE OR REPLACE FUNCTION consumer_queues_assign_waiting (group_names TEXT[], published_event_id NUMERIC DEFAULT NULL, clock TIMESTAMPTZ DEFAULT NULL)
  RETURNS JSONB
  LANGUAGE plpgsql
  AS $$
DECLARE
  waiting_at TIMESTAMPTZ;
  waiting_at_of NUMERIC;
  group_name TEXT;
  worklist TEXT[] := group_names;
  position INTEGER := 0;
  added BOOLEAN;
  other TEXT;
  waiting NUMERIC;
  -- The step's due work whose time has passed, in the order of the due times, from a batch
  -- of the oldest, read once for each visit of a group.
  due NUMERIC;
  due_at TIMESTAMPTZ;
  due_batch NUMERIC[];
  due_batch_at TIMESTAMPTZ[];
  due_batch_size CONSTANT INTEGER := 100;
  due_position INTEGER;
  -- The due time and the event ID of the last row of the previous batch: the next batch
  -- starts after them.
  due_after_at TIMESTAMPTZ;
  due_after NUMERIC;
  selected NUMERIC;
  appended NUMERIC;
  consumer_first BOOLEAN;
  chosen_events NUMERIC[];
  chosen_consumers NUMERIC[];
  -- For each event, the consumer of each group: {event_id: {group: consumer_id}}.
  assigned JSONB := '{}'::JSONB;
  listed RECORD;
  published log;
  body JSONB;
  published_consumers JSONB := '{}'::JSONB;
  attempts JSONB;
  -- The assignments that the group's pace still allows, or null when it is not paced.
  allowance BIGINT;
BEGIN
  FOR group_name IN
    SELECT DISTINCT
      locked.value
    FROM
      pg_catalog.unnest(group_names) AS locked (value)
    ORDER BY
      1
  LOOP
    CALL consumer_group_lock (group_name);
  END LOOP;
  WHILE position < pg_catalog.cardinality(worklist) LOOP
    position := position + 1;
    group_name := worklist[position];
    added := position > pg_catalog.cardinality(group_names);
    consumer_first := published_event_id IS NOT NULL AND NOT added;
    chosen_events := '{}';
    due := NULL;
    due_at := NULL;
    due_batch := NULL;
    due_batch_at := NULL;
    due_position := 1;
    due_after_at := '-infinity';
    due_after := 0;
    -- Consumers whose connection closed get no work (RFC 0026).
    chosen_consumers := consumer_queues_release_closed (group_name);
    FOR other IN
      SELECT DISTINCT
        registered.consumer_group_name
      FROM
        consumers AS registered
        JOIN connections_closed AS closed ON closed.connection_id = registered.consumer_id
      WHERE
        registered.consumer_id = ANY (chosen_consumers)
        AND registered.consumer_group_name <> ALL (worklist)
        AND EXISTS
        (
          SELECT
          FROM
            consumer_queues_unfinished (registered.consumer_group_name, ARRAY[registered.consumer_id])
        )
      ORDER BY
        registered.consumer_group_name
    LOOP
      IF consumer_group_try_lock (other) THEN
        worklist := worklist || other;
      END IF;
    END LOOP;
    -- The pace row is updated before it is read, so under REPEATABLE READ an old snapshot
    -- fails with 40001 and never counts old times (ADR C02). The group lock is held, so the
    -- times are the latest. They are the times of the events, so they are compared with the
    -- clock, not the transaction start. A group without a row is not paced, and the update
    -- changes nothing.
    allowance := NULL;
    UPDATE
      consumer_group_paces AS paced
    SET
      pace_assigned = paced.pace_assigned
    WHERE
      paced.consumer_group_name = group_name
    RETURNING
      paced.pace_events -
      (
        SELECT
          COUNT(*)
        FROM
          pg_catalog.unnest(paced.pace_assigned) AS stored (assigned_at)
        WHERE
          stored.assigned_at > COALESCE(clock, pg_catalog.clock_timestamp()) - pg_catalog.make_interval(secs => paced.pace_seconds)
      ) INTO allowance;
    LOOP
      -- The choices of this call count too, the published event's as well.
      EXIT WHEN allowance <= 0;
      IF consumer_first THEN
        selected := consumer_queues_select_consumer (group_name, chosen_consumers);
        EXIT WHEN selected IS NULL;
      END IF;
      waiting := NULL;
      IF clock IS NULL THEN
        -- Work with a due time waits for the step, even after its time, so the live path
        -- reads one partial index (RFC 0035). A deadline is the latest time work may be
        -- assigned, so work past it waits for the step to expire it. The choice is stored as
        -- an event, so the clock is read only here, never in a replay (ADR B02).
        -- The published event comes after the older waiting work, so the read stops at it.
        -- An added group does not hold the published event.
        waiting := consumer_queues_next_waiting (group_name, chosen_events, CASE WHEN added THEN
          'Infinity'::NUMERIC
        ELSE
          COALESCE(published_event_id, 'Infinity'::NUMERIC)
        END, pg_catalog.clock_timestamp());
      ELSE
        -- The step takes the work that became assignable first: work without a due time at
        -- the time of its event, and due work whose time has passed at its due time. Each
        -- part reads its own partial index. Work past its deadline is not assigned: the step
        -- expires it, also work released since. The first part reads the waiting index as the
        -- live path does.
        waiting := consumer_queues_next_waiting (group_name, chosen_events, 'Infinity'::NUMERIC, clock);
        -- The due index is in the order of the due times, and the step assigns due work in
        -- that order (RFC 0062). So the read takes the first 100 rows of the index and stops:
        -- it does not grow with the due work, and it reads no work that is not due yet. It is
        -- read again only when a full batch is used up, after the last row of the batch.
        IF due_batch IS NULL OR (due_position > pg_catalog.cardinality(due_batch) AND pg_catalog.cardinality(due_batch) = due_batch_size) THEN
          SELECT
            COALESCE(pg_catalog.array_agg(batch.due_event_id ORDER BY batch.due_at, batch.due_event_id), '{}'::NUMERIC[]),
            COALESCE(pg_catalog.array_agg(batch.due_at ORDER BY batch.due_at, batch.due_event_id), '{}'::TIMESTAMPTZ[]) INTO due_batch,
            due_batch_at
          FROM
            consumer_queues_next_due (group_name, clock, due_after_at, due_after, due_batch_size) AS batch;
          due_position := 1;
          IF pg_catalog.cardinality(due_batch) > 0 THEN
            due_after_at := due_batch_at[pg_catalog.cardinality(due_batch)];
            due_after := due_batch[pg_catalog.cardinality(due_batch)];
          END IF;
        END IF;
        due := due_batch[due_position];
        due_at := due_batch_at[due_position];
        -- The work that became assignable first goes first: due work at its due time, and
        -- work without a due time at the time of its event. On the same time, the lower
        -- event ID goes first.
        -- The time of the work that waits is read once for each work, from its log row.
        IF due IS NOT NULL AND waiting IS NOT NULL AND waiting IS DISTINCT FROM waiting_at_of THEN
          SELECT
            l.recorded_at INTO waiting_at
          FROM
            log AS l
          WHERE
            l.event_id = waiting;
          waiting_at_of := waiting;
        END IF;
        IF due IS NOT NULL AND (waiting IS NULL OR due_at < waiting_at OR (due_at = waiting_at AND due < waiting)) THEN
          waiting := due;
        END IF;
      END IF;
      IF NOT added THEN
        waiting := COALESCE(waiting, published_event_id);
      END IF;
      EXIT WHEN waiting IS NULL;
      IF NOT consumer_first THEN
        selected := consumer_queues_select_consumer (group_name, chosen_consumers);
        EXIT WHEN selected IS NULL;
      END IF;
      allowance := allowance - 1;
      IF waiting = published_event_id THEN
        published_consumers := published_consumers || pg_catalog.jsonb_build_object(group_name, event_id_text (selected));
        EXIT;
      END IF;
      -- The choice may have taken the last waiting row.
      consumer_first := FALSE;
      chosen_events := chosen_events || waiting;
      -- The waiting part and the due part hold different rows, so only a due choice moves on.
      IF waiting = due THEN
        due_position := due_position + 1;
      END IF;
      chosen_consumers := chosen_consumers || selected;
      assigned := pg_catalog.jsonb_set(assigned, ARRAY[waiting::TEXT], COALESCE(assigned -> waiting::TEXT, '{}'::JSONB) || pg_catalog.jsonb_build_object(group_name, event_id_text (selected)));
    END LOOP;
  END LOOP;
  FOR listed IN
    SELECT
      events.key,
      events.value
    FROM
      pg_catalog.jsonb_each(assigned) AS events
    ORDER BY
      events.key::NUMERIC
  LOOP
    SELECT
      pg_catalog.jsonb_build_object('event_id', listed.key, 'consumer_group_names', pg_catalog.jsonb_agg(choices.key ORDER BY choices.key), 'consumer_ids', pg_catalog.jsonb_agg(choices.value ORDER BY choices.key)) INTO body
    FROM
      pg_catalog.jsonb_each_text(listed.value) AS choices;
    appended := NULL;
    CALL log_insert ('system consumer coordination', listed.key, 'event assigned', '1.0', body, appended);
    SELECT
      * INTO published
    FROM
      log AS e
    WHERE
      e.event_id = listed.key::NUMERIC;
    -- Waiting work can be recovered work, so the notification gives its attempt number: one
    -- lookup of the key for each group (RFC 0057). A publication has no such lookup.
    attempts := consumer_queues_attempts
    (
      ARRAY
      (
        SELECT
          pg_catalog.jsonb_object_keys(listed.value)
      ), listed.key::NUMERIC
    );
    CALL consumer_queues_notify (published.event_id, published.aggregate, published.root, published.event, published.version, published.event_body, listed.value, attempts);
  END LOOP;
  RETURN published_consumers;
END;
$$;
CREATE OR REPLACE PROCEDURE consumers_confirm (consumer_group_name TEXT, consumer_id NUMERIC, confirmed_event_id NUMERIC, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  CALL log_insert ('system consumer coordination', normalize_lowercased_text (consumer_group_name), 'event confirmed', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (confirmed_event_id), 'consumer_group_name', consumer_group_name, 'consumer_id', event_id_text (consumers_confirm.consumer_id)), event_id, consumers_confirm.consumer_id);
  PERFORM
    consumer_queues_assign_waiting (ARRAY[normalize_lowercased_text (consumer_group_name)]);
END;
$$;
CREATE OR REPLACE PROCEDURE qa_log_insert_with_retry_before (aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, OUT event_id NUMERIC)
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
        IF aggregate = 'system consumer coordination' AND event IN ('consumer registered', 'event confirmed') THEN
          RAISE EXCEPTION 'only the % entry point can append %', CASE WHEN event = 'consumer registered' THEN
              'register'
            ELSE
              'confirm'
            END, event
            USING ERRCODE = 'insufficient_privilege', HINT = 'Use consumers_register_with_retry or consumers_confirm_with_retry, which also assign waiting work.';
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
          -- needs no subscription for it, so the name is refused for everyone.
          IF event = 'consumer group subscription registered' AND expected_root = 'index builder' THEN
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
        -- after a registration (developer). The projection only removes the pace, so a replay
        -- assigns nothing (ADR B02).
        IF aggregate = 'system consumer coordination' AND event = 'consumer group unpaced' THEN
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
