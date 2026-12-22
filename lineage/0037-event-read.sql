-- event: function created
-- name: event_read
-- granted_to: reader_log
-- Readers see one event at a time, by the ID that an append or a notification gives them.
-- No ID, no rows: there is no listing or search (ADR C04).
CREATE FUNCTION event_read (event_id NUMERIC)
  RETURNS SETOF log
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  AS $$
  SELECT
    log.event_id,
    log.aggregate,
    log.root,
    log.event,
    log.version,
    log.event_body,
    log.pg_session_user,
    log.connection_id,
    log.recorded_at
  FROM
    log
  WHERE
    log.event_id = $1;
$$;
