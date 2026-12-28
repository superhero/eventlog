-- event: function created
-- name: consumer_queues_assign_waiting
-- Gives each group's waiting work to its free consumers, oldest publication first (RFC 0023).
-- It runs after each publication, registration, confirmation and unregister, so work waits
-- only while no consumer of the group is free. In a group with limits it also runs after each
-- finalization and each change of the limits, because these free slots too (RFC 0069).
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
-- clock_timestamp(), or the step's clock, which a test sets. The step assigns due work, and so
-- does a transition that frees capacity. A publication does not, in the groups that it publishes to.
-- The limits of a group are read after the closure, which frees slots, and under the group
-- lock, so concurrent calls cannot give the same slot two times (RFC 0069). The limits of the
-- whole group reduce the allowance, together with the pace. The limits of each consumer decide which
-- consumers are eligible (consumer_queues_select_limited). A consumer can then get more than
-- one event in one call, so the closed consumers are kept apart from the chosen ones.
-- With one unconfirmed event for each consumer, a consumer gets at most one event in one call. A
-- consumer never holds more than its group. So when the group also holds less unfinished work than
-- the limit of one consumer, no consumer can pass that limit. The choice is then the choice of a
-- group with no limits, which does not count the work of each consumer again.
CREATE FUNCTION consumer_queues_assign_waiting (group_names TEXT[], published_event_id NUMERIC DEFAULT NULL, clock TIMESTAMPTZ DEFAULT NULL)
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
  -- The step fills all free consumers, so it reads a batch. A transition usually frees one
  -- consumer, so it reads one row at a time.
  due_read_size CONSTANT INTEGER := CASE WHEN clock IS NULL THEN
    1
  ELSE
    due_batch_size
  END;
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
  closed_consumers NUMERIC[];
  -- For each event, the consumer of each group: {event_id: {group: consumer_id}}.
  assigned JSONB := '{}'::JSONB;
  listed RECORD;
  published log;
  body JSONB;
  published_consumers JSONB := '{}'::JSONB;
  attempts JSONB;
  -- The assignments that the group's pace and its limits still allow, or null when it has none.
  allowance BIGINT;
  -- The limits of the group. Each value is null when the group has no limits.
  limits RECORD;
  -- The unfinished work of the group before the choices of this call, at least up to its limit.
  -- Null when group_unfinished is not set, or when no work waits.
  held BIGINT;
  -- The clock of this visit of the group: the clock of the step, or the time under the group
  -- lock when a transition frees capacity and due work waits. Else null.
  due_clock TIMESTAMPTZ;
  -- True when the limits of each consumer can decide the choice.
  limited_choice BOOLEAN;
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
    closed_consumers := consumer_queues_release_closed (group_name);
    chosen_consumers := closed_consumers;
    due_clock := clock;
    IF clock IS NULL AND NOT consumer_first THEN
      -- A transition that frees capacity also assigns the due work whose time has passed, so a
      -- free consumer does not wait for the next round of the pacer (RFC 0035, design C1). One
      -- probe of the due index finds that a group has no such work. It comes after the closure,
      -- which can release due work.
      IF consumer_queues_earliest_due (group_name) <= pg_catalog.clock_timestamp() THEN
        due_clock := pg_catalog.clock_timestamp();
      END IF;
    END IF;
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
    held := NULL;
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
          stored.assigned_at > COALESCE(due_clock, pg_catalog.clock_timestamp()) - pg_catalog.make_interval(secs => paced.pace_seconds)
      ) INTO allowance;
    -- A group without a row has no limits. A row is updated before the queue is counted, for the
    -- same reason as the pace: each call that can fill a slot updates the row, so an old snapshot
    -- fails with 40001 and never counts old work. The read comes first, because most groups have
    -- no row, and an update costs more than a read.
    SELECT
      limited.limit_consumer_unconfirmed,
      limited.limit_consumer_unfinished,
      limited.limit_group_unconfirmed,
      limited.limit_group_unfinished INTO limits
    FROM
      consumer_group_limits AS limited
    WHERE
      limited.consumer_group_name = group_name;
    IF FOUND THEN
      UPDATE
        consumer_group_limits AS limited
      SET
        limit_consumer_unconfirmed = limited.limit_consumer_unconfirmed
      WHERE
        limited.consumer_group_name = group_name;
      -- The counts are not necessary when no work waits, as after most confirmations. LEAST
      -- leaves out a null, so a limit that is not set changes nothing. The unconfirmed work is
      -- counted one time, up to the larger of its two limits.
      IF consumer_first OR due_clock IS NOT NULL OR consumer_queues_next_waiting (group_name, chosen_events, 'Infinity'::NUMERIC, pg_catalog.clock_timestamp()) IS NOT NULL THEN
        IF COALESCE(limits.limit_group_unconfirmed, limits.limit_group_unfinished) IS NOT NULL THEN
          SELECT
            LEAST (allowance, limits.limit_group_unconfirmed - counted.unconfirmed, limits.limit_group_unfinished - counted.unconfirmed - counted.ongoing),
            CASE WHEN limits.limit_group_unfinished IS NOT NULL THEN
              counted.unconfirmed + counted.ongoing
            END INTO allowance,
            held
          FROM
            consumer_queues_held (group_name, GREATEST (limits.limit_group_unconfirmed, limits.limit_group_unfinished), limits.limit_group_unfinished) AS counted;
        END IF;
      END IF;
    END IF;
    limited_choice := limits.limit_consumer_unconfirmed > 1 OR (limits.limit_consumer_unfinished IS NOT NULL AND COALESCE(held >= limits.limit_consumer_unfinished, TRUE));
    LOOP
      -- The choices of this call count too, the published event's as well.
      EXIT WHEN allowance <= 0;
      IF consumer_first THEN
        selected := CASE WHEN limited_choice THEN
          consumer_queues_select_limited (group_name, closed_consumers, chosen_consumers, limits.limit_consumer_unconfirmed, limits.limit_consumer_unfinished)
        ELSE
          consumer_queues_select_consumer (group_name, chosen_consumers)
        END;
        EXIT WHEN selected IS NULL;
      END IF;
      waiting := NULL;
      IF due_clock IS NULL THEN
        -- No due work whose time has passed waits, or this is a publication, so the live path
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
        waiting := consumer_queues_next_waiting (group_name, chosen_events, 'Infinity'::NUMERIC, due_clock);
        -- The due index is in the order of the due times, and the step assigns due work in
        -- that order (RFC 0062). So the read takes the first rows of the index and stops:
        -- it does not grow with the due work, and it reads no work that is not due yet. It is
        -- read again only when a full batch is used up, after the last row of the batch.
        IF due_batch IS NULL OR (due_position > pg_catalog.cardinality(due_batch) AND pg_catalog.cardinality(due_batch) = due_read_size) THEN
          SELECT
            COALESCE(pg_catalog.array_agg(batch.due_event_id ORDER BY batch.due_at, batch.due_event_id), '{}'::NUMERIC[]),
            COALESCE(pg_catalog.array_agg(batch.due_at ORDER BY batch.due_at, batch.due_event_id), '{}'::TIMESTAMPTZ[]) INTO due_batch,
            due_batch_at
          FROM
            consumer_queues_next_due (group_name, due_clock, due_after_at, due_after, due_read_size) AS batch;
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
        selected := CASE WHEN limited_choice THEN
          consumer_queues_select_limited (group_name, closed_consumers, chosen_consumers, limits.limit_consumer_unconfirmed, limits.limit_consumer_unfinished)
        ELSE
          consumer_queues_select_consumer (group_name, chosen_consumers)
        END;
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
