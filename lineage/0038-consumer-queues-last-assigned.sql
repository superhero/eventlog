-- event: index created
-- name: consumer_queues_last_assigned
-- The ranking reads the last assignment of each consumer from the end of this index.
CREATE INDEX consumer_queues_last_assigned ON consumer_queues (consumer_group_name, consumer_id, consumer_assigned_queued_event);
