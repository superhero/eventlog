-- event: trigger created
-- name: consumer_group_routes_add_contract
CREATE TRIGGER consumer_group_routes_add_contract
  AFTER INSERT ON contract
  FOR EACH ROW
  EXECUTE FUNCTION consumer_group_routes_add_contract ();
