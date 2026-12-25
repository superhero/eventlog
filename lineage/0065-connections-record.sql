-- event: procedure created
-- name: connections_record
-- Identifies the caller's connection and returns its ID (ADR B05). The first call from a
-- connection registers it with a "connection registered" event. Every append calls it.
-- Clients call connections_identify, which also gives the channel.
-- The event holds a new random token for the notification channel of the connection (ADR E03).
-- gen_random_uuid takes its 122 random bits from the strong random source of the server.
-- A session is one connection, so the ID is cached for the session. A rollback, also to a
-- savepoint, removes a registration that is not committed. So the transaction that
-- registered the connection looks it up on each call, and only a later transaction caches
-- it: a row that a later transaction finds is committed.
CREATE PROCEDURE connections_record (INOUT connection_id NUMERIC DEFAULT NULL)
LANGUAGE plv8
SECURITY DEFINER AS $$
if (globalThis.cachedConnectionId)
{
  return { connection_id: globalThis.cachedConnectionId };
}
// The start time is read as JSON text: a JavaScript Date keeps milliseconds, not
// microseconds. JSON is ISO 8601 with a numeric offset. The offset follows the caller's
// TimeZone, but the instant does not change, and DateStyle and the zone abbreviations do not
// apply (ADR C02). The procedure runs as the owner, not as the login of the connection, so
// only the function of the administrator gives the start time (RFC 0049).
const [connection] = plv8.execute(`SELECT
  pg_catalog.to_jsonb (a.backend_start) AS started,
  event_id_text (n.connection_id) AS connection_id,
  pg_catalog.pg_current_xact_id_if_assigned ()::TEXT AS transaction_id
FROM
  log_administrator.connection_starts (pg_catalog.pg_backend_pid()) AS a
  LEFT OUTER JOIN connections AS n ON n.pg_backend_pid = a.pid
  AND n.pg_backend_start = a.backend_start;`);
if (connection.connection_id)
{
  if (connection.transaction_id !== globalThis.connectionRegisteredIn)
  {
    globalThis.cachedConnectionId = connection.connection_id;
  }
  return { connection_id: connection.connection_id };
}
// The root is the ID of this event, which on_event_appended sets (RFC 0044).
// plv8 gives a NUMERIC as a JavaScript number, so each ID is read as text (RFC 0056).
plv8.execute("CALL log_insert ('system connection', NULL, 'connection registered', '1.0', pg_catalog.jsonb_build_object('pg_backend_pid', pg_catalog.pg_backend_pid(), 'pg_backend_start', $1::TIMESTAMPTZ, 'channel_token', pg_catalog.gen_random_uuid ()), NULL);", [connection.started]);
const [registered] = plv8.execute(`SELECT
  event_id_text (n.connection_id) AS event_id
FROM
  log_administrator.connection_starts (pg_catalog.pg_backend_pid()) AS a
  INNER JOIN connections AS n ON n.pg_backend_pid = a.pid
    AND n.pg_backend_start = a.backend_start;`);
globalThis.connectionRegisteredIn = plv8.execute("SELECT\n  pg_catalog.pg_current_xact_id ()::TEXT AS transaction_id;")[0].transaction_id;
return { connection_id: registered.event_id };
$$;
