-- event: procedure created
-- name: login_profiles_save
-- The login is the session user, so a login saves only its own profile. The root is the
-- login. log_insert_with_retry refuses the aggregate, so only this procedure appends it.
CREATE PROCEDURE login_profiles_save (name TEXT, title TEXT, email TEXT, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  CALL log_insert ('system login', SESSION_USER, 'login profile saved', '1.0', pg_catalog.jsonb_build_object('login', SESSION_USER, 'name', pg_catalog.btrim(name), 'title', pg_catalog.btrim(title), 'email', pg_catalog.btrim(email)), event_id);
END;
$$;
