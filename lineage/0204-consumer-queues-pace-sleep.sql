-- event: function created
-- name: consumer_queues_pace_sleep
-- The seconds that the pacer sleeps after a round that appended nothing (RFC 0035, design T1). It
-- sleeps until the next time that can give it work: a run of a schedule, a due time, a deadline, or
-- the release of a slot of a full pace window. It sleeps at most pacer.sleep_max_ms, because an
-- event that is published meanwhile can be due earlier, and at least pacer.sleep_min_ms, so that many
-- near times do not keep one CPU busy (RFC 0058). since is the clock at the start of the round: a time that passed during the round
-- still counts, and work that already waited then does not. Each group is one index probe, and a
-- second one only when its oldest time has passed. With sorting off, the planner reads the index in its order, also
-- before the first analyze of the queue (RFC 0073). Private: only the pacer calls it.
CREATE FUNCTION consumer_queues_pace_sleep (since TIMESTAMPTZ, clock TIMESTAMPTZ)
  RETURNS DOUBLE PRECISION
  LANGUAGE plpgsql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
DECLARE
  latest CONSTANT TIMESTAMPTZ := clock + build_setting_seconds ('pacer.sleep_max_ms') * INTERVAL '1 second';
  earliest TIMESTAMPTZ;
  visited TEXT;
  next_group TEXT;
  next_time TIMESTAMPTZ;
BEGIN
  earliest := LEAST
  (
    latest,
    (
      SELECT
        s.schedule_next_due_at
      FROM schedules AS s
      WHERE
        s.schedule_next_due_at > since ORDER BY s.schedule_next_due_at LIMIT 1
    )
  );
  -- The oldest assignment in a full window leaves it first.
  SELECT
    LEAST (earliest, MIN(released.at)) INTO earliest
  FROM
    consumer_group_paces AS paced
    CROSS JOIN LATERAL
    (
      SELECT
        MIN(stored.assigned_at) + pg_catalog.make_interval(secs => paced.pace_seconds) AS at
      FROM
        pg_catalog.unnest(paced.pace_assigned) AS stored (assigned_at)
      WHERE
        stored.assigned_at > since - pg_catalog.make_interval(secs => paced.pace_seconds)
      HAVING
        COUNT(*) >= paced.pace_events
    ) AS released
  WHERE
    released.at < earliest
    AND
    (
      (
        SELECT
          q.event_id
        FROM
          consumer_queues AS q
        WHERE
          q.consumer_group_name >= paced.consumer_group_name
          AND q.consumer_group_name <= paced.consumer_group_name
          AND q.consumer_id IS NULL
          AND q.consumer_due_queued_event IS NULL
          AND q.consumer_expired_queued_event IS NULL
        ORDER BY
          q.consumer_group_name,
          q.event_id
        LIMIT 1
      ) IS NOT NULL
      OR
      (
        SELECT
          q.consumer_due_queued_event
        FROM
          consumer_queues AS q
        WHERE
          q.consumer_group_name >= paced.consumer_group_name
          AND q.consumer_group_name <= paced.consumer_group_name
          AND q.consumer_id IS NULL
          AND q.consumer_due_queued_event IS NOT NULL
          AND q.consumer_expired_queued_event IS NULL
        ORDER BY
          q.consumer_group_name,
          q.consumer_due_queued_event
        LIMIT 1
      ) <= clock
    );
  -- The first due time after since in each group with unassigned due work.
  visited := '';
  LOOP
    next_group := NULL;
    SELECT
      q.consumer_group_name,
      q.consumer_due_queued_event INTO next_group,
      next_time
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name > visited
      AND q.consumer_id IS NULL
      AND q.consumer_due_queued_event IS NOT NULL
      AND q.consumer_expired_queued_event IS NULL
    ORDER BY
      q.consumer_group_name,
      q.consumer_due_queued_event
    LIMIT 1;
    EXIT WHEN next_group IS NULL;
    IF next_time <= since THEN
      SELECT
        q.consumer_due_queued_event INTO next_time
      FROM
        consumer_queues AS q
      WHERE
        q.consumer_group_name = next_group
        AND q.consumer_id IS NULL
        AND q.consumer_due_queued_event IS NOT NULL
        AND q.consumer_due_queued_event > since
        AND q.consumer_due_queued_event < earliest
        AND q.consumer_expired_queued_event IS NULL
      ORDER BY
        q.consumer_due_queued_event
      LIMIT 1;
    END IF;
    earliest := LEAST (earliest, next_time);
    visited := next_group;
  END LOOP;
  -- The first deadline after since in each group with unassigned work that has a deadline.
  visited := '';
  LOOP
    next_group := NULL;
    SELECT
      q.consumer_group_name,
      q.consumer_deadline_queued_event INTO next_group,
      next_time
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name > visited
      AND q.consumer_id IS NULL
      AND q.consumer_deadline_queued_event IS NOT NULL
      AND q.consumer_expired_queued_event IS NULL
    ORDER BY
      q.consumer_group_name,
      q.consumer_deadline_queued_event
    LIMIT 1;
    EXIT WHEN next_group IS NULL;
    IF next_time <= since THEN
      SELECT
        q.consumer_deadline_queued_event INTO next_time
      FROM
        consumer_queues AS q
      WHERE
        q.consumer_group_name = next_group
        AND q.consumer_id IS NULL
        AND q.consumer_deadline_queued_event IS NOT NULL
        AND q.consumer_deadline_queued_event > since
        AND q.consumer_deadline_queued_event < earliest
        AND q.consumer_expired_queued_event IS NULL
      ORDER BY
        q.consumer_deadline_queued_event
      LIMIT 1;
    END IF;
    earliest := LEAST (earliest, next_time);
    visited := next_group;
  END LOOP;
  RETURN GREATEST (build_setting_seconds ('pacer.sleep_min_ms'), EXTRACT(EPOCH FROM earliest - clock));
END;
$$;
