-- The designs of the step pace-read (RFC 0069, "Admin read of the paces"). Each function has the
-- columns of statistics_read_paces, and differs only in the source of the assignments.
-- `fixed` is the read before the change: the queue rows in fixed windows.
CREATE FUNCTION qa_pace_read_fixed (days INTEGER)
  RETURNS TABLE
  (
    consumer_group_name TEXT,
    pace_events INTEGER,
    pace_seconds INTEGER,
    peak_events BIGINT
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  SET jit = OFF
  AS $$
DECLARE
  first_day TIMESTAMPTZ := (pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, 0, days - 1)) AT TIME ZONE 'UTC';
BEGIN
  RETURN QUERY
  SELECT
    p.consumer_group_name,
    p.pace_events,
    p.pace_seconds,
    COALESCE
    (
      (
        SELECT
          pg_catalog.max(w.window_events)
        FROM
        (
          SELECT
            pg_catalog.count(*) AS window_events
          FROM
            consumer_queues AS q
          WHERE
            q.consumer_group_name = p.consumer_group_name
            AND q.consumer_assigned_queued_event >= first_day
          GROUP BY
            pg_catalog.floor(pg_catalog.date_part('epoch', q.consumer_assigned_queued_event) / p.pace_seconds)
        ) AS w
      ), 0
    )
  FROM
    consumer_group_paces AS p
  ORDER BY
    p.consumer_group_name;
END;
$$;
-- `log` reads the range of the log from the first day on, one time for all groups.
CREATE FUNCTION qa_pace_read_log (days INTEGER)
  RETURNS TABLE
  (
    consumer_group_name TEXT,
    pace_events INTEGER,
    pace_seconds INTEGER,
    peak_events BIGINT
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  SET jit = OFF
  AS $$
DECLARE
  first_day TIMESTAMPTZ := (pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, 0, days - 1)) AT TIME ZONE 'UTC';
  bound NUMERIC := event_id_lower_bound (first_day);
  paced TEXT[] := ARRAY
  (
    SELECT
      p.consumer_group_name
    FROM
      consumer_group_paces AS p
  );
BEGIN
  RETURN QUERY WITH listed AS
  (
    SELECT
      l.recorded_at AS assigned_at,
      pg_catalog.jsonb_array_elements_text(l.event_body -> 'consumer_group_names') AS group_name,
      pg_catalog.jsonb_array_elements_text(l.event_body -> 'consumer_ids') AS consumer_id
    FROM
      log AS l
    WHERE
      l.event_id >= bound
      AND l.recorded_at >= first_day
      AND l.aggregate = 'system consumer coordination'
      AND l.event IN ('event queued', 'event assigned')
      AND l.event_body ? 'consumer_ids'
      AND l.event_body -> 'consumer_group_names' ?| paced
  ),
  steps AS
  (
    SELECT
      p.consumer_group_name AS paced_group,
      s.step_at,
      s.step
    FROM
      listed AS a
      INNER JOIN consumer_group_paces AS p ON p.consumer_group_name = a.group_name
      CROSS JOIN LATERAL
      (
        VALUES (a.assigned_at, 1),
          (a.assigned_at + pg_catalog.make_interval(secs => p.pace_seconds), -1)
      ) AS s (step_at, step)
    WHERE
      a.consumer_id IS NOT NULL
  ),
  windows AS
  (
    SELECT
      s.paced_group,
      pg_catalog.sum(s.step) OVER (PARTITION BY s.paced_group ORDER BY s.step_at, s.step ROWS UNBOUNDED PRECEDING) AS window_events
    FROM
      steps AS s
  ),
  peaks AS
  (
    SELECT
      w.paced_group,
      pg_catalog.max(w.window_events) AS peak
    FROM
      windows AS w
    GROUP BY
      w.paced_group
  )
  SELECT
    p.consumer_group_name,
    p.pace_events,
    p.pace_seconds,
    COALESCE(k.peak, 0)
  FROM
    consumer_group_paces AS p
    LEFT JOIN peaks AS k ON k.paced_group = p.consumer_group_name
  ORDER BY
    p.consumer_group_name;
END;
$$;
-- `queue` finds the events of each paced group in its queue rows, then the coordination events of
-- each of them by their root in the projection aggregates, and reads only those from the log. A
-- row with no assignment time can be released work, so it counts as a candidate too.
CREATE FUNCTION qa_pace_read_queue (days INTEGER)
  RETURNS TABLE
  (
    consumer_group_name TEXT,
    pace_events INTEGER,
    pace_seconds INTEGER,
    peak_events BIGINT
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  SET jit = OFF
  AS $$
DECLARE
  first_day TIMESTAMPTZ := (pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, 0, days - 1)) AT TIME ZONE 'UTC';
  bound NUMERIC := event_id_lower_bound (first_day);
BEGIN
  RETURN QUERY WITH listed AS
  (
    SELECT
      p.consumer_group_name AS paced_group,
      p.pace_seconds AS paced_seconds,
      l.recorded_at AS assigned_at,
      pg_catalog.jsonb_array_elements_text(l.event_body -> 'consumer_group_names') AS group_name,
      pg_catalog.jsonb_array_elements_text(l.event_body -> 'consumer_ids') AS consumer_id
    FROM
      consumer_group_paces AS p
      INNER JOIN consumer_queues AS q ON q.consumer_group_name = p.consumer_group_name
      INNER JOIN aggregates AS r ON r.aggregate = 'system consumer coordination'
        AND r.root = q.event_id::TEXT
      INNER JOIN log AS l ON l.event_id = r.event_id
    WHERE
      (q.consumer_assigned_queued_event >= first_day
        OR q.consumer_assigned_queued_event IS NULL)
      AND r.event_id >= bound
      AND l.recorded_at >= first_day
      AND l.event IN ('event queued', 'event assigned')
      AND l.event_body ? 'consumer_ids'
  ),
  steps AS
  (
    SELECT
      a.paced_group,
      s.step_at,
      s.step
    FROM
      listed AS a
      CROSS JOIN LATERAL
      (
        VALUES (a.assigned_at, 1),
          (a.assigned_at + pg_catalog.make_interval(secs => a.paced_seconds), -1)
      ) AS s (step_at, step)
    WHERE
      a.group_name = a.paced_group
      AND a.consumer_id IS NOT NULL
  ),
  windows AS
  (
    SELECT
      s.paced_group,
      pg_catalog.sum(s.step) OVER (PARTITION BY s.paced_group ORDER BY s.step_at, s.step ROWS UNBOUNDED PRECEDING) AS window_events
    FROM
      steps AS s
  ),
  peaks AS
  (
    SELECT
      w.paced_group,
      pg_catalog.max(w.window_events) AS peak
    FROM
      windows AS w
    GROUP BY
      w.paced_group
  )
  SELECT
    p.consumer_group_name,
    p.pace_events,
    p.pace_seconds,
    COALESCE(k.peak, 0)
  FROM
    consumer_group_paces AS p
    LEFT JOIN peaks AS k ON k.paced_group = p.consumer_group_name
  ORDER BY
    p.consumer_group_name;
END;
$$;
