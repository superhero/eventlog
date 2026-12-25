-- event: function created
-- name: consumer_queue_read_groups
-- granted_to: writer_log, publisher_log
-- The caller's groups of its latest assignment of an event that it has not confirmed, in
-- name order. A notification gives its groups as null when they do not fit, and the consumer
-- reads them here (RFC 0036, M6). Groups that an earlier notification listed are left out,
-- so the consumer does not take them twice. The caller's connection is its consumer ID, so
-- it reads only its own state, like connections_current (ADR B05). That is why the consumer
-- roles can call it, not reader_consumer_queue. The read has the order of one index, and sorting
-- is off, so the plan does not depend on the statistics or the size of the queue (RFC 0073).
CREATE FUNCTION consumer_queue_read_groups (event_id NUMERIC)
  RETURNS JSONB
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
DECLARE
  consumer NUMERIC := connections_current ();
  GROUPS JSONB;
BEGIN
  IF consumer IS NULL THEN
    RAISE EXCEPTION 'this connection is not a consumer'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'Read the groups on the connection that got the notification.';
  END IF;
  SELECT
    pg_catalog.jsonb_agg(held.consumer_group_name ORDER BY held.consumer_group_name) INTO GROUPS
  FROM
  (
    SELECT
      listed.consumer_group_name,
      listed.assigned = pg_catalog.max(listed.assigned) OVER () AS latest
    FROM
    (
      SELECT
        q.consumer_group_name,
        q.consumer_assigned_queued_event AS assigned
      FROM
        consumer_queues AS q
      WHERE (q.event_id, q.consumer_id) >= (consumer_queue_read_groups.event_id, consumer)
      AND (q.event_id, q.consumer_id) <= (consumer_queue_read_groups.event_id, consumer)
      AND q.consumer_id IS NOT NULL
      AND q.consumer_confirmed_queued_event IS NULL
      AND q.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
      q.event_id,
      q.consumer_id
    ) AS listed
  ) AS held
  WHERE
    held.latest;
  RETURN COALESCE(GROUPS, '[]'::JSONB);
END;
$$;
