-- event: procedure created
-- name: consumer_group_lock
-- Orders the events of one consumer group, and serializes consumer selection in that group.
-- Unrelated groups do not wait for each other (RFC 0019). Held until commit.
CREATE PROCEDURE consumer_group_lock (group_name TEXT)
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM
    pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('eventlog:consumer-group'), pg_catalog.hashtext(normalize_lowercased_text (group_name)));
END;
$$;
