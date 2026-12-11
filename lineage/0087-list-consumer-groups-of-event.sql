-- event: function created
-- name: list_consumer_groups_of_event
-- One index lookup: the routes were resolved at registration (RFC 0038).
CREATE FUNCTION list_consumer_groups_of_event (aggregate TEXT, event TEXT, version TEXT)
  RETURNS TABLE
  (
    consumer_group_name TEXT
  )
  LANGUAGE SQL
  STABLE PARALLEL SAFE
  AS $$
  SELECT DISTINCT
    routes.consumer_group_name
  FROM
    consumer_group_routes AS routes
  WHERE
    routes.aggregate = $1
    AND routes.event = $2
    AND routes.version = $3;
$$;
