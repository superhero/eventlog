-- event: function created
-- name: consumer_queues_select_consumer
-- Other publications see the preceding assignment, because the group lock is held until commit.
-- The caller excludes the consumers that it chose but has not yet recorded.
-- Only a free consumer is eligible: online, and without unconfirmed work in the group (RFC
-- 0023). The oldest last confirmation comes first. Each consumer's last assignment and
-- confirmation come from the end of an index, so the cost does not grow with the queue
-- history (RFC 0021). Each read has the order of one index, and sorting of its rows is off
-- during the call. Thus the plan does not depend on the statistics or the size of the queue
-- (RFC 0073). Only the few free consumers are sorted, because no index has their order.
CREATE FUNCTION consumer_queues_select_consumer (group_name TEXT, excluded NUMERIC[] DEFAULT '{}')
  RETURNS NUMERIC
  LANGUAGE plpgsql
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
DECLARE
  selected NUMERIC;
BEGIN
  CALL consumer_group_lock (group_name);
  SELECT
    registered.consumer_id INTO selected
  FROM
    consumers AS registered
  WHERE
    registered.consumer_group_name = group_name
    AND registered.consumer_offline IS NULL
    AND registered.consumer_id <> ALL (excluded)
    AND
    (
      SELECT
        unconfirmed.event_id
      FROM
        consumer_queues AS unconfirmed
      WHERE (unconfirmed.consumer_group_name, unconfirmed.consumer_id) >= (group_name, registered.consumer_id)
      AND (unconfirmed.consumer_group_name, unconfirmed.consumer_id) <= (group_name, registered.consumer_id)
      AND unconfirmed.consumer_id IS NOT NULL
      AND unconfirmed.consumer_confirmed_queued_event IS NULL
      AND unconfirmed.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
      unconfirmed.consumer_group_name,
      unconfirmed.consumer_id,
      unconfirmed.consumer_assigned_queued_event
      LIMIT 1
    ) IS NULL
  ORDER BY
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
  LIMIT 1;
  RETURN selected;
END;
$$;
