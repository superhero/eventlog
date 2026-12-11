-- event: function created
-- name: structure_read_paces
-- granted_to: reader_structure
-- The paces of the consumer groups, for an administrator (RFC 0051). A group without a row
-- has no pace.
CREATE FUNCTION structure_read_paces ()
  RETURNS TABLE
  (
    consumer_group_name TEXT,
    pace_events INTEGER,
    pace_seconds INTEGER
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  AS $$
  SELECT
    p.consumer_group_name,
    p.pace_events,
    p.pace_seconds
  FROM
    consumer_group_paces AS p
  ORDER BY
    p.consumer_group_name;
$$;
