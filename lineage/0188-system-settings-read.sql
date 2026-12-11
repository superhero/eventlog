-- event: function created
-- name: system_settings_read
-- granted_to: writer_setting
-- The value of each setting that the database holds, so make config appends only the values
-- that differ (RFC 0058).
CREATE FUNCTION system_settings_read ()
  RETURNS TABLE
  (
    setting TEXT,
    value JSONB
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  AS $$
  SELECT
    s.setting,
    s.value
  FROM
    system_settings AS s
  ORDER BY
    s.setting;
$$;
