-- event: index created
-- name: consumer_queues_unconfirmed
-- The unconfirmed list, oldest assignment first. Partial, so it holds only assigned work
-- that is not confirmed. Finalization needs a confirmation, so this work is not finalized.
CREATE INDEX consumer_queues_unconfirmed ON consumer_queues (consumer_assigned_queued_event, event_id)
WHERE
  consumer_id IS NOT NULL AND consumer_confirmed_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL;
