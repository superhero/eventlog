-- event: function created
-- name: statistics_read_paces
-- granted_to: reader_statistics
-- The use of each pace in the last days, for the overview of an administrator (RFC 0051).
-- The peak is the most assignments of the group in any window [t, t + the pace seconds), as the
-- pace counts them (RFC 0035). The days are in UTC, and the last day is today.
-- The assignments come from the log, not from the queue: the queue row keeps only its last
-- assignment (RFC 0069). An assignment is an "event queued" that names a consumer for the group,
-- or an "event assigned". The event ID range limits the scan to the days, and one scan serves all
-- groups.
-- Each assignment is a step of +1 at its time, and of -1 when its window ends. The -1 comes first
-- at the same time, because a window does not include its end. The largest sum is the peak.
-- The sort has a number for each group as its key, because a text key costs more (RFC 0069).
-- Nested loops are off, because the planner cannot estimate the assignments: it would compare
-- each of them with each paced group.
CREATE FUNCTION statistics_read_paces (days INTEGER DEFAULT 7)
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
  SET enable_nestloop = OFF
  AS $$
DECLARE
  first_day TIMESTAMPTZ;
  bound NUMERIC;
BEGIN
  IF days IS NULL OR days < 1 OR days > 90 THEN
    RAISE EXCEPTION 'days % is not between 1 and 90', days
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Without a paced group, the read does not scan the log.
  IF NOT EXISTS
  (
    SELECT
    FROM
      consumer_group_paces
  ) THEN
    RETURN;
  END IF;
  first_day := (pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, 0, days - 1)) AT TIME ZONE 'UTC';
  -- The search runs one time, not for each row.
  bound := event_id_lower_bound (first_day);
  RETURN QUERY WITH paced AS MATERIALIZED
  (
    SELECT
      p.consumer_group_name AS paced_group,
      p.pace_events AS paced_events,
      p.pace_seconds AS paced_seconds,
      pg_catalog.row_number() OVER () AS group_number
    FROM
    consumer_group_paces AS p
  ),
  listed AS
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
  ),
  steps AS
  (
    SELECT
      p.group_number,
      s.step_at,
      s.step
    FROM
      listed AS a
      INNER JOIN paced AS p ON p.paced_group = a.group_name
      CROSS JOIN LATERAL
      (
        VALUES (a.assigned_at, 1),
          (a.assigned_at + pg_catalog.make_interval(secs => p.paced_seconds), -1)
      ) AS s (step_at, step)
      WHERE
        a.consumer_id IS NOT NULL
  ),
  windows AS
  (
    SELECT
      s.group_number,
      pg_catalog.sum(s.step) OVER (PARTITION BY s.group_number ORDER BY s.step_at,
        s.step ROWS UNBOUNDED PRECEDING) AS window_events
    FROM
      steps AS s
  ),
  peaks AS
  (
    SELECT
      w.group_number,
      pg_catalog.max(w.window_events) AS peak
    FROM
      windows AS w
    GROUP BY
      w.group_number
  )
  SELECT
    p.paced_group,
    p.paced_events,
    p.paced_seconds,
    COALESCE(k.peak, 0)
  FROM
    paced AS p
    LEFT JOIN peaks AS k ON k.group_number = p.group_number
  ORDER BY
    p.paced_group;
END;
$$;
