-- event: trigger created
-- name: consumer_groups_routes_lock
CREATE TRIGGER consumer_groups_routes_lock
  BEFORE INSERT OR DELETE ON consumer_groups
  FOR EACH ROW
  EXECUTE FUNCTION consumer_group_routes_lock ();
