-- event: index created
-- name: consumer_queues_unassigned_aggregate_group
-- The unassigned list filtered by aggregate and group together (RFC 0033).
CREATE INDEX consumer_queues_unassigned_aggregate_group ON consumer_queues (aggregate, consumer_group_name, event_id)
WHERE
  consumer_id IS NULL AND consumer_expired_queued_event IS NULL;
