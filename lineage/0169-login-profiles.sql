-- event: table created
-- name: login_profiles
-- The name, the title and the email of a login, for the Profile of the admin portal
-- (RFC 0051). The row of a login is its last "login profile saved" event. An empty text is
-- not set. A login that is dropped keeps its row, because the log keeps its events. Thus a
-- new login with the same name sees that profile until it saves its own.
CREATE TABLE login_profiles
(
  login TEXT NOT NULL,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  email TEXT NOT NULL,
  CONSTRAINT login_profiles_login_not_empty CHECK (LOGIN <> ''),
  PRIMARY KEY (LOGIN)
);
