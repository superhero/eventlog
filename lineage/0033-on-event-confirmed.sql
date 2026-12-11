-- event: trigger created
-- name: on_event_confirmed
CREATE TRIGGER on_event_confirmed
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'event confirmed')
  EXECUTE FUNCTION on_event_progressed ();
