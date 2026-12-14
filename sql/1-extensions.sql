-- JavaScript procedural language (V8 engine): lets us write functions and
-- triggers in JavaScript (LANGUAGE plv8).
CREATE EXTENSION plv8;

-- Only the owner writes plv8 code. A login with the language could run a plv8 DO block, and in
-- plv8 3.2.4 a plv8.prepare after a call of a SECURITY DEFINER plv8 routine stops the server
-- process (RFC 0059, plv8 issue 606). The routines of the system need no USAGE to run.
REVOKE USAGE ON
LANGUAGE plv8
FROM public;

GRANT USAGE ON
LANGUAGE plv8
TO owner_log;

-- Query statistics (calls, time, rows) per statement, to find slow queries.
-- Requires shared_preload_libraries = 'pg_stat_statements'.
CREATE EXTENSION pg_stat_statements;

-- Label paths and their patterns (lquery). Subscriptions match aggregates and events as
-- paths, with each space as a dot (ADR A11, RFC 0038).
CREATE EXTENSION ltree;

-- Runs jobs after the commit that schedules them, in this database only (ADR A12). Requires
-- shared_preload_libraries = 'pg_cron' and cron.database_name = this database.
CREATE EXTENSION pg_cron VERSION '1.6';

-- pg_cron runs each job as the role that scheduled it. The owner schedules the system jobs,
-- and reads and deletes the run records of its own jobs. The row security of pg_cron limits
-- both to the jobs of the owner (ADR A12).
REVOKE ALL ON SCHEMA cron FROM public;

GRANT USAGE ON SCHEMA cron TO owner_log;

GRANT DELETE ON cron.job_run_details TO owner_log;

-- A setting of the kind SCHEDULE changes the interval of a system job (RFC 0058). pg_cron does
-- not grant alter_job to public, and it lets a role that is not a superuser change only its own
-- jobs.
GRANT EXECUTE ON FUNCTION cron.alter_job (BIGINT, TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO owner_log;

-- Only the system calls the routines of the extensions (ADR C01). The subscriptions match
-- names with ltree, so the owner can call the routines of ltree (ADR A11).
REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM public;

DO $$
DECLARE
  ROUTINE REGPROCEDURE;
BEGIN
  FOR ROUTINE IN
    SELECT
      d.objid::REGPROCEDURE
    FROM
      pg_catalog.pg_depend AS d
      INNER JOIN pg_catalog.pg_extension AS e ON e.oid = d.refobjid
    WHERE
      d.classid = 'pg_catalog.pg_proc'::REGCLASS
      AND d.refclassid = 'pg_catalog.pg_extension'::REGCLASS
      AND d.deptype = 'e'
      AND e.extname = 'ltree'
  LOOP
    EXECUTE pg_catalog.format('GRANT EXECUTE ON ROUTINE %s TO owner_log', ROUTINE);
  END LOOP;
END;
$$;

-- On RDS, a GRANT or a REVOKE without the privilege for it gives only a warning. So the setup
-- stops here if the access is not as intended.
DO $$
BEGIN
  IF pg_catalog.has_language_privilege('public', 'plv8', 'USAGE') THEN
    RAISE EXCEPTION 'PUBLIC can use the language plv8'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT pg_catalog.has_language_privilege('owner_log', 'plv8', 'USAGE') THEN
    RAISE EXCEPTION 'owner_log cannot use the language plv8'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF pg_catalog.has_schema_privilege('public', 'cron', 'USAGE') THEN
    RAISE EXCEPTION 'PUBLIC can use the schema cron'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS
  (
    SELECT
    FROM
      pg_catalog.pg_proc AS p
    WHERE
      p.pronamespace = 'public'::REGNAMESPACE
      AND pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'PUBLIC can call a routine of an extension'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS
  (
    SELECT
    FROM
      pg_catalog.pg_depend AS d
      INNER JOIN pg_catalog.pg_extension AS e ON e.oid = d.refobjid
    WHERE
      d.classid = 'pg_catalog.pg_proc'::REGCLASS
      AND d.refclassid = 'pg_catalog.pg_extension'::REGCLASS
      AND d.deptype = 'e'
      AND e.extname = 'ltree'
      AND NOT pg_catalog.has_function_privilege('owner_log', d.objid, 'EXECUTE')
  )
    OR NOT pg_catalog.has_schema_privilege('owner_log', 'cron', 'USAGE')
    OR NOT pg_catalog.has_table_privilege('owner_log', 'cron.job_run_details', 'DELETE') THEN
    RAISE EXCEPTION 'owner_log cannot use ltree or the schema cron'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT pg_catalog.has_function_privilege('owner_log', 'cron.alter_job(BIGINT, TEXT, TEXT, TEXT, TEXT, BOOLEAN)', 'EXECUTE') THEN
    RAISE EXCEPTION 'owner_log cannot call cron.alter_job, which a setting of the kind SCHEDULE needs (RFC 0058)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;
