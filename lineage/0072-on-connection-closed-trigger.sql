-- event: trigger created
-- name: on_connection_closed
CREATE TRIGGER on_connection_closed
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system connection' AND NEW.event = 'connection closed')
  EXECUTE FUNCTION on_connection_closed ();
