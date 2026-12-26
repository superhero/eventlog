-- The read of the paces before RFC 0069, "Admin read of the paces": the queue rows in fixed windows.
-- The step pace-read compares it with statistics_read_paces.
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
