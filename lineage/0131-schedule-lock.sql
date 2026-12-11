-- event: procedure created
-- name: schedule_lock
-- Orders the events of one schedule (RFC 0035). Its events name no consumer group, so they
-- take no group lock. The append entry point takes this lock before a registration or a
-- removal gets its event ID, and the pacer before it reads the schedule for a run. So event ID
-- order is commit order within a schedule, and a replay applies a run before a later
-- registration or removal of its schedule (ADR B02). Held until commit.
CREATE PROCEDURE schedule_lock (schedule_name TEXT)
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM
    pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('eventlog:schedule'), pg_catalog.hashtext(normalize_lowercased_text (schedule_name)));
END;
$$;
