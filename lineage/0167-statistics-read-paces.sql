-- event: function created
-- name: statistics_read_paces
-- granted_to: reader_statistics
-- The use of each pace in the last days, for the overview of an administrator (RFC 0051).
-- The peak is the most assignments of the group in one pace window. The windows are fixed:
-- each starts at a multiple of the pace seconds since 1970. The pacer counts a sliding
-- window, so a peak across two fixed windows can be higher than the count here. The days
-- are in UTC, and the last day is today.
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
  AS $$
DECLARE
  first_day TIMESTAMPTZ;
BEGIN
  IF days IS NULL OR days < 1 OR days > 90 THEN
    RAISE EXCEPTION 'days % is not between 1 and 90', days
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  first_day := (pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, 0, days - 1)) AT TIME ZONE 'UTC';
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
          pg_catalog.count(*) AS window_events FROM consumer_queues AS q
          WHERE
          q.consumer_group_name = p.consumer_group_name
          AND q.consumer_assigned_queued_event >= first_day GROUP BY pg_catalog.floor(pg_catalog.date_part('epoch', q.consumer_assigned_queued_event) / p.pace_seconds)
        ) AS w
      ), 0
    )
  FROM
    consumer_group_paces AS p
  ORDER BY
    p.consumer_group_name;
END;
$$;
