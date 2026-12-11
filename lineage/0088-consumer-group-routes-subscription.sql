-- event: index created
-- name: consumer_group_routes_subscription
-- The routes of one subscription, for the cascade when it is removed.
CREATE INDEX consumer_group_routes_subscription ON consumer_group_routes (consumer_group_name, aggregate_pattern, event_pattern, version_pattern);
