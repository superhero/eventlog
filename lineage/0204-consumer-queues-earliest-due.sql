-- event: function created
-- name: consumer_queues_earliest_due
-- The earliest due time of the unassigned work of a group, or null. A transition that frees
-- capacity compares it with the clock (RFC 0035, design C1). It reads one entry of the due index.
-- The clock is not a condition here: PostgreSQL cannot use the index with clock_timestamp(), and
-- then reads the full queue. The group is a range and sorting is off, as in
-- consumer_queues_next_waiting (RFC 0036, OL1).
CREATE FUNCTION consumer_queues_earliest_due (group_name TEXT)
  RETURNS TIMESTAMPTZ
  LANGUAGE sql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    q.consumer_due_queued_event
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name >= group_name
    AND q.consumer_group_name <= group_name
    AND q.consumer_id IS NULL
    AND q.consumer_due_queued_event IS NOT NULL
    AND q.consumer_expired_queued_event IS NULL
  ORDER BY
    q.consumer_group_name,
    q.consumer_due_queued_event
  LIMIT 1
$$;
