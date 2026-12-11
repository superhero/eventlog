-- event: trigger created
-- name: contract_routes_lock
CREATE TRIGGER contract_routes_lock
  BEFORE INSERT OR DELETE ON contract
  FOR EACH ROW
  EXECUTE FUNCTION consumer_group_routes_lock ();
