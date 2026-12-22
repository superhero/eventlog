-- event: function created
-- name: statistics_read_events
-- granted_to: reader_statistics
-- The events of each domain aggregate on each day, for the overview of an administrator
-- (RFC 0051). The last day is today, and the days are in UTC. Of these events, the read
-- counts the ones that at least one consumer group got in its queue, and the ones that two
-- groups or more got. A day without events has no row. The event ID range limits the scan
-- to the days that the read counts.
CREATE FUNCTION statistics_read_events (days INTEGER DEFAULT 14)
  RETURNS TABLE
  (
    day DATE,
    aggregate TEXT,
    events BIGINT,
    events_one_group BIGINT,
    events_many_groups BIGINT
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  AS $$
DECLARE
  first_day TIMESTAMPTZ;
  bound NUMERIC;
BEGIN
  IF days IS NULL OR days < 1 OR days > 90 THEN
    RAISE EXCEPTION 'days % is not between 1 and 90', days
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  first_day := (pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, 0, days - 1)) AT TIME ZONE 'UTC';
  bound := event_id_lower_bound (first_day);
  RETURN QUERY WITH queued AS
  (
    SELECT
      q.event_id,
      pg_catalog.count(*) AS group_count
    FROM
      consumer_queues AS q
    WHERE
      q.event_id >= bound
    GROUP BY
      q.event_id
  )
  SELECT
    (l.recorded_at AT TIME ZONE 'UTC')::DATE AS event_day,
    l.aggregate,
    pg_catalog.count(*),
    pg_catalog.count(*) FILTER (WHERE queued.group_count >= 1),
    pg_catalog.count(*) FILTER (WHERE queued.group_count >= 2)
  FROM
    log AS l
    LEFT JOIN queued ON queued.event_id = l.event_id
  WHERE
    l.event_id >= bound
    AND l.recorded_at >= first_day
    AND NOT aggregate_is_system (l.aggregate)
  GROUP BY
    event_day,
    l.aggregate
  ORDER BY
    event_day,
    l.aggregate;
END;
$$;
