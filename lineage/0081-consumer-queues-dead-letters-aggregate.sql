-- event: index created
-- name: consumer_queues_dead_letters_aggregate
-- The dead-letter list filtered by aggregate.
CREATE INDEX consumer_queues_dead_letters_aggregate ON consumer_queues (aggregate, consumer_dead_lettered_queued_event, event_id)
WHERE
  consumer_dead_lettered_queued_event IS NOT NULL AND consumer_handled_queued_event IS NULL;
