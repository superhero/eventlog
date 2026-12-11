-- event: index created
-- name: consumer_queues_due
-- The step's due work in a group: a range on the due time finds the work whose time has
-- passed (RFC 0035). A partial index cannot compare with the clock.
CREATE INDEX consumer_queues_due ON consumer_queues (consumer_group_name, consumer_due_queued_event, event_id)
WHERE
  consumer_id IS NULL AND consumer_due_queued_event IS NOT NULL AND consumer_expired_queued_event IS NULL;
