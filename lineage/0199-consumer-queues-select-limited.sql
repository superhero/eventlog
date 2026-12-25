-- event: function created
-- name: consumer_queues_select_limited
-- The consumer choice of a group with limits (RFC 0069). It replaces
-- consumer_queues_select_consumer, which stays as it was for the groups with no limits. The
-- caller holds the group lock, and passes the consumers whose connection closed, and the
-- consumers that it chose but has not yet recorded, one time for each choice.
-- A consumer is eligible while it is below its limit of unconfirmed work and below its limit of
-- unfinished work. The consumer with the least unconfirmed work comes first, so a limit above 1
-- spreads the work. After that, the order is the order of consumer_queues_select_consumer.
-- Each count stops at its limit. Each read has the order of one index, and sorting of its rows is
-- off during the call. Thus the plan does not depend on the statistics or the size of the queue
-- (RFC 0073). Only the few eligible consumers are sorted, because no index has their order.
CREATE FUNCTION consumer_queues_select_limited (group_name TEXT, closed NUMERIC[], chosen NUMERIC[], unconfirmed_limit INTEGER, unfinished_limit INTEGER)
  RETURNS NUMERIC
  LANGUAGE sql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    registered.consumer_id
  FROM
    consumers AS registered
  CROSS JOIN LATERAL
  (
    SELECT
      COUNT(*) + COALESCE(pg_catalog.cardinality(pg_catalog.array_positions(chosen, registered.consumer_id)), 0) AS held
    FROM
    (
      SELECT
        q.event_id
      FROM
        consumer_queues AS q
      WHERE (q.consumer_group_name, q.consumer_id) >= (group_name, registered.consumer_id)
      AND (q.consumer_group_name, q.consumer_id) <= (group_name, registered.consumer_id)
      AND q.consumer_id IS NOT NULL
      AND q.consumer_confirmed_queued_event IS NULL
      AND q.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
      q.consumer_group_name,
      q.consumer_id,
      q.consumer_assigned_queued_event
      LIMIT unconfirmed_limit
    ) AS counted
  ) AS unconfirmed
  CROSS JOIN LATERAL
  (
    SELECT
      COUNT(*) AS held
    FROM
    (
      SELECT
        q.event_id
      FROM
        consumer_queues AS q
      WHERE
        unfinished_limit IS NOT NULL
        AND (q.consumer_group_name, q.consumer_id) >= (group_name, registered.consumer_id)
        AND (q.consumer_group_name, q.consumer_id) <= (group_name, registered.consumer_id)
        AND q.consumer_confirmed_queued_event IS NOT NULL
        AND q.consumer_finalized_queued_event IS NULL
        AND q.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
        q.consumer_group_name,
        q.consumer_id,
        q.consumer_assigned_queued_event
      LIMIT unfinished_limit
    ) AS counted
  ) AS ongoing
WHERE
  registered.consumer_group_name = group_name
  AND registered.consumer_offline IS NULL
  AND registered.consumer_id <> ALL (closed)
AND unconfirmed.held < unconfirmed_limit
AND (unfinished_limit IS NULL OR unconfirmed.held + ongoing.held < unfinished_limit)
ORDER BY
  unconfirmed.held,
  (
    SELECT
      queued.consumer_confirmed_queued_event
    FROM
      consumer_queues AS queued
    WHERE
      queued.consumer_group_name = group_name
      AND queued.consumer_id = registered.consumer_id
      AND queued.consumer_confirmed_queued_event IS NOT NULL
    ORDER BY
      queued.consumer_confirmed_queued_event DESC
    LIMIT 1
  ) ASC NULLS FIRST,
  (
    SELECT
      queued.consumer_assigned_queued_event
    FROM
      consumer_queues AS queued
    WHERE
      queued.consumer_group_name = group_name
      AND queued.consumer_id = registered.consumer_id
      AND queued.consumer_assigned_queued_event IS NOT NULL
    ORDER BY
      queued.consumer_assigned_queued_event DESC
    LIMIT 1
  ) ASC NULLS FIRST,
  registered.consumer_id
LIMIT 1
$$;
