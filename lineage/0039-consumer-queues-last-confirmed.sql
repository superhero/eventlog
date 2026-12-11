-- event: index created
-- name: consumer_queues_last_confirmed
-- The ranking reads the last confirmation of each consumer from the end of this index.
CREATE INDEX consumer_queues_last_confirmed ON consumer_queues (consumer_group_name, consumer_id, consumer_confirmed_queued_event);
