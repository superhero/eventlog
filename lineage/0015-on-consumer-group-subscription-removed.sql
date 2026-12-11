-- event: function created
-- name: on_consumer_group_subscription_removed
-- The removal names the subscription as it was registered. Its routes go with it.
CREATE FUNCTION on_consumer_group_subscription_removed ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  DELETE FROM consumer_groups
  WHERE consumer_group_name = normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name')
    AND aggregate_pattern = consumer_group_pattern_normalize (NEW.event_body ->> 'aggregate')
    AND event_pattern = consumer_group_pattern_normalize (NEW.event_body ->> 'event')
    AND version_pattern = consumer_group_pattern_normalize (NEW.event_body ->> 'version');
  RETURN NULL;
END;
$$;
