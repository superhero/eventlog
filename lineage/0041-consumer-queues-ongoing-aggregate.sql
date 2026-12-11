-- event: index created
-- name: consumer_queues_ongoing_aggregate
-- The ongoing list filtered by aggregate.
CREATE INDEX consumer_queues_ongoing_aggregate ON consumer_queues (aggregate, consumer_assigned_queued_event, event_id)
WHERE
  consumer_confirmed_queued_event IS NOT NULL AND consumer_finalized_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL;
