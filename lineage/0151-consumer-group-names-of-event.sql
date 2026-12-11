-- event: function created
-- name: consumer_group_names_of_event
-- The consumer groups that subscribe to an event, in name order. Name order keeps the group
-- locks in one order across publications. A publish batch reads them once, because each
-- item has the same aggregate, event and version (RFC 0052).
CREATE FUNCTION consumer_group_names_of_event (aggregate TEXT, event TEXT, version TEXT)
  RETURNS TEXT[]
  LANGUAGE SQL
  STABLE PARALLEL SAFE
  AS $$
  SELECT
    COALESCE(pg_catalog.array_agg(matching.consumer_group_name ORDER BY matching.consumer_group_name), '{}')
  FROM
    list_consumer_groups_of_event ($1, $2, $3) AS matching;
$$;
