-- event: index created
-- name: consumer_queues_unconfirmed_aggregate_group
-- The unconfirmed list filtered by aggregate and group together (RFC 0033).
CREATE INDEX consumer_queues_unconfirmed_aggregate_group ON consumer_queues (aggregate, consumer_group_name, consumer_assigned_queued_event, event_id)
WHERE
  consumer_id IS NOT NULL AND consumer_confirmed_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL;
