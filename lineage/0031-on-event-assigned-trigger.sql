-- event: trigger created
-- name: on_event_assigned
CREATE TRIGGER on_event_assigned
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'event assigned')
  EXECUTE FUNCTION on_event_assigned ();
