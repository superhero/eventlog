-- event: function created
-- name: structure_read_subscriptions
-- granted_to: reader_structure
-- The subscriptions of the consumer groups, as their patterns, for an administrator
-- (RFC 0051), with the recovery mode and limit of each (RFC 0057). The routes that a pattern
-- matches are not in the list.
CREATE FUNCTION structure_read_subscriptions ()
  RETURNS TABLE
  (
    consumer_group_name TEXT,
    aggregate_pattern TEXT,
    event_pattern TEXT,
    version_pattern TEXT,
    recovery_mode TEXT,
    recovery_limit INTEGER
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  AS $$
  SELECT
    g.consumer_group_name,
    g.aggregate_pattern,
    g.event_pattern,
    g.version_pattern,
    g.recovery_mode,
    g.recovery_limit
  FROM
    consumer_groups AS g
  ORDER BY
    g.consumer_group_name,
    g.aggregate_pattern,
    g.event_pattern,
    g.version_pattern;
$$;
