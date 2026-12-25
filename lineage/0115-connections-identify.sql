-- event: procedure created
-- name: connections_identify
-- granted_to: writer_log, publisher_log
-- Gives the caller the ID and the notification channel of its connection, and records the
-- connection when it is new (ADR B05). A consumer calls it first, and then listens on the
-- channel (SOP 0010). It is the only routine that gives a channel to a client, and it gives
-- only the channel of the caller (ADR E03). The appends call connections_record, so they do not
-- read the channel.
CREATE PROCEDURE connections_identify (INOUT connection_id NUMERIC DEFAULT NULL, INOUT channel TEXT DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  CALL connections_record (connection_id);
  SELECT
    n.channel INTO STRICT channel
  FROM
    connections AS n
  WHERE
    n.connection_id = connections_identify.connection_id;
END;
$$;
