-- event: function created
-- name: consumer_queues_select_consumer
-- Other publications see the preceding assignment, because the group lock is held until commit.
-- The caller excludes the consumers that it chose but has not yet recorded.
-- Only a free consumer is eligible: online, and without unconfirmed work in the group (RFC
-- 0023). The oldest last confirmation comes first. Each consumer's last assignment and
-- confirmation come from the end of an index, so the cost does not grow with the queue
-- history (RFC 0021).
CREATE FUNCTION consumer_queues_select_consumer (group_name TEXT, excluded NUMERIC[] DEFAULT '{}')
  RETURNS NUMERIC
  LANGUAGE plpgsql
  AS $$
DECLARE
  selected NUMERIC;
BEGIN
  CALL consumer_group_lock (group_name);
  SELECT
    registered.consumer_id INTO selected
  FROM
    consumers AS registered
    CROSS JOIN LATERAL
    (
      SELECT
        MAX(queued.consumer_assigned_queued_event) AS last_assigned
      FROM
        consumer_queues AS queued
      WHERE
        queued.consumer_group_name = group_name
        AND queued.consumer_id = registered.consumer_id
    ) AS assigned
    CROSS JOIN LATERAL
    (
      SELECT
        MAX(queued.consumer_confirmed_queued_event) AS last_confirmed
      FROM
        consumer_queues AS queued
      WHERE
        queued.consumer_group_name = group_name
        AND queued.consumer_id = registered.consumer_id
    ) AS confirmed
  WHERE
    registered.consumer_group_name = group_name
    AND registered.consumer_offline IS NULL
    AND registered.consumer_id <> ALL (excluded)
    AND NOT EXISTS
    (
      SELECT
        1
      FROM
        consumer_queues AS unconfirmed
      WHERE
        unconfirmed.consumer_group_name = group_name
        AND unconfirmed.consumer_id = registered.consumer_id
        AND unconfirmed.consumer_confirmed_queued_event IS NULL
        AND unconfirmed.consumer_dead_lettered_queued_event IS NULL
    )
  ORDER BY
    confirmed.last_confirmed ASC NULLS FIRST,
    assigned.last_assigned ASC NULLS FIRST,
    registered.consumer_id
  LIMIT 1;
  RETURN selected;
END;
$$;
