-- event: function created
-- name: consumer_queues_held
-- How much ongoing work (`confirmed` is true) or unconfirmed work (false) a whole group holds, for
-- its limits (RFC 0069). It counts the work of draining and offline consumers too, because that
-- work can still run. It stops at `at_most`, so its cost grows with the limit and not with the
-- queue. SQL NULL when there is no limit.
-- Each part has the order of one partial index, and sorting is off during the call. Thus the
-- plan does not depend on the statistics or the size of the queue (RFC 0073).
CREATE FUNCTION consumer_queues_held (group_name TEXT, confirmed BOOLEAN, at_most INTEGER)
  RETURNS BIGINT
  LANGUAGE sql
  STABLE STRICT
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    COUNT(*)
  FROM
  (
    (
      SELECT
        q.event_id
      FROM
        consumer_queues AS q
      WHERE
        confirmed
        AND q.consumer_group_name >= group_name
        AND q.consumer_group_name <= group_name
        AND q.consumer_confirmed_queued_event IS NOT NULL
        AND q.consumer_finalized_queued_event IS NULL
        AND q.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
        q.consumer_group_name,
        q.consumer_assigned_queued_event,
        q.event_id
      LIMIT at_most
    )
    UNION ALL
    (
      SELECT
      q.event_id
      FROM
      consumer_queues AS q
      WHERE
      NOT confirmed
      AND q.consumer_group_name >= group_name
      AND q.consumer_group_name <= group_name
      AND q.consumer_id IS NOT NULL
      AND q.consumer_confirmed_queued_event IS NULL
      AND q.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
      q.consumer_group_name,
      q.consumer_assigned_queued_event,
      q.event_id
      LIMIT at_most
    )
  ) AS held
$$;
