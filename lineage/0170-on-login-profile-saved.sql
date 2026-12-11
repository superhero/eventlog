-- event: function created
-- name: on_login_profile_saved
-- A save replaces the earlier profile of the login.
CREATE FUNCTION on_login_profile_saved ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO login_profiles AS saved (login, name, title, email)
    VALUES (NEW.event_body ->> 'login', NEW.event_body ->> 'name', NEW.event_body ->> 'title', NEW.event_body ->> 'email')
  ON CONFLICT (login)
    DO UPDATE SET
      name = EXCLUDED.name, title = EXCLUDED.title, email = EXCLUDED.email;
  RETURN NULL;
END;
$$;
