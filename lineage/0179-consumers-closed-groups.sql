-- event: function created
-- name: consumers_closed_groups
-- The groups that hold a consumer whose connection closed and is not recovered yet, in name
-- order (RFC 0057, question 7). The connection watcher calls it in each round. A consumer is
-- found when it is online or draining and its connection is not live, as in the check of each
-- assignment (consumer_queues_release_closed). A group is also found when it has unconfirmed
-- work of a connection that is recorded as closed: a closure that another group found skips a
-- group whose lock is taken, and then that work waits for the group's next assignment. The
-- statistics snapshot is cleared first, so a connection that started after an old snapshot is
-- live. All connections are read in one scan, not one lookup for each consumer (RFC 0057,
-- "Design"). It reads only, so an idle round writes nothing. The assignment decides again
-- under the group lock.
CREATE FUNCTION consumers_closed_groups ()
  RETURNS TEXT[]
  LANGUAGE plpgsql
  AS $$
DECLARE
  listed TEXT[];
BEGIN
  PERFORM
    pg_catalog.pg_stat_clear_snapshot();
  WITH candidates ( consumer_group_name, consumer_id) AS
  (
    SELECT
      registered.consumer_group_name,
      registered.consumer_id
    FROM
      consumers AS registered
    WHERE
      registered.consumer_offline IS NULL
    UNION ALL
    SELECT
      registered.consumer_group_name,
      registered.consumer_id
    FROM
      consumers AS registered
    WHERE
      registered.consumer_draining
  ),
  closed ( consumer_group_name) AS
  (
    SELECT
      candidate.consumer_group_name
    FROM
      candidates AS candidate
      JOIN connections AS connection ON connection.connection_id = candidate.consumer_id
    WHERE
      NOT EXISTS
      (
        SELECT
        FROM
          log_administrator.connection_starts (NULL) AS activity
        WHERE
          activity.pid = connection.pg_backend_pid
          AND activity.backend_start = connection.pg_backend_start
      )
      UNION ALL
      SELECT
        queued.consumer_group_name
      FROM
        consumer_queues AS queued
        JOIN connections_closed AS recorded ON recorded.connection_id = queued.consumer_id
      WHERE
        queued.consumer_id IS NOT NULL
        AND queued.consumer_confirmed_queued_event IS NULL
        AND queued.consumer_dead_lettered_queued_event IS NULL
  )
  SELECT
    COALESCE(pg_catalog.array_agg(DISTINCT found.consumer_group_name ORDER BY found.consumer_group_name), '{}') INTO listed
  FROM
    closed AS found;
  RETURN listed;
END;
$$;
