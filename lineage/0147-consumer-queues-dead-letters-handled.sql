-- event: index created
-- name: consumer_queues_dead_letters_handled
-- The handled dead letters of a group, oldest dead letter first (RFC 0029). Handled rows
-- only grow, so one index serves the handled filter: the group filter reads it in order, and
-- the other filters read it with a filter or a sort. More indexes would each cost a test of
-- their predicate on each change of a queue row.
CREATE INDEX consumer_queues_dead_letters_handled ON consumer_queues (consumer_group_name, consumer_dead_lettered_queued_event, event_id)
WHERE
  consumer_handled_queued_event IS NOT NULL;
