-- event: function created
-- name: event_id_lower_bound
-- The lowest event ID of a time. An event ID is a UUIDv7, which starts with the milliseconds
-- since 1970, so "event_id >= event_id_lower_bound (t)" selects the events from t on, and the
-- primary key limits the scan to them (RFC 0051). The statistics read only recent events.
CREATE FUNCTION event_id_lower_bound (moment TIMESTAMPTZ)
  RETURNS UUID
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    (pg_catalog.substr(h.hex, 1, 8) || '-' || pg_catalog.substr(h.hex, 9, 4) || '-0000-0000-000000000000')::UUID
  FROM
  (
    SELECT
      pg_catalog.lpad(pg_catalog.to_hex(pg_catalog.floor(pg_catalog.date_part('epoch', $1) * 1000)::BIGINT), 12, '0')
  ) AS h (hex);
$$;
