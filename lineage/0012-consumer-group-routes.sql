-- event: table created
-- name: consumer_group_routes
-- The groups of each contract, resolved when a subscription or a contract is registered, so
-- a publication matches no pattern (RFC 0038). A route belongs to one subscription and one
-- contract, and goes with either of them. Overlapping subscriptions of a group give one
-- route each, so the lookup returns each group once. The two keys together can exceed the
-- size of an index entry, so the table has no primary key. Its rows come only from the
-- registration triggers, which cannot write a route twice.
CREATE TABLE consumer_group_routes
(
  aggregate TEXT NOT NULL,
  event TEXT NOT NULL,
  version TEXT NOT NULL,
  consumer_group_name TEXT NOT NULL,
  aggregate_pattern TEXT NOT NULL,
  event_pattern TEXT NOT NULL,
  version_pattern TEXT NOT NULL,
  FOREIGN KEY (aggregate, event, version) REFERENCES contract ON DELETE CASCADE,
  FOREIGN KEY (consumer_group_name, aggregate_pattern, event_pattern, version_pattern) REFERENCES consumer_groups ON DELETE CASCADE
);
