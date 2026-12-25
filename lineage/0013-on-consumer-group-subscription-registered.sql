-- event: function created
-- name: on_consumer_group_subscription_registered
-- The append gives a subscription without a recovery mode or limit the build settings
-- recovery.default_mode and recovery.default_limit in its body (RFC 0057, RFC 0058). The
-- projection reads only the body, so a replay gives each subscription the values of its
-- registration (ADR B02). A body without the two fields, which only a direct insert of a test
-- gives, gets the same build settings. They are part of this definition, which is an event too,
-- so a replay gives the same values. The contract accepts each JSON integer, also 2.0, so the
-- limit is cast from the JSON number, not from its text.
CREATE FUNCTION on_consumer_group_subscription_registered ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern, recovery_mode, recovery_limit)
    VALUES (NEW.event_body ->> 'consumer_group_name', NEW.event_body ->> 'aggregate', NEW.event_body ->> 'event', NEW.event_body ->> 'version', COALESCE(NEW.event_body ->> 'recovery_mode', build_setting ('recovery.default_mode')), COALESCE((NEW.event_body -> 'recovery_limit')::INTEGER, build_setting ('recovery.default_limit')));
  RETURN NULL;
END;
$$;
