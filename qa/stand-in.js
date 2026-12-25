// A probe that needs many consumers registers them from one owner connection. Each consumer
// is then a stand-in connection that the owner appends for, because a consumer ID is the ID
// of its connection (ADR B05). Only the owner can append for another connection.
// A stand-in points at a server process that no connection uses yet, so it stays open and
// the closed-connection check leaves it online (RFC 0026). The test server has eight.
// The channel of a stand-in has another form than the channel of a real connection. So a probe
// that listens on it proves that the notification takes the channel from the connection, and
// does not build it from the consumer ID (ADR E03).
export const standInChannel = id => `qa_channel_${id}`;

export async function standInConnections(client, ids)
{
  await client.query("INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)\nSELECT\n  t.id,\n  a.pid,\n  a.backend_start,\n  SESSION_USER,\n  'qa_channel_' || t.id\nFROM\n  pg_catalog.unnest($1::NUMERIC[])\n  WITH ORDINALITY AS t (id, n)\n  JOIN\n  (\n    SELECT\n      s.pid,\n      s.backend_start,\n      pg_catalog.row_number() OVER (ORDER BY s.backend_type DESC, s.pid) AS n\n    FROM\n      pg_catalog.pg_stat_activity AS s\n    WHERE\n      s.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker')\n      AND NOT EXISTS\n      (\n        SELECT\n        FROM\n          connections AS used\n        WHERE\n          used.pg_backend_pid = s.pid\n          AND used.pg_backend_start = s.backend_start\n      )\n  ) AS a ON a.n = t.n\nON CONFLICT (connection_id)\n  DO NOTHING;", [ids]);
}
