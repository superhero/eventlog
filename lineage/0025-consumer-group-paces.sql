-- event: table created
-- name: consumer_group_paces
-- A paced group gets at most `pace_events` assignments in any `pace_seconds` (RFC 0035). The
-- row keeps the times of the group's last `pace_events` assignments, oldest first, so the
-- window check reads one row and needs no queue index. The times come from the event IDs of
-- "event queued" and "event assigned", so a replay gives the same times (ADR B02). A group
-- without a row is not paced.
CREATE TABLE consumer_group_paces
(
  consumer_group_name TEXT NOT NULL,
  pace_events INTEGER NOT NULL,
  pace_seconds INTEGER NOT NULL,
  pace_assigned TIMESTAMPTZ[] NOT NULL DEFAULT '{}',
  CONSTRAINT consumer_group_paces_consumer_group_name_not_empty CHECK (consumer_group_name <> ''),
  CONSTRAINT consumer_group_paces_pace_events_positive CHECK (pace_events > 0),
  CONSTRAINT consumer_group_paces_pace_seconds_positive CHECK (pace_seconds > 0),
  PRIMARY KEY (consumer_group_name)
);
