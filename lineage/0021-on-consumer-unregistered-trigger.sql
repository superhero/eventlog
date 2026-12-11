-- event: trigger created
-- name: on_consumer_unregistered
CREATE TRIGGER on_consumer_unregistered
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'consumer unregistered')
  EXECUTE FUNCTION on_consumer_unregistered ();
