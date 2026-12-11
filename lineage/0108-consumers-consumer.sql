-- event: index created
-- name: consumers_consumer
-- A consumer filter alone finds the consumer's groups here. The table keeps a row for each
-- connection that ever registered, so a scan would grow without end (RFC 0033). The
-- closure update also reads it: it finds only the rows of the closed connection.
CREATE INDEX consumers_consumer ON consumers (consumer_id);
