-- event: trigger created
-- name: on_system_setting_changed
CREATE TRIGGER on_system_setting_changed
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system setting')
  EXECUTE FUNCTION on_system_setting_changed ();
