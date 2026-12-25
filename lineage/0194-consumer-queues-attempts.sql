-- event: function created
-- name: consumer_queues_attempts
-- The attempt number of an event in each of the groups in which it was recovered before, for the
-- notification of assigned work (RFC 0057). Null when no group recovered it. One read of the
-- key for each group. The order leaves only the key, and sorting is off during the call, so the
-- plan does not depend on the statistics or the size of the queue (RFC 0073).
CREATE FUNCTION consumer_queues_attempts (group_names TEXT[], queued_event_id NUMERIC)
  RETURNS JSONB
  LANGUAGE sql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    pg_catalog.jsonb_object_agg(queued.consumer_group_name, queued.consumer_recoveries + 1)
  FROM
    pg_catalog.unnest(group_names) AS chosen (consumer_group_name)
  CROSS JOIN LATERAL
  (
    SELECT
      q.consumer_group_name,
      q.consumer_recoveries
    FROM
      consumer_queues AS q
    WHERE (q.consumer_group_name, q.event_id) >= (chosen.consumer_group_name, queued_event_id)
    AND (q.consumer_group_name, q.event_id) <= (chosen.consumer_group_name, queued_event_id)
    ORDER BY
    q.consumer_group_name,
    q.event_id
    LIMIT 1
  ) AS queued
WHERE
  queued.consumer_recoveries > 0
$$;
