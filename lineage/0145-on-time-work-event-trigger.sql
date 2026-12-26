-- event: trigger created
-- name: on_time_work_event
CREATE TRIGGER on_time_work_event
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event IN ('consumer group paced', 'consumer group unpaced', 'event expired', 'schedule registered', 'schedule removed', 'schedule run', 'dead letter handled', 'event recovered', 'consumer group limited', 'consumer group unlimited'))
  EXECUTE FUNCTION on_time_work_event ();
