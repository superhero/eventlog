-- event: function created
-- name: statistics_read_log_growth
-- granted_to: reader_statistics
-- The growth of the log in each week, for the overview of an administrator (RFC 0051): the
-- number of events, and the sum of their row sizes in bytes. All events count, the system
-- events too. The weeks start on Monday, in UTC, and the last week is the current one. A
-- week without events has no row. The size of the indexes is not in the sum.
CREATE FUNCTION statistics_read_log_growth (weeks INTEGER DEFAULT 8)
  RETURNS TABLE
  (
    week DATE,
    events BIGINT,
    bytes BIGINT
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  AS $$
DECLARE
  first_week TIMESTAMPTZ;
  bound NUMERIC;
BEGIN
  IF weeks IS NULL OR weeks < 1 OR weeks > 52 THEN
    RAISE EXCEPTION 'weeks % is not between 1 and 52', weeks
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  first_week := (pg_catalog.date_trunc('week', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, weeks - 1)) AT TIME ZONE 'UTC';
  -- The search runs one time, not for each row.
  bound := event_id_lower_bound (first_week);
  RETURN QUERY
    SELECT
    pg_catalog.date_trunc('week', l.recorded_at AT TIME ZONE 'UTC')::DATE AS event_week,
    pg_catalog.count(*),
    pg_catalog.sum(pg_catalog.pg_column_size(l.*))::BIGINT
    FROM
    log AS l
    WHERE
    l.event_id >= bound
    AND l.recorded_at >= first_week
    GROUP BY
    event_week
    ORDER BY
    event_week;
END;
$$;
