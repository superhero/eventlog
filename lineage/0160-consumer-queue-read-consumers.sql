-- event: function created
-- name: consumer_queue_read_consumers
-- granted_to: reader_consumer_queue
-- The online consumers of each consumer group, with the login of their connection
-- (RFC 0051). A consumer is online while it is registered and its connection is open, as in
-- consumers_is_online (ADR E02). The system marks a consumer offline after its connection
-- closes only at the next assignment in its group, so the read also checks the connection.
-- The function of the administrator gives the start time of the connection (RFC 0049). The
-- group filter is optional, and is normalized as the group names are.
CREATE FUNCTION consumer_queue_read_consumers (group_filter TEXT DEFAULT NULL, row_limit INTEGER DEFAULT 100)
  RETURNS TABLE
  (
    consumer_group_name TEXT,
    consumer_id NUMERIC,
    consumer_online TIMESTAMPTZ,
    pg_session_user pg_catalog.NAME
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  AS $$
BEGIN
  IF row_limit IS NULL OR row_limit < 1 OR row_limit > build_setting ('limits.read_rows') THEN
    RAISE EXCEPTION 'row limit % is not between 1 and %', row_limit, build_setting ('limits.read_rows')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
    SELECT
    c.consumer_group_name,
    c.consumer_id,
    c.consumer_online,
    c.pg_session_user
    FROM
    consumers AS c
    JOIN connections AS n ON n.connection_id = c.consumer_id
    CROSS JOIN LATERAL log_administrator.connection_starts (n.pg_backend_pid) AS a
    WHERE
    c.consumer_offline IS NULL
    AND a.backend_start = n.pg_backend_start
    AND (group_filter IS NULL
      OR c.consumer_group_name = normalize_lowercased_text (group_filter))
    ORDER BY
    c.consumer_group_name,
    c.consumer_online,
    c.consumer_id
    LIMIT row_limit;
END;
$$;
