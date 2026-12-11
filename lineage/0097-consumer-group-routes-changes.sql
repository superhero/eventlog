-- event: table created
-- name: consumer_group_routes_changes
-- One row that each change of subscriptions or contracts updates before it reads the other
-- side (RFC 0038). Under READ COMMITTED the update waits for the other writer, and the next
-- statement sees its rows. Under REPEATABLE READ the snapshot is older, so the update of a
-- row that another writer changed fails with SQLSTATE 40001 and the caller retries. Routes
-- never differ from what a replay builds (ADR B02, ADR C02).
CREATE TABLE consumer_group_routes_changes
(
  routes_row BOOLEAN NOT NULL,
  routes_change_count BIGINT NOT NULL,
  CONSTRAINT consumer_group_routes_changes_one_row CHECK (routes_row),
  PRIMARY KEY (routes_row)
);
