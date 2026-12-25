-- event: table created
-- name: schedules
-- A schedule publishes one stored event at a due time, and again after each interval (RFC
-- 0035). The row comes from the last "schedule registered" of its name. Its next due time is
-- the earliest time of its next run: the projection of "schedule run" moves it on by the
-- interval, from the run's due time, not from the time it ran. So missed runs all run, in
-- order. The foreign key holds one contract version (ADR D02): the version never changes, and
-- the contract cannot be removed while a schedule uses it.
CREATE TABLE schedules
(
  schedule_name TEXT NOT NULL,
  -- The "schedule registered" event, which each "schedule run" names.
  schedule_event_id NUMERIC NOT NULL,
  aggregate TEXT NOT NULL,
  root TEXT NOT NULL,
  event TEXT NOT NULL,
  version TEXT NOT NULL,
  event_body JSONB NOT NULL,
  schedule_next_due_at TIMESTAMPTZ NOT NULL,
  schedule_interval_seconds INTEGER NOT NULL,
  schedule_deadline_seconds INTEGER,
  CONSTRAINT schedules_schedule_name_not_empty CHECK (schedule_name <> ''),
  CONSTRAINT schedules_root_not_empty CHECK (root <> ''),
  CONSTRAINT schedules_schedule_interval_seconds_positive CHECK (schedule_interval_seconds > 0),
  CONSTRAINT schedules_schedule_deadline_seconds_positive CHECK (schedule_deadline_seconds > 0),
  CONSTRAINT schedules_schedule_event_id_unique UNIQUE (schedule_event_id),
  FOREIGN KEY (aggregate, event, version) REFERENCES contract,
  PRIMARY KEY (schedule_name)
);
