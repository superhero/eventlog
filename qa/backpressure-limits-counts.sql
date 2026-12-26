-- The routines of the backpressure limits as RFC 0069 first built them, at commit b6a26f8:
-- lineage/0198, lineage/0057, lineage/0060 and lineage/0200. `make bench-micro STEP=backpressure-cost`
-- installs them as the design `counts`, and makes its other designs from them. The first has a name of
-- its own, because the lineage has another form of it. Do not change them.
CREATE OR REPLACE FUNCTION qa_consumer_queues_held (group_name TEXT, confirmed BOOLEAN, at_most INTEGER)
  RETURNS BIGINT
  LANGUAGE sql
  STABLE STRICT
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    COUNT(*)
  FROM
  (
    (
      SELECT
        q.event_id
      FROM
        consumer_queues AS q
      WHERE
        confirmed
        AND q.consumer_group_name >= group_name
        AND q.consumer_group_name <= group_name
        AND q.consumer_confirmed_queued_event IS NOT NULL
        AND q.consumer_finalized_queued_event IS NULL
        AND q.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
        q.consumer_group_name,
        q.consumer_assigned_queued_event,
        q.event_id
      LIMIT at_most
    )
    UNION ALL
    (
      SELECT
      q.event_id
      FROM
      consumer_queues AS q
      WHERE
      NOT confirmed
      AND q.consumer_group_name >= group_name
      AND q.consumer_group_name <= group_name
      AND q.consumer_id IS NOT NULL
      AND q.consumer_confirmed_queued_event IS NULL
      AND q.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
      q.consumer_group_name,
      q.consumer_assigned_queued_event,
      q.event_id
      LIMIT at_most
    )
  ) AS held
$$;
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
      -- The counts are not necessary when no work waits, as after most finalizations. LEAST
      -- leaves out a null, so a limit that is not set changes nothing.
      IF consumer_first OR clock IS NOT NULL OR consumer_queues_next_waiting (group_name, chosen_events, 'Infinity'::NUMERIC, pg_catalog.clock_timestamp()) IS NOT NULL THEN
        IF limits.limit_group_unconfirmed IS NOT NULL THEN
          allowance := LEAST (allowance, limits.limit_group_unconfirmed - qa_consumer_queues_held (group_name, FALSE, limits.limit_group_unconfirmed));
        END IF;
        IF limits.limit_group_unfinished IS NOT NULL THEN
          allowance := LEAST (allowance, limits.limit_group_unfinished - qa_consumer_queues_held (group_name, FALSE, limits.limit_group_unfinished) - qa_consumer_queues_held (group_name, TRUE, limits.limit_group_unfinished));
        END IF;
      END IF;
    END IF;
    LOOP
      -- The choices of this call count too, the published event's as well.
      EXIT WHEN allowance <= 0;
      IF consumer_first THEN
        selected := CASE WHEN limits.limit_consumer_unconfirmed IS NULL THEN
          consumer_queues_select_consumer (group_name, chosen_consumers)
        ELSE
          consumer_queues_select_limited (group_name, closed_consumers, chosen_consumers, limits.limit_consumer_unconfirmed, limits.limit_consumer_unfinished)
        END;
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
        selected := CASE WHEN limits.limit_consumer_unconfirmed IS NULL THEN
          consumer_queues_select_consumer (group_name, chosen_consumers)
        ELSE
          consumer_queues_select_limited (group_name, closed_consumers, chosen_consumers, limits.limit_consumer_unconfirmed, limits.limit_consumer_unfinished)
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
CREATE OR REPLACE PROCEDURE consumers_confirm (consumer_group_name TEXT, consumer_id NUMERIC, confirmed_event_id NUMERIC, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  group_name TEXT := normalize_lowercased_text (consumer_group_name);
  limits RECORD;
BEGIN
  CALL consumer_group_lock (group_name);
  SELECT
    limited.limit_consumer_ongoing,
    limited.limit_group_ongoing INTO limits
  FROM
    consumer_group_limits AS limited
  WHERE
    limited.consumer_group_name = group_name;
  IF COALESCE(limits.limit_consumer_ongoing, limits.limit_group_ongoing) IS NOT NULL THEN
    UPDATE
      consumer_group_limits AS limited
    SET
      limit_consumer_unconfirmed = limited.limit_consumer_unconfirmed
    WHERE
      limited.consumer_group_name = group_name;
    IF limits.limit_consumer_ongoing <=
    (
      SELECT
        COUNT(*)
      FROM
        consumer_queues_unfinished (group_name, ARRAY[consumers_confirm.consumer_id], TRUE)
    ) OR limits.limit_group_ongoing <= qa_consumer_queues_held (group_name, TRUE, limits.limit_group_ongoing) THEN
      IF EXISTS
      (
        SELECT
        FROM
          consumer_queues_unfinished (group_name, ARRAY[consumers_confirm.consumer_id], FALSE) AS held
        WHERE
          held.event_id = confirmed_event_id
      ) THEN
        RAISE EXCEPTION 'the ongoing work in group % is at its limit, so event % cannot be confirmed now', group_name, confirmed_event_id
          USING ERRCODE = 'configuration_limit_exceeded', HINT = 'Finalize ongoing work, or wait until another consumer does. Then confirm the event again.';
      END IF;
    END IF;
  END IF;
  CALL log_insert ('system consumer coordination', group_name, 'event confirmed', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (confirmed_event_id), 'consumer_group_name', consumer_group_name, 'consumer_id', event_id_text (consumers_confirm.consumer_id)), event_id, consumers_confirm.consumer_id);
  PERFORM
    consumer_queues_assign_waiting (ARRAY[group_name]);
END;
$$;
CREATE OR REPLACE PROCEDURE consumers_finalize (consumer_group_name TEXT, consumer_id NUMERIC, finalized_event_id NUMERIC, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  group_name TEXT := normalize_lowercased_text (consumer_group_name);
BEGIN
  CALL log_insert ('system consumer coordination', group_name, 'event finalized', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (finalized_event_id), 'consumer_group_name', consumer_group_name, 'consumer_id', event_id_text (consumers_finalize.consumer_id)), event_id, consumers_finalize.consumer_id);
  IF EXISTS
  (
    SELECT
    FROM
      consumer_group_limits AS limited
    WHERE
      limited.consumer_group_name = group_name
  ) THEN
    PERFORM
      consumer_queues_assign_waiting (ARRAY[group_name]);
  END IF;
END;
$$;
