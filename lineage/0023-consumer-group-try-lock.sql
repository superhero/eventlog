-- event: function created
-- name: consumer_group_try_lock
-- The same lock, without a wait: false when another transaction holds it. A transaction that
-- holds the lock already gets it again (RFC 0027).
CREATE FUNCTION consumer_group_try_lock (group_name TEXT)
  RETURNS BOOLEAN
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('eventlog:consumer-group'), pg_catalog.hashtext(normalize_lowercased_text ($1)));
$$;
