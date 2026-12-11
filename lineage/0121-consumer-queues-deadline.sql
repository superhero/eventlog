-- event: index created
-- name: consumer_queues_deadline
-- The step's unassigned work with a deadline in a group, oldest deadline first, so it expires
-- the work whose deadline has passed (RFC 0035).
CREATE INDEX consumer_queues_deadline ON consumer_queues (consumer_group_name, consumer_deadline_queued_event, event_id)
WHERE
  consumer_id IS NULL AND consumer_deadline_queued_event IS NOT NULL AND consumer_expired_queued_event IS NULL;
