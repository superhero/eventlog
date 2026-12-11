-- event: trigger created
-- name: consumer_group_routes_add_subscription
CREATE TRIGGER consumer_group_routes_add_subscription
  AFTER INSERT ON consumer_groups
  FOR EACH ROW
  EXECUTE FUNCTION consumer_group_routes_add_subscription ();
