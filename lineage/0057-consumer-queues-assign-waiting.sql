-- event: function created
-- name: consumer_queues_assign_waiting
-- Gives each group's waiting work to its free consumers, oldest publication first (RFC 0023).
-- It runs after each publication, registration, confirmation and unregister, so work waits
-- only while no consumer of the group is free.
-- A publication passes its event before `event queued` is appended, so the event has no
-- queue row yet. It comes after the older waiting work, and its choices are returned as
-- {group: consumer_id} for `event queued` (RFC 0019). Work probably waits then, so a free
-- consumer is read first. When the event has a consumer, the group is done: newer work
-- waits only while no consumer is free. After a registration, confirmation or unregister,
-- a consumer is probably free, so the waiting work is read first.
-- The other choices are recorded at the end, with one `event assigned` for each event that
-- lists its groups and consumers. Until then, the chosen rows and consumers are excluded. A
-- replay does not make the choices again (ADR B02).
-- A connection that the check records as closed can hold unconfirmed work, or confirmed work
-- that is not finished, in groups outside the list. Those groups are added, so the work is
-- not released or dead-lettered only at their next event (RFC 0027, RFC 0036 DL1). An added group is taken only when its lock is free, so the call never waits for
-- it, and it does not hold the published event, so only its waiting work is assigned. The
-- listed groups are locked first, in name order. Otherwise the call can hold an added group
-- while it waits for a listed one, and deadlock with a writer that locks both in name order
-- (RFC 0036, M2). No group is visited twice: the lock is re-entrant, and a second visit would
-- not see the choices that are not recorded yet.
-- Recovered work keeps its place in the event order, so it is waiting work like any other.
-- Its notification gives the attempt number (RFC 0057).
-- A paced group gets at most its pace of assignments in any window (RFC 0035). The clock is
-- clock_timestamp(), or the step's clock, which a test sets. Only the step passes a clock, and
-- only the step assigns due work.
CREATE FUNCTION consumer_queues_assign_waiting (group_names TEXT[], published_event_id UUID DEFAULT NULL, clock TIMESTAMPTZ DEFAULT NULL)
  RETURNS JSONB
  LANGUAGE plpgsql
  AS $$
DECLARE
  waiting_at TIMESTAMPTZ;
  waiting_at_of UUID;
  group_name TEXT;
  worklist TEXT[] := group_names;
  position INTEGER := 0;
  added BOOLEAN;
  other TEXT;
  waiting UUID;
  -- The step's due work whose time has passed, in the order of the due times, from a batch
  -- of the oldest, read once for each visit of a group.
  due UUID;
  due_at TIMESTAMPTZ;
  due_batch UUID[];
  due_batch_at TIMESTAMPTZ[];
  due_batch_size CONSTANT INTEGER := 100;
  due_position INTEGER;
  -- The due time and the event ID of the last row of the previous batch: the next batch
  -- starts after them.
  due_after_at TIMESTAMPTZ;
  due_after UUID;
  selected UUID;
  appended UUID;
  consumer_first BOOLEAN;
  chosen_events UUID[];
  chosen_consumers UUID[];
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
    due_after := '00000000-0000-0000-0000-000000000000';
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
            consumer_queues AS held
          WHERE
            held.consumer_group_name = registered.consumer_group_name
            AND held.consumer_id = registered.consumer_id
            AND held.consumer_finalized_queued_event IS NULL
            AND held.consumer_dead_lettered_queued_event IS NULL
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
          'ffffffff-ffff-ffff-ffff-ffffffffffff'
        ELSE
          COALESCE(published_event_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff')
        END, pg_catalog.clock_timestamp());
      ELSE
        -- The step takes the work that became assignable first: work without a due time at
        -- the time of its event, and due work whose time has passed at its due time. Each
        -- part reads its own partial index. Work past its deadline is not assigned: the step
        -- expires it, also work released since. The first part reads the waiting index as the
        -- live path does.
        waiting := consumer_queues_next_waiting (group_name, chosen_events, 'ffffffff-ffff-ffff-ffff-ffffffffffff', clock);
        -- The due index is in the order of the due times, and the step assigns due work in
        -- that order (RFC 0062). So the read takes the first 100 rows of the index and stops:
        -- it does not grow with the due work, and it reads no work that is not due yet. It is
        -- read again only when a full batch is used up, after the last row of the batch.
        IF due_batch IS NULL OR (due_position > pg_catalog.cardinality(due_batch) AND pg_catalog.cardinality(due_batch) = due_batch_size) THEN
          SELECT
            COALESCE(pg_catalog.array_agg(batch.due_event_id ORDER BY batch.due_at, batch.due_event_id), '{}'::UUID[]),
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
        published_consumers := published_consumers || pg_catalog.jsonb_build_object(group_name, selected);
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
      assigned := pg_catalog.jsonb_set(assigned, ARRAY[waiting::TEXT], COALESCE(assigned -> waiting::TEXT, '{}'::JSONB) || pg_catalog.jsonb_build_object(group_name, selected));
    END LOOP;
  END LOOP;
  FOR listed IN
    SELECT
      events.key,
      events.value
    FROM
      pg_catalog.jsonb_each(assigned) AS events
    ORDER BY
      events.key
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
      e.event_id = listed.key::UUID;
    -- Waiting work can be recovered work, so the notification gives its attempt number: one
    -- lookup of the key for each group (RFC 0057). A publication has no such lookup.
    SELECT
      pg_catalog.jsonb_object_agg(q.consumer_group_name, q.consumer_recoveries + 1) INTO attempts
    FROM
      pg_catalog.jsonb_object_keys(listed.value) AS chosen (consumer_group_name)
      JOIN consumer_queues AS q ON q.consumer_group_name = chosen.consumer_group_name
        AND q.event_id = listed.key::UUID
    WHERE
      q.consumer_recoveries > 0;
    CALL consumer_queues_notify (published.event_id, published.aggregate, published.root, published.event, published.version, published.event_body, listed.value, attempts);
  END LOOP;
  RETURN published_consumers;
END;
$$;
