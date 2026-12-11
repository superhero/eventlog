-- consumers_is_online and the closed-connection check run as the owner, and read the start time
-- of the connections of other logins. pg_stat_activity hides it from a role without the
-- privileges of pg_read_all_stats, and every connection of another login then looks closed
-- (RFC 0024, RFC 0026). The owner does not get pg_read_all_stats, because each deriver has the
-- rights of the owner, and the role shows the query text of each session of the cluster. So
-- this function of the administrator returns only the process ID and the start time of the
-- connections to this database, and of the server processes without a database, which QA uses
-- as stand-in connections (RFC 0049). Only the owner can call it. The owner cannot create
-- objects in the schema, so it cannot change what the function finds. A NULL process ID
-- returns each connection.
CREATE SCHEMA log_administrator;

REVOKE ALL ON SCHEMA log_administrator FROM public;

GRANT USAGE ON SCHEMA log_administrator TO owner_log;

CREATE FUNCTION log_administrator.connection_starts (backend_pid INTEGER)
  RETURNS TABLE
  (
    pid INTEGER,
    backend_start TIMESTAMPTZ
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog,
  pg_temp
  AS $$
  SELECT
    a.pid,
    a.backend_start
  FROM
    pg_catalog.pg_stat_get_activity($1) AS a
WHERE
  a.datid IS NULL
  OR a.datid =
  (
    SELECT
      d.oid
    FROM
      pg_catalog.pg_database AS d
    WHERE
      d.datname = pg_catalog.current_database()
  );
$$;

REVOKE ALL ON FUNCTION log_administrator.connection_starts (INTEGER) FROM public;

GRANT EXECUTE ON FUNCTION log_administrator.connection_starts (INTEGER) TO owner_log;

-- The function sees the start time of other logins only if the administrator has the
-- privileges of pg_read_all_stats. The AWS documentation says that rds_superuser sees all
-- connections in pg_stat_activity, but no live instance confirmed this check on RDS yet.
DO $$
BEGIN
  IF NOT pg_catalog.pg_has_role(CURRENT_USER, 'pg_read_all_stats', 'USAGE') THEN
    RAISE EXCEPTION 'the setup administrator does not have the privileges of pg_read_all_stats'
      USING ERRCODE = 'insufficient_privilege', HINT = 'Run the setup as a role that is a member of pg_read_all_stats or pg_monitor, with INHERIT.';
  END IF;
END;
$$;
