-- event: function created
-- name: consumer_group_normalize
CREATE FUNCTION consumer_group_normalize ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  -- Routes are added only when a subscription is inserted (RFC 0038).
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'subscriptions cannot be updated'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'Remove the subscription and register it again.';
  END IF;
  NEW.consumer_group_name := normalize_lowercased_text (NEW.consumer_group_name);
  NEW.aggregate_pattern := consumer_group_pattern_normalize (NEW.aggregate_pattern);
  NEW.event_pattern := consumer_group_pattern_normalize (NEW.event_pattern);
  NEW.version_pattern := consumer_group_pattern_normalize (NEW.version_pattern);
  RETURN NEW;
END;
$$;
