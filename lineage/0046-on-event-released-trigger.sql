-- event: trigger created
-- name: on_event_released
CREATE TRIGGER on_event_released
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'event released')
  EXECUTE FUNCTION on_event_released ();
