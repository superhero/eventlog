-- event: index created
-- name: consumer_queues_dead_letters_consumer
-- The dead-letter list filtered by consumer group, or by group and consumer.
CREATE INDEX consumer_queues_dead_letters_consumer ON consumer_queues (consumer_group_name, consumer_id, consumer_dead_lettered_queued_event, event_id)
WHERE
  consumer_dead_lettered_queued_event IS NOT NULL AND consumer_handled_queued_event IS NULL;
