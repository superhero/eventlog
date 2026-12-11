-- event: index created
-- name: consumer_queues_dead_letters_group
-- The dead-letter list filtered by group (RFC 0033).
CREATE INDEX consumer_queues_dead_letters_group ON consumer_queues (consumer_group_name, consumer_dead_lettered_queued_event, event_id)
WHERE
  consumer_dead_lettered_queued_event IS NOT NULL AND consumer_handled_queued_event IS NULL;
