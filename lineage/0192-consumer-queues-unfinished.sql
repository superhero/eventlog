-- event: function created
-- name: consumer_queues_unfinished
-- The unfinished work that consumers hold in a group, not the dead letters: only confirmed work,
-- only unconfirmed work, or both when `confirmed` is null. The assignment, the end of a
-- consumer and the projections of the draining mark read it. A consumer that is listed twice
-- gives its work twice.
-- Each part has the order of one partial index, and sorting is off during the call. Thus the
-- plan does not depend on the statistics or the size of the queue (RFC 0073).
CREATE FUNCTION consumer_queues_unfinished (group_name TEXT, consumer_ids NUMERIC[], confirmed BOOLEAN DEFAULT NULL)
  RETURNS TABLE
  (
    event_id NUMERIC,
    consumer_id NUMERIC,
    consumer_recoveries INTEGER,
    consumer_deadline_queued_event TIMESTAMPTZ
  )
  LANGUAGE sql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    ongoing.event_id,
    ongoing.consumer_id,
    ongoing.consumer_recoveries,
    ongoing.consumer_deadline_queued_event
  FROM
    pg_catalog.unnest(consumer_ids) AS holder (consumer_id)
  CROSS JOIN LATERAL
  (
    SELECT
      q.event_id,
      q.consumer_id,
      q.consumer_recoveries,
      q.consumer_deadline_queued_event
    FROM
      consumer_queues AS q
    WHERE (q.consumer_group_name, q.consumer_id) >= (group_name, holder.consumer_id)
    AND (q.consumer_group_name, q.consumer_id) <= (group_name, holder.consumer_id)
    AND q.consumer_confirmed_queued_event IS NOT NULL
    AND q.consumer_finalized_queued_event IS NULL
    AND q.consumer_dead_lettered_queued_event IS NULL
    ORDER BY
    q.consumer_group_name,
    q.consumer_id,
    q.consumer_assigned_queued_event
  ) AS ongoing
WHERE
  confirmed IS NOT FALSE
UNION ALL
SELECT
  unconfirmed.event_id,
  unconfirmed.consumer_id,
  unconfirmed.consumer_recoveries,
  unconfirmed.consumer_deadline_queued_event
FROM
  pg_catalog.unnest(consumer_ids) AS holder (consumer_id)
  CROSS JOIN LATERAL
  (
    SELECT
      q.event_id,
      q.consumer_id,
      q.consumer_recoveries,
      q.consumer_deadline_queued_event
    FROM
      consumer_queues AS q
    WHERE (q.consumer_group_name, q.consumer_id) >= (group_name, holder.consumer_id)
    AND (q.consumer_group_name, q.consumer_id) <= (group_name, holder.consumer_id)
    AND q.consumer_id IS NOT NULL
    AND q.consumer_confirmed_queued_event IS NULL
    AND q.consumer_dead_lettered_queued_event IS NULL
    ORDER BY
    q.consumer_group_name,
    q.consumer_id,
    q.consumer_assigned_queued_event
  ) AS unconfirmed
WHERE
  confirmed IS NOT TRUE
$$;
