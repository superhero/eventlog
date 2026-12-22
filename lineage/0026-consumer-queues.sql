-- event: table created
-- name: consumer_queues
CREATE TABLE consumer_queues
(
  consumer_group_name TEXT NOT NULL,
  event_id NUMERIC NOT NULL,
  -- Copied from the published event, so the ongoing list can be filtered by aggregate.
  aggregate TEXT NOT NULL,
  consumer_id NUMERIC,
  consumer_assigned_queued_event TIMESTAMPTZ,
  consumer_confirmed_queued_event TIMESTAMPTZ,
  consumer_finalized_queued_event TIMESTAMPTZ,
  -- Confirmed work that is not finalized when its connection closes (RFC 0029).
  consumer_dead_lettered_queued_event TIMESTAMPTZ,
  -- A dead letter that the group's service handled. It leaves the dead-letter list (RFC 0029).
  consumer_handled_queued_event TIMESTAMPTZ,
  -- From "event queued" (RFC 0035): the earliest time the work may be assigned, and the
  -- latest. SQL NULL means at once, and never late.
  consumer_due_queued_event TIMESTAMPTZ,
  consumer_deadline_queued_event TIMESTAMPTZ,
  -- Unassigned work whose deadline passed. It waits no more, so it leaves each waiting list.
  consumer_expired_queued_event TIMESTAMPTZ,
  -- How many times a closed connection gave this work back to the group (RFC 0057). The
  -- attempt number in a notification is this count plus 1.
  consumer_recoveries INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (event_id) REFERENCES log (event_id),
  PRIMARY KEY (consumer_group_name, event_id)
);
