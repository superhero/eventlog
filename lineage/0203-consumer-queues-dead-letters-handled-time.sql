-- event: index created
-- name: consumer_queues_dead_letters_handled_time
-- The handled dead letters of all groups, oldest dead letter first (RFC 0053). The group is the
-- last key, because one event can be a dead letter in many groups, and the order must stay the
-- same. Only a handled dead letter is in it, so the other changes of a queue row do not write it.
CREATE INDEX consumer_queues_dead_letters_handled_time ON consumer_queues (consumer_dead_lettered_queued_event, event_id, consumer_group_name)
WHERE
  consumer_handled_queued_event IS NOT NULL;
