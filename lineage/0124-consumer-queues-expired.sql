-- event: index created
-- name: consumer_queues_expired
-- The expired list, oldest expiry first. Partial, so it holds only expired work.
CREATE INDEX consumer_queues_expired ON consumer_queues (consumer_expired_queued_event, event_id)
WHERE
  consumer_expired_queued_event IS NOT NULL;
