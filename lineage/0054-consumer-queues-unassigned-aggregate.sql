-- event: index created
-- name: consumer_queues_unassigned_aggregate
-- The unassigned list filtered by aggregate.
CREATE INDEX consumer_queues_unassigned_aggregate ON consumer_queues (aggregate, event_id)
WHERE
  consumer_id IS NULL AND consumer_expired_queued_event IS NULL;
