-- event: function created
-- name: consumer_queues_closed_holders
-- The consumers that hold unconfirmed work in a group and whose connection is recorded as
-- closed, for the closed-connection check of each assignment (RFC 0026). Null when there is none,
-- which is the usual case. It reads the unconfirmed work of the group, which is at most one
-- event for each live consumer, and one key of connections_closed for each.
-- Each read has the order of one index, and sorting is off during the call. Thus the plan does
-- not depend on the statistics or the size of the queue (RFC 0073). The setting is on this
-- function, not on the check, so it does not apply to the appends that the check runs.
CREATE FUNCTION consumer_queues_closed_holders (group_name TEXT)
  RETURNS NUMERIC[]
  LANGUAGE sql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    pg_catalog.array_agg(DISTINCT held.consumer_id)
  FROM
  (
    SELECT
      q.consumer_id
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name >= group_name
      AND q.consumer_group_name <= group_name
      AND q.consumer_id IS NOT NULL
      AND q.consumer_confirmed_queued_event IS NULL
      AND q.consumer_dead_lettered_queued_event IS NULL
      AND
      (
        SELECT
          recorded.connection_id
        FROM
          connections_closed AS recorded
        WHERE
          recorded.connection_id >= q.consumer_id
          AND recorded.connection_id <= q.consumer_id
        ORDER BY
          recorded.connection_id
        LIMIT 1
      ) IS NOT NULL
    ORDER BY
      q.consumer_group_name,
      q.consumer_id,
      q.consumer_assigned_queued_event
  ) AS held
$$;
