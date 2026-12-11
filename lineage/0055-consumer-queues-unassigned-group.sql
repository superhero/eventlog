-- event: index created
-- name: consumer_queues_unassigned_group
-- The unassigned list filtered by consumer group.
CREATE INDEX consumer_queues_unassigned_group ON consumer_queues (consumer_group_name, event_id)
WHERE
  consumer_id IS NULL AND consumer_expired_queued_event IS NULL;
