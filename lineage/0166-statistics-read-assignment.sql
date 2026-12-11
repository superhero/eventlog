-- event: function created
-- name: statistics_read_assignment
-- granted_to: reader_statistics
-- The time to assignment of each domain aggregate, event and consumer group in the last
-- days, for the overview of an administrator (RFC 0051). The time runs from the event, or
-- from its due time when that is later, to the assignment. Each row has the 50th and the
-- 95th percentile in milliseconds, and the 95th percentile of each day, oldest first, null
-- on a day without assignments. The days are in UTC, and the last day is today. The
-- slowest rows come first. The read scans the queues, because no index leads with the
-- assignment time.
CREATE FUNCTION statistics_read_assignment (days INTEGER DEFAULT 7)
  RETURNS TABLE
  (
    aggregate TEXT,
    event TEXT,
    consumer_group_name TEXT,
    p50_ms DOUBLE PRECISION,
    p95_ms DOUBLE PRECISION,
    daily_p95_ms DOUBLE PRECISION[]
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  AS $$
DECLARE
  first_day TIMESTAMPTZ;
BEGIN
  IF days IS NULL OR days < 1 OR days > 90 THEN
    RAISE EXCEPTION 'days % is not between 1 and 90', days
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  first_day := (pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, 0, days - 1)) AT TIME ZONE 'UTC';
  RETURN QUERY WITH assigned AS
  (
    SELECT
      q.aggregate AS assigned_aggregate,
      l.event AS assigned_event,
      q.consumer_group_name AS assigned_group,
      (q.consumer_assigned_queued_event AT TIME ZONE 'UTC')::DATE AS assigned_day,
      pg_catalog.date_part('epoch', q.consumer_assigned_queued_event - GREATEST (pg_catalog.uuid_extract_timestamp (q.event_id), q.consumer_due_queued_event)) * 1000 AS waited_ms
    FROM
      consumer_queues AS q
      INNER JOIN log AS l ON l.event_id = q.event_id
    WHERE
      q.consumer_assigned_queued_event >= first_day
      AND NOT aggregate_is_system (q.aggregate)
  ),
  daily AS
  (
    SELECT
      a.assigned_aggregate,
      a.assigned_event,
      a.assigned_group,
      a.assigned_day,
      pg_catalog.percentile_cont(0.95) WITHIN GROUP (ORDER BY a.waited_ms) AS day_p95_ms
    FROM
      assigned AS a GROUP BY
        a.assigned_aggregate,
        a.assigned_event,
        a.assigned_group,
        a.assigned_day
  ),
  overall AS
  (
    SELECT
      a.assigned_aggregate,
      a.assigned_event,
      a.assigned_group,
      pg_catalog.percentile_cont(0.5) WITHIN GROUP (ORDER BY a.waited_ms) AS all_p50_ms,
      pg_catalog.percentile_cont(0.95) WITHIN GROUP (ORDER BY a.waited_ms) AS all_p95_ms
    FROM
      assigned AS a GROUP BY
        a.assigned_aggregate,
        a.assigned_event,
        a.assigned_group
  )
    SELECT
      o.assigned_aggregate,
      o.assigned_event,
      o.assigned_group,
      o.all_p50_ms,
      o.all_p95_ms,
      (
        SELECT
          pg_catalog.array_agg(d.day_p95_ms ORDER BY s.series_day)
        FROM
          pg_catalog.generate_series(0, days - 1) AS s (series_day)
          LEFT JOIN daily AS d ON d.assigned_aggregate = o.assigned_aggregate
            AND d.assigned_event = o.assigned_event
            AND d.assigned_group = o.assigned_group
            AND d.assigned_day = (first_day AT TIME ZONE 'UTC')::DATE + s.series_day
      )
      FROM
        overall AS o
      ORDER BY
        o.all_p95_ms DESC,
        o.assigned_aggregate,
        o.assigned_event,
        o.assigned_group;
END;
$$;
