-- event: index created
-- name: consumer_queues_ongoing_aggregate_group
-- The ongoing list filtered by aggregate and group together. A busy aggregate with a quiet group
-- reads only the matches (RFC 0033).
CREATE INDEX consumer_queues_ongoing_aggregate_group ON consumer_queues (aggregate, consumer_group_name, consumer_assigned_queued_event, event_id)
WHERE
  consumer_confirmed_queued_event IS NOT NULL AND consumer_finalized_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL;
