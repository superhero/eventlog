-- event: index created
-- name: consumer_queues_expired_aggregate
-- The expired list filtered by aggregate.
CREATE INDEX consumer_queues_expired_aggregate ON consumer_queues (aggregate, consumer_expired_queued_event, event_id)
WHERE
  consumer_expired_queued_event IS NOT NULL;
