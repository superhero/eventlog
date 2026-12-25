-- event: function created
-- name: consumer_queues_next_waiting
-- The oldest waiting work of a group without a due time, before an event, for the assignment
-- and the step (RFC 0035, audit A1). Work past its deadline at the clock is left out, and so
-- are the events chosen in this call.
-- The group is a range, and the order leads with it, so only an index that starts with the
-- group gives the order (RFC 0033). The smallest such index is the waiting one. Sorting is off
-- during the call, so the planner never sorts the unassigned work of every group instead.
-- It does that when the statistics show almost no unassigned work, as after a drained queue:
-- the sort then looks free, but reads all waiting work for each choice (RFC 0036, OL1). The
-- setting is on this function, not on the assignment, so it does not apply to the appends,
-- projections and due query that the assignment runs.
CREATE FUNCTION consumer_queues_next_waiting (group_name TEXT, chosen_events NUMERIC[], before_event NUMERIC, clock TIMESTAMPTZ)
  RETURNS NUMERIC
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
    AND q.consumer_due_queued_event IS NULL
    AND q.consumer_expired_queued_event IS NULL
    AND (q.consumer_deadline_queued_event IS NULL
      OR q.consumer_deadline_queued_event > clock)
    AND q.event_id <> ALL (chosen_events)
    AND q.event_id < before_event
  ORDER BY
    q.consumer_group_name,
    q.event_id
  LIMIT 1
$$;
