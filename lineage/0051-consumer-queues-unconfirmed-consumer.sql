-- event: index created
-- name: consumer_queues_unconfirmed_consumer
-- The unconfirmed list filtered by consumer group, or by group and consumer.
CREATE INDEX consumer_queues_unconfirmed_consumer ON consumer_queues (consumer_group_name, consumer_id, consumer_assigned_queued_event, event_id)
WHERE
  consumer_id IS NOT NULL AND consumer_confirmed_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL;
