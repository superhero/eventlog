-- event: table created
-- name: consumers
-- A consumer is a connection in a group: its ID is the connection ID (ADR B05).
CREATE TABLE consumers
(
  consumer_group_name TEXT NOT NULL,
  consumer_id NUMERIC NOT NULL,
  consumer_online TIMESTAMPTZ NOT NULL,
  consumer_offline TIMESTAMPTZ,
  -- Offline, but still holds confirmed work that is not finished. The closed-connection check
  -- reads these consumers with the online ones, so a later closure dead-letters the work
  -- (RFC 0029, RFC 0036 DL3).
  consumer_draining BOOLEAN NOT NULL DEFAULT FALSE,
  pg_session_user pg_catalog.NAME NOT NULL,
  CONSTRAINT consumers_consumer_group_name_not_empty CHECK (consumer_group_name <> ''),
  FOREIGN KEY (consumer_id) REFERENCES connections (connection_id),
  PRIMARY KEY (consumer_group_name, consumer_id)
);
