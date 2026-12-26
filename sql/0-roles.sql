CREATE ROLE deriver_log nologin;

CREATE ROLE indexer_log nologin;

CREATE ROLE limiter_consumer_group nologin;

CREATE ROLE pacer_consumer_group nologin;

CREATE ROLE publisher_log nologin;

CREATE ROLE reader_aggregate nologin;

CREATE ROLE reader_consumer_queue nologin;

CREATE ROLE reader_log nologin;

CREATE ROLE reader_statistics nologin;

CREATE ROLE reader_structure nologin;

CREATE ROLE scheduler_log nologin;

CREATE ROLE writer_log nologin;

CREATE ROLE writer_profile nologin;

CREATE ROLE writer_setting nologin;

-- The owner of each object of the system. A structure event runs its definition with the
-- rights of the owner, so the owner has no right outside this database: it is not a
-- superuser, and it has no CREATEROLE, no CREATEDB and no CREATE on the database (ADR B04,
-- RFC 0049). It can log in, because pg_cron runs each job as the role that scheduled it, and
-- a role without LOGIN cannot start a session. No client can log in as the owner. A
-- structure event can give the owner a password, because each role can change its own
-- password. So the owner has no connections, and its login expired. Only a role with
-- CREATEROLE can change these two attributes. The connection limit does not apply to the
-- background workers of pg_cron.
CREATE ROLE owner_log LOGIN CONNECTION LIMIT 0 VALID UNTIL '1970-01-01';

-- The administrator switches to the owner to create the objects (SET ROLE), but does not get
-- the rights of the owner by inheritance. In a DO block, because SQLFluff cannot parse the
-- grant options of PostgreSQL 16.
DO $$
BEGIN
  GRANT owner_log TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
END;
$$;

-- PostgreSQL 16 gives the creator of a role a membership in it, with the options of
-- createrole_self_grant. If these include INHERIT, the administrator has the rights of the
-- owner in each session, without SET ROLE. RFC 0049 does not permit this.
DO $$
BEGIN
  IF NOT
  (
    SELECT
      r.rolsuper
    FROM
      pg_catalog.pg_roles AS r
    WHERE
      r.rolname = CURRENT_USER
  ) AND pg_catalog.pg_has_role(CURRENT_USER, 'owner_log', 'USAGE') THEN
    RAISE EXCEPTION 'the setup administrator inherits the rights of owner_log'
      USING ERRCODE = 'insufficient_privilege', HINT = 'Remove INHERIT from createrole_self_grant, and run the setup again on a new database.';
  END IF;
END;
$$;
