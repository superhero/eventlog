-- event: index created
-- name: consumer_queues_unconfirmed_event
-- consumer_queue_read_groups finds a consumer's unconfirmed groups for one event. The table
-- keeps its history, so the lookup must not read it (RFC 0036, M6).
CREATE INDEX consumer_queues_unconfirmed_event ON consumer_queues (event_id, consumer_id)
WHERE
  consumer_id IS NOT NULL AND consumer_confirmed_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL;
