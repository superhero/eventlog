-- event: function created
-- name: consumer_queues_step_groups
-- The groups that the pacer steps at the clock, in name order (RFC 0035): paced groups with
-- waiting work and room in the window, and groups with due work or a deadline that has passed.
-- It reads without the group lock, so it only selects: the step decides again under the lock.
-- The due and deadline indexes lead with the group, so each group is one probe, and a quiet
-- system reads almost nothing. A group without a subscription is found too, because the queue
-- keeps its work.
-- The settings and the order of each read keep the plans on the right index, also when they were made
-- on an empty queue: a run of the pacer has no end, so it can keep its plans for long (RFC 0073).
CREATE FUNCTION consumer_queues_step_groups (clock TIMESTAMPTZ)
  RETURNS TEXT[]
  LANGUAGE plpgsql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
DECLARE
  listed TEXT[];
  visited TEXT;
  next_group TEXT;
  next_time TIMESTAMPTZ;
BEGIN
  SELECT
    COALESCE(pg_catalog.array_agg(paced.consumer_group_name), '{}') INTO listed
  FROM
    consumer_group_paces AS paced
  WHERE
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
  AND paced.pace_events >
  (
    SELECT
      COUNT(*)
    FROM
      pg_catalog.unnest(paced.pace_assigned) AS stored (assigned_at)
    WHERE
      stored.assigned_at > clock - pg_catalog.make_interval(secs => paced.pace_seconds)
  );
  -- The oldest due time of each group with unassigned due work.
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
    IF next_time <= clock THEN
      listed := listed || next_group;
    END IF;
    visited := next_group;
  END LOOP;
  -- The oldest deadline of each group with unassigned work that has one.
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
    IF next_time <= clock THEN
      listed := listed || next_group;
    END IF;
    visited := next_group;
  END LOOP;
  SELECT
    COALESCE(pg_catalog.array_agg(DISTINCT stepped.consumer_group_name ORDER BY stepped.consumer_group_name), '{}') INTO listed
  FROM
    pg_catalog.unnest(listed) AS stepped (consumer_group_name);
  RETURN listed;
END;
$$;
