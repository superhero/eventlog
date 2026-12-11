-- event: trigger created
-- name: on_event_dead_lettered
CREATE TRIGGER on_event_dead_lettered
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'event dead-lettered')
  EXECUTE FUNCTION on_event_dead_lettered ();
