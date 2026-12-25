-- event: function created
-- name: consumer_queues_locate
-- The place of one row of the queue, found by its key, for the projections that change it (RFC
-- 0073). The projections then read the row by its place, and turn sequential scans off.
-- A session keeps its plans until the next analyze of the queue. When the queue is empty,
-- each index that starts with the group looks as good as the key, and a sequential scan looks
-- better. So a plan that an estimate selects can read the whole queue after the queue has grown.
-- Here the order leaves one plan: the group and the event are a range, only the key has
-- this order, and sorting is off during the call.
-- The caller holds the lock of the group, so no other session moves the row.
CREATE FUNCTION consumer_queues_locate (group_name TEXT, queued_event_id NUMERIC)
  RETURNS TID
  LANGUAGE sql
  STABLE
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
  SELECT
    q.ctid
  FROM
    consumer_queues AS q
  WHERE (q.consumer_group_name, q.event_id) >= (group_name, queued_event_id)
  AND (q.consumer_group_name, q.event_id) <= (group_name, queued_event_id)
ORDER BY
  q.consumer_group_name,
  q.event_id
LIMIT 1
$$;
