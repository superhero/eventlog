-- event: trigger created
-- name: consumer_group_normalize
CREATE TRIGGER consumer_group_normalize
  BEFORE INSERT OR UPDATE ON consumer_groups
  FOR EACH ROW
  EXECUTE FUNCTION consumer_group_normalize ();
