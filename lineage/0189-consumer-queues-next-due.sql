-- event: function created
-- name: consumer_queues_next_due
-- The next due work of a group whose time has passed at the clock, in the order of the due
-- times, after a due time and an event ID, for the step (RFC 0062). Two rows with the same
-- due time have the order of their event IDs. Work past its deadline at the clock is left out.
-- The due index has this order, so the read stops at the limit, and at the first row that is
-- not due. Its cost does not grow with the due work, and it reads no work that is not due.
-- Sorting is off during the call, so the planner never reads another index and sorts, as in
-- consumer_queues_next_waiting (RFC 0036, OL1).
CREATE FUNCTION consumer_queues_next_due (group_name TEXT, clock TIMESTAMPTZ, after_due TIMESTAMPTZ, after_event NUMERIC, batch_size INTEGER)
  RETURNS TABLE
  (
    due_event_id NUMERIC,
    due_at TIMESTAMPTZ
  )
  LANGUAGE sql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    q.event_id,
    q.consumer_due_queued_event
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = group_name
    AND q.consumer_id IS NULL
    AND q.consumer_due_queued_event IS NOT NULL
    AND q.consumer_due_queued_event <= clock
    AND q.consumer_expired_queued_event IS NULL
    AND (q.consumer_deadline_queued_event IS NULL
      OR q.consumer_deadline_queued_event > clock)
    AND (q.consumer_due_queued_event, q.event_id) > (after_due, after_event)
  ORDER BY
    q.consumer_due_queued_event,
    q.event_id
  LIMIT batch_size
$$;
