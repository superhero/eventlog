-- event: trigger created
-- name: on_login_profile_saved
CREATE TRIGGER on_login_profile_saved
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system login' AND NEW.event = 'login profile saved')
  EXECUTE FUNCTION on_login_profile_saved ();
