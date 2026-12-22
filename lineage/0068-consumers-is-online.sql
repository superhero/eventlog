-- event: function created
-- name: consumers_is_online
-- A consumer is online while it is registered and the connection, which is the consumer, is open. The
-- answer is live state, so it is never stored, and a replay does not ask it (RFC 0024). The
-- function of the administrator gives the start time of the connection (RFC 0049).
CREATE FUNCTION consumers_is_online (consumer_group_name TEXT, consumer_id NUMERIC)
  RETURNS BOOLEAN
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  AS $$
  SELECT
    EXISTS
    (
      SELECT
      FROM
        consumers AS c
        JOIN connections AS n ON n.connection_id = c.consumer_id
        CROSS JOIN log_administrator.connection_starts (n.pg_backend_pid) AS a
      WHERE
        c.consumer_group_name = normalize_lowercased_text ($1)
        AND c.consumer_id = $2
        AND c.consumer_offline IS NULL
        AND a.backend_start = n.pg_backend_start
    );
$$;
