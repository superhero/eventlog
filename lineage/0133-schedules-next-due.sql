-- event: index created
-- name: schedules_next_due
-- The pacer's next runs: a range on the due time finds the runs whose time has passed, the
-- earliest first (RFC 0035).
CREATE INDEX schedules_next_due ON schedules (schedule_next_due_at, schedule_name);
