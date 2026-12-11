-- event: function created
-- name: statistics_read_dead_letters
-- granted_to: reader_statistics
-- The dead letters of each domain aggregate in the last days, and in the same number of
-- days before them, for the overview of an administrator (RFC 0051). The days are in UTC,
-- and the last day is today. A dead letter counts on the day that it became one, handled or
-- not. The read scans the dead letters, because the handled ones have no index by time.
CREATE FUNCTION statistics_read_dead_letters (days INTEGER DEFAULT 7)
  RETURNS TABLE
  (
    aggregate TEXT,
    dead_letters BIGINT,
    former_dead_letters BIGINT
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
    q.aggregate,
    pg_catalog.count(*) FILTER (WHERE q.consumer_dead_lettered_queued_event >= first_day),
    pg_catalog.count(*) FILTER (WHERE q.consumer_dead_lettered_queued_event < first_day)
    FROM
    consumer_queues AS q
    WHERE
    q.consumer_dead_lettered_queued_event >= first_day - pg_catalog.make_interval(0, 0, 0, 0, days * 24)
    AND NOT aggregate_is_system (q.aggregate)
    GROUP BY
    q.aggregate
    ORDER BY
    q.aggregate;
END;
$$;
