-- event: trigger created
-- name: on_event_finalized
CREATE TRIGGER on_event_finalized
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'event finalized')
  EXECUTE FUNCTION on_event_progressed ();
