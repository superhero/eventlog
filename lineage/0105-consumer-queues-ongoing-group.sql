-- event: index created
-- name: consumer_queues_ongoing_group
-- The ongoing list filtered by group. Without it, a quiet group reads the whole history of
-- the time index. It costs about 1 % on each step of the lifecycle (RFC 0033).
CREATE INDEX consumer_queues_ongoing_group ON consumer_queues (consumer_group_name, consumer_assigned_queued_event, event_id)
WHERE
  consumer_confirmed_queued_event IS NOT NULL AND consumer_finalized_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL;
