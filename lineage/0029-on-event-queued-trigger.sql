-- event: trigger created
-- name: on_event_queued
CREATE TRIGGER on_event_queued
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'event queued')
  EXECUTE FUNCTION on_event_queued ();
