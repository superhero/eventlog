-- event: index created
-- name: consumer_queues_expired_aggregate_group
-- The expired list filtered by aggregate and group together.
CREATE INDEX consumer_queues_expired_aggregate_group ON consumer_queues (aggregate, consumer_group_name, consumer_expired_queued_event, event_id)
WHERE
  consumer_expired_queued_event IS NOT NULL;
