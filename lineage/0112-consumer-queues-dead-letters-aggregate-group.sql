-- event: index created
-- name: consumer_queues_dead_letters_aggregate_group
-- The dead-letter list filtered by aggregate and group together (RFC 0033).
CREATE INDEX consumer_queues_dead_letters_aggregate_group ON consumer_queues (aggregate, consumer_group_name, consumer_dead_lettered_queued_event, event_id)
WHERE
  consumer_dead_lettered_queued_event IS NOT NULL AND consumer_handled_queued_event IS NULL;
