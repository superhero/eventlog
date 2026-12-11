-- event: function created
-- name: consumer_group_routes_lock
-- Each change of subscriptions or contracts locks the change row before it reads the other
-- side. Without it, a subscription and a contract registered at once miss each other, and
-- the routes differ from what a replay builds (ADR B02, RFC 0038). Registrations are rare,
-- so one row for all is enough.
CREATE FUNCTION consumer_group_routes_lock ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO consumer_group_routes_changes AS changes (routes_row, routes_change_count)
    VALUES (TRUE, 1)
  ON CONFLICT (routes_row)
    DO UPDATE SET
      routes_change_count = changes.routes_change_count + 1;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
