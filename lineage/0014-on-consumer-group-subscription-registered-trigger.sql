-- event: trigger created
-- name: on_consumer_group_subscription_registered
CREATE TRIGGER on_consumer_group_subscription_registered
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.event = 'consumer group subscription registered')
  EXECUTE FUNCTION on_consumer_group_subscription_registered ();
