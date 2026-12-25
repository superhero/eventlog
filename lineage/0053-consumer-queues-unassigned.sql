-- event: index created
-- name: consumer_queues_unassigned
-- The unassigned list, oldest publication first. Partial, so it holds only work that waits
-- for a consumer, and not expired work (RFC 0035). Event IDs come from a sequence, so their
-- order is the publication order.
CREATE INDEX consumer_queues_unassigned ON consumer_queues (event_id)
WHERE
  consumer_id IS NULL AND consumer_expired_queued_event IS NULL;
