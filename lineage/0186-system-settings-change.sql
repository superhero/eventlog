-- event: procedure created
-- name: system_settings_change
-- Appends a change of one setting (RFC 0058). The root is the key, which the body names. The
-- contract of each event fixes its key and, for a pg_cron job, the job, so the body of one event
-- cannot change another setting. log_insert_with_retry refuses the aggregate, so only this
-- procedure appends it. The build writes the list of the settings that the
-- database holds, from config.schema.json.
CREATE PROCEDURE system_settings_change (event TEXT, event_body JSONB, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  -- A database can still have the contract of a setting that is a build setting now. Nothing
  -- reads such a value, so the change is refused (RFC 0058).
  IF event_body ->> 'setting' <> ALL (runtime_setting_keys ()) THEN
    RAISE EXCEPTION '% is not a setting that the database holds', event_body ->> 'setting'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'A build setting changes only with the definitions: make upgrade.';
  END IF;
  CALL log_insert ('system setting', event_body ->> 'setting', event, '1.0', event_body, event_id);
END;
$$;
