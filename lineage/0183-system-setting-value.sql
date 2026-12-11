-- event: function created
-- name: system_setting_value
-- The value of one setting, for a routine that reads it in place of a constant (RFC 0058). A
-- missing row is an error of the build: the key is not in config.schema.json, which the lint
-- check qa/settings.js finds first. A projection never reads a setting: a replay of an event
-- can run after a later change of the setting. A value that a projection needs is read by the
-- append and stored in the event body (ADR B02, RFC 0058, review round 6).
CREATE FUNCTION system_setting_value (setting TEXT)
  RETURNS JSONB
  LANGUAGE plpgsql
  STABLE
  AS $$
DECLARE
  found JSONB;
BEGIN
  SELECT
    s.value INTO found
  FROM
    system_settings AS s
  WHERE
    s.setting = system_setting_value.setting;
  IF found IS NULL THEN
    RAISE EXCEPTION 'setting % has no value', system_setting_value.setting
      USING ERRCODE = 'undefined_object', HINT = 'Each key of config.schema.json of the kinds CALL, RUN and SCHEDULE gets its value at the setup.';
  END IF;
  RETURN found;
END;
$$;
