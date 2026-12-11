-- event: trigger created
-- name: on_connection_registered
CREATE TRIGGER on_connection_registered
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system connection' AND NEW.event = 'connection registered')
  EXECUTE FUNCTION on_connection_registered ();
