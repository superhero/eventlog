-- event: function created
-- name: event_id_lower_bound
-- The lowest event ID of a time: a search on the primary key, because the recorded time grows
-- with the event ID (RFC 0056). "event_id >= event_id_lower_bound (t)" selects the events from
-- t on, and the primary key limits the scan to them (RFC 0051). A time is not in ID order across
-- concurrent appends, so a read can miss an event whose ID is below the bound. The statistics
-- read only recent events.
CREATE FUNCTION event_id_lower_bound (moment TIMESTAMPTZ)
  RETURNS NUMERIC
  LANGUAGE plpgsql
  STABLE
  AS $$
DECLARE
  low NUMERIC;
  high NUMERIC;
  middle NUMERIC;
  found NUMERIC;
  found_at TIMESTAMPTZ;
BEGIN
  SELECT
    pg_catalog.min(l.event_id),
    pg_catalog.max(l.event_id) + 1 INTO low,
    high
  FROM
    log AS l;
  WHILE low < high LOOP
    middle := low + pg_catalog.floor((high - low) / 2);
    SELECT
      l.event_id,
      l.recorded_at INTO found,
      found_at
    FROM
      log AS l
    WHERE
      l.event_id >= middle
    ORDER BY
      l.event_id
    LIMIT 1;
    IF found_at >= moment THEN
      high := middle;
    ELSE
      low := found + 1;
    END IF;
  END LOOP;
  RETURN low;
END;
$$;
