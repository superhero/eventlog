-- event: function created
-- name: connections_current
-- granted_to: writer_log, publisher_log, reader_log, reader_consumer_queue
-- The caller's connection ID, which is also its consumer ID (ADR B05). NULL until the
-- connection's first append records it. The function runs as the owner, so the function of the
-- administrator gives the start time (RFC 0049).
CREATE FUNCTION connections_current ()
  RETURNS NUMERIC
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  AS $$
  SELECT
    n.connection_id
  FROM
    connections AS n
    JOIN log_administrator.connection_starts (pg_catalog.pg_backend_pid()) AS a ON a.backend_start = n.pg_backend_start
WHERE
  n.pg_backend_pid = pg_catalog.pg_backend_pid();
$$;
