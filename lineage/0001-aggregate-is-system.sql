-- event: function created
-- name: aggregate_is_system
-- System aggregates hold the system's own events. Publishers may append to them, but only
-- writers may append to domain aggregates. An aggregate is a system aggregate when its first
-- word is "system", so the domain model cannot use its names (RFC 0044).
CREATE FUNCTION aggregate_is_system (value TEXT)
  RETURNS BOOLEAN
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    pg_catalog.split_part(value, ' ', 1) = 'system'
$$;
