-- event: trigger created
-- name: on_concurrent_index_succeeded
CREATE TRIGGER on_concurrent_index_succeeded
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system derived behavior' AND NEW.event = 'concurrent index succeeded')
  EXECUTE FUNCTION on_concurrent_index_succeeded ();
