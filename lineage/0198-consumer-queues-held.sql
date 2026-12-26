-- event: function created
-- name: consumer_queues_held
-- How much unconfirmed and how much ongoing work a whole group holds, for its limits (RFC 0069).
-- It counts the work of draining and offline consumers too, because that work can still run. Each
-- count stops at its largest value, so its cost grows with the limit and not with the queue. A
-- count with no largest value is not made, and gives 0. One call gives the two counts, because
-- the start of a call costs about as much as a short count.
-- Each part has the order of one partial index, and sorting is off during the call. Thus the
-- plan does not depend on the statistics or the size of the queue (RFC 0073).
CREATE FUNCTION consumer_queues_held (group_name TEXT, unconfirmed_at_most INTEGER, ongoing_at_most INTEGER, OUT unconfirmed BIGINT, OUT ongoing BIGINT)
LANGUAGE sql
STABLE
SET enable_sort = OFF
SET enable_incremental_sort = OFF
AS $$
  SELECT
  (
      SELECT
        COUNT(*)
      FROM
      (
        SELECT
          q.event_id
        FROM
          consumer_queues AS q
        WHERE
          q.consumer_group_name >= group_name
          AND q.consumer_group_name <= group_name
          AND q.consumer_id IS NOT NULL
          AND q.consumer_confirmed_queued_event IS NULL
          AND q.consumer_dead_lettered_queued_event IS NULL
        ORDER BY
          q.consumer_group_name,
          q.consumer_assigned_queued_event,
          q.event_id
        LIMIT COALESCE(unconfirmed_at_most, 0)
      ) AS counted
  ),
  (
    SELECT
      COUNT(*)
    FROM
    (
      SELECT
        q.event_id
      FROM
        consumer_queues AS q
      WHERE
        q.consumer_group_name >= group_name
        AND q.consumer_group_name <= group_name
        AND q.consumer_confirmed_queued_event IS NOT NULL
        AND q.consumer_finalized_queued_event IS NULL
        AND q.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
        q.consumer_group_name,
        q.consumer_assigned_queued_event,
        q.event_id
      LIMIT COALESCE(ongoing_at_most, 0)
    ) AS counted
  )
$$;
