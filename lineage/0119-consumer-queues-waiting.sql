-- event: index created
-- name: consumer_queues_waiting
-- The assignment's waiting work in a group, oldest publication first (RFC 0035). Work with a
-- due time waits for the step, and expired work waits no more, so both are left out.
CREATE INDEX consumer_queues_waiting ON consumer_queues (consumer_group_name, event_id)
WHERE
  consumer_id IS NULL AND consumer_due_queued_event IS NULL AND consumer_expired_queued_event IS NULL;
