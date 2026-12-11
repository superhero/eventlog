-- event: index created
-- name: consumer_queues_dead_letters
-- The dead-letter list, oldest dead letter first. Partial, so it holds only dead letters
-- that are not handled.
CREATE INDEX consumer_queues_dead_letters ON consumer_queues (consumer_dead_lettered_queued_event, event_id)
WHERE
  consumer_dead_lettered_queued_event IS NOT NULL AND consumer_handled_queued_event IS NULL;
