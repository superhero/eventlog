-- event: function created
-- name: consumer_group_routes_add_contract
-- Routes a new contract to each subscription that matches it, also one registered before
-- the contract existed. Each subscription pattern is tested here, once, and not at each
-- publication (RFC 0038, RFC 0039). The patterns are read as stored lquery values, so the
-- scan parses no pattern for each row (audit B3).
CREATE FUNCTION consumer_group_routes_add_contract ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  aggregate_path ltree := event_path (NEW.aggregate);
  event_label_path ltree := event_path (NEW.event);
  version_path ltree := NEW.version::ltree;
BEGIN
  IF aggregate_is_system (NEW.aggregate) THEN
    RETURN NULL;
  END IF;
  INSERT INTO consumer_group_routes (aggregate, event, version, consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  SELECT
    NEW.aggregate,
    NEW.event,
    NEW.version,
    subscriptions.consumer_group_name,
    subscriptions.aggregate_pattern,
    subscriptions.event_pattern,
    subscriptions.version_pattern
  FROM
    consumer_groups AS subscriptions
  WHERE
    aggregate_path ~ subscriptions.aggregate_lquery
    AND event_label_path ~ subscriptions.event_lquery
    AND version_path ~ subscriptions.version_lquery;
  RETURN NULL;
END;
$$;
