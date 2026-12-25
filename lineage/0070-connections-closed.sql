-- event: table created
-- name: connections_closed
-- A connection that closed while one of its consumers was online, or held confirmed work
-- that is not finished (RFC 0026, RFC 0036 DL3). The primary key
-- keeps one "connection closed" for each connection, also when several groups find it.
CREATE TABLE connections_closed
(
  connection_id NUMERIC NOT NULL,
  connection_closed TIMESTAMPTZ NOT NULL,
  FOREIGN KEY (connection_id) REFERENCES connections (connection_id),
  PRIMARY KEY (connection_id)
);
