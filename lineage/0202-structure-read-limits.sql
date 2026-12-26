-- event: function created
-- name: structure_read_limits
-- granted_to: reader_structure
-- The backpressure limits of the consumer groups, for an administrator (RFC 0069). SQL NULL is
-- no limit. A group without a row has only the limit of one unconfirmed event for each consumer.
CREATE FUNCTION structure_read_limits ()
  RETURNS TABLE
  (
    consumer_group_name TEXT,
    limit_consumer_unconfirmed INTEGER,
    limit_consumer_ongoing INTEGER,
    limit_consumer_unfinished INTEGER,
    limit_group_unconfirmed INTEGER,
    limit_group_ongoing INTEGER,
    limit_group_unfinished INTEGER
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  AS $$
  SELECT
    l.consumer_group_name,
    l.limit_consumer_unconfirmed,
    l.limit_consumer_ongoing,
    l.limit_consumer_unfinished,
    l.limit_group_unconfirmed,
    l.limit_group_ongoing,
    l.limit_group_unfinished
  FROM
    consumer_group_limits AS l
  ORDER BY
    l.consumer_group_name;
$$;
