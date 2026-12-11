-- event: function created
-- name: on_system_setting_changed
-- A change replaces the earlier value of the setting (RFC 0058). A setting of the kind SCHEDULE
-- has the name of its pg_cron job in the body, and the contract of its event fixes that name,
-- so the projection reschedules the job of the owner with the new interval in seconds. The
-- contract gives the value as an integer, so pg_cron never gets a text that a client wrote (RFC
-- 0057, review R2). A replay reschedules it too, so its jobs match the source (ADR A12).
CREATE FUNCTION on_system_setting_changed ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO system_settings AS changed (setting, value, event_id)
    VALUES (NEW.event_body ->> 'setting', NEW.event_body -> 'value', NEW.event_id)
  ON CONFLICT (setting)
    DO UPDATE SET
      value = EXCLUDED.value, event_id = EXCLUDED.event_id;
  IF NEW.event_body ? 'job' THEN
    PERFORM
      cron.alter_job (job_id => j.jobid, schedule => pg_catalog.format('%s seconds', (NEW.event_body -> 'value')::INTEGER))
    FROM
      cron.job AS j
    WHERE
      j.jobname = NEW.event_body ->> 'job'
      AND j.username = CURRENT_USER;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'setting % names the job %, which does not exist', NEW.event_body ->> 'setting', NEW.event_body ->> 'job'
        USING ERRCODE = 'undefined_object';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
