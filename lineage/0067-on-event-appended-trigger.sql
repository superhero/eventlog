-- event: trigger created
-- name: on_event_appended
CREATE TRIGGER on_event_appended
  BEFORE INSERT ON log
  FOR EACH ROW
  EXECUTE FUNCTION on_event_appended ();
