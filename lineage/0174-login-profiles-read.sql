-- event: function created
-- name: login_profiles_read
-- granted_to: writer_profile
-- The profile of the session user, for the Profile of the admin portal (RFC 0051). No row:
-- the login has not saved a profile.
CREATE FUNCTION login_profiles_read ()
  RETURNS TABLE
  (
    LOGIN TEXT,
    name TEXT,
    title TEXT,
    email TEXT
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  AS $$
  SELECT
    p.login,
    p.name,
    p.title,
    p.email
  FROM
    login_profiles AS p
  WHERE
    p.login = SESSION_USER;
$$;
