-- event: function created
-- name: consumer_group_routes_add_subscription
-- Routes a new subscription to each registered contract that it matches. System aggregates
-- are never published, so they get no routes (RFC 0032, RFC 0038). The patterns are read
-- as stored lquery values (audit B3).
CREATE FUNCTION consumer_group_routes_add_subscription ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  aggregates lquery := NEW.aggregate_lquery;
  events lquery := NEW.event_lquery;
  versions lquery := NEW.version_lquery;
BEGIN
  INSERT INTO consumer_group_routes (aggregate, event, version, consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  SELECT
    contracts.aggregate,
    contracts.event,
    contracts.version,
    NEW.consumer_group_name,
    NEW.aggregate_pattern,
    NEW.event_pattern,
    NEW.version_pattern
  FROM
    contract AS contracts
  WHERE
    NOT aggregate_is_system (contracts.aggregate)
    AND event_path (contracts.aggregate) ~ aggregates
    AND event_path (contracts.event) ~ events
    AND contracts.version::ltree ~ versions;
  RETURN NULL;
END;
$$;
