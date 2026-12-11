-- event: index created
-- name: consumer_queues_ongoing
-- The ongoing list, oldest assignment first. Partial, so it holds only confirmed work that
-- is not finalized, and not a dead letter (RFC 0029).
CREATE INDEX consumer_queues_ongoing ON consumer_queues (consumer_assigned_queued_event, event_id)
WHERE
  consumer_confirmed_queued_event IS NOT NULL AND consumer_finalized_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL;
