-- event: trigger created
-- name: on_consumer_group_subscription_removed
CREATE TRIGGER on_consumer_group_subscription_removed
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'consumer group subscription removed')
  EXECUTE FUNCTION on_consumer_group_subscription_removed ();
