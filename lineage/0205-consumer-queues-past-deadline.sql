-- event: function created
-- name: consumer_queues_past_deadline
-- The unassigned work of a group whose deadline has passed at the clock, oldest deadline first, for
-- the step of the pacer (RFC 0035). The group is a range, and the order leads with it, so with
-- sorting off only the deadline index gives the order. The plan stays right when it was made on an
-- empty queue (RFC 0073). The settings are on this function, not on the step, so they do not apply
-- to the appends of the step. Private: only the step calls it.
CREATE FUNCTION consumer_queues_past_deadline (group_name TEXT, clock TIMESTAMPTZ)
  RETURNS TABLE
  (
    event_id NUMERIC
  )
  LANGUAGE sql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    q.event_id
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name >= group_name
    AND q.consumer_group_name <= group_name
    AND q.consumer_id IS NULL
    AND q.consumer_deadline_queued_event IS NOT NULL
    AND q.consumer_deadline_queued_event <= clock
    AND q.consumer_expired_queued_event IS NULL
  ORDER BY
    q.consumer_group_name,
    q.consumer_deadline_queued_event,
    q.event_id
$$;
