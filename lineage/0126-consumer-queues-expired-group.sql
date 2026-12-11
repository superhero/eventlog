-- event: index created
-- name: consumer_queues_expired_group
-- The expired list filtered by group.
CREATE INDEX consumer_queues_expired_group ON consumer_queues (consumer_group_name, consumer_expired_queued_event, event_id)
WHERE
  consumer_expired_queued_event IS NOT NULL;
