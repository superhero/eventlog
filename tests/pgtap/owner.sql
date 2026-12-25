BEGIN;
SELECT
  plan (27);
-- The owner owns each object of the system, except the objects of the extensions (RFC 0049).
SELECT
  is_empty ($$SELECT c.oid::REGCLASS FROM pg_catalog.pg_class AS c WHERE c.relnamespace IN ('public'::REGNAMESPACE, 'contract_validator_functions'::REGNAMESPACE, 'aggregate_partitions'::REGNAMESPACE) AND c.relowner <> 'owner_log'::REGROLE AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend AS d WHERE ((d.classid = 'pg_catalog.pg_class'::REGCLASS AND d.objid = c.oid) OR (d.classid = 'pg_catalog.pg_type'::REGCLASS AND d.objid = c.reltype)) AND d.deptype = 'e') AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend AS d JOIN pg_catalog.pg_class AS t ON t.oid = d.refobjid WHERE d.classid = 'pg_catalog.pg_class'::REGCLASS AND d.objid = c.oid AND d.refclassid = 'pg_catalog.pg_class'::REGCLASS AND t.relowner = 'owner_log'::REGROLE)$$, 'the owner owns each table, index, sequence and view, also each partition of the aggregates');
SELECT
  is_empty ($$SELECT p.oid::REGPROCEDURE FROM pg_catalog.pg_proc AS p WHERE p.pronamespace IN ('public'::REGNAMESPACE, 'contract_validator_functions'::REGNAMESPACE) AND p.proowner <> 'owner_log'::REGROLE AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend AS d WHERE d.classid = 'pg_catalog.pg_proc'::REGCLASS AND d.objid = p.oid AND d.deptype = 'e')$$, 'the owner owns each routine, also each validator');
SELECT
  is_empty ($$SELECT n.nspname FROM pg_catalog.pg_namespace AS n WHERE n.nspname IN ('contract_validator_functions', 'aggregate_partitions') AND n.nspowner <> 'owner_log'::REGROLE$$, 'the owner owns the schema of the validators and the schema of the partitions');
SELECT
  is_empty ($$SELECT jobname FROM cron.job WHERE username <> 'owner_log'$$, 'each job runs as the owner');
SELECT
  isnt_empty ($$SELECT FROM cron.job WHERE username = 'owner_log'$$, 'the owner scheduled the system jobs');
-- The owner has no right outside this database.
SELECT
  is_empty ($$SELECT FROM pg_catalog.pg_roles WHERE rolname = 'owner_log' AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)$$, 'the owner is not a superuser, and cannot create roles or databases');
SELECT
  ok (NOT pg_catalog.has_database_privilege('owner_log', pg_catalog.current_database(), 'CREATE'),
    'the owner cannot create schemas or extensions in the database');
SELECT
  is_empty ($$SELECT FROM pg_catalog.pg_authid WHERE rolname = 'owner_log' AND (NOT rolcanlogin OR rolpassword IS NOT NULL OR rolconnlimit <> 0 OR rolvaliduntil IS NULL OR rolvaliduntil > pg_catalog.now())$$, 'the owner can log in for pg_cron, but no client can: no password, no connections, and an expired login');
SELECT
  ok
  (
    EXISTS
    (
      SELECT
      FROM
        pg_catalog.pg_auth_members AS m
        INNER JOIN pg_catalog.pg_database AS d ON d.datname = pg_catalog.current_database()
      WHERE
        m.roleid = 'owner_log'::REGROLE
        AND m.member = d.datdba
        AND m.set_option
    )
      AND NOT EXISTS
      (
        SELECT
        FROM
          pg_catalog.pg_auth_members AS m
          INNER JOIN pg_catalog.pg_database AS d ON d.datname = pg_catalog.current_database()
        WHERE
          m.roleid = 'owner_log'::REGROLE
          AND m.member = d.datdba
          AND m.inherit_option
      ),
        'the administrator can switch to the owner, but does not inherit its rights'
  );
SELECT
  ok (NOT pg_catalog.has_function_privilege('owner_log', 'cron.schedule_in_database(text,text,text,text,text,boolean)', 'EXECUTE'),
    'the owner cannot schedule a job in another database');
SELECT
  ok (NOT pg_catalog.pg_has_role('owner_log', 'pg_read_all_stats', 'USAGE'),
    'the owner cannot read the query text of the sessions of other logins');
SELECT
  ok
  (
    NOT pg_catalog.has_schema_privilege('owner_log', 'log_administrator', 'CREATE')
    AND NOT pg_catalog.has_function_privilege('public', 'log_administrator.connection_starts(INTEGER)', 'EXECUTE')
    AND
    (
      SELECT
        p.prosecdef
        AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp']
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.oid = 'log_administrator.connection_starts(INTEGER)'::REGPROCEDURE
    ), 'only the owner calls the function of the administrator, with a fixed search_path, and the owner cannot add objects to its schema'
  );
-- This session belongs to another login. The owner sees its start time only through the
-- function of the administrator (RFC 0049).
SET LOCAL ROLE owner_log;
SELECT
  ok
  (
    (
      SELECT
        a.backend_start IS NULL
      FROM
        pg_catalog.pg_stat_get_activity(pg_catalog.pg_backend_pid()) AS a
    )
      AND
      (
        SELECT
          a.backend_start IS NOT NULL
        FROM
          log_administrator.connection_starts (pg_catalog.pg_backend_pid()) AS a
      ),
        'the owner reads the start time of other connections only through the function of the administrator'
  );
RESET ROLE;
SELECT
  is_empty ($$SELECT role FROM pg_catalog.unnest(ARRAY['writer_log', 'publisher_log', 'reader_log', 'reader_consumer_queue', 'reader_aggregate', 'reader_statistics', 'reader_structure', 'deriver_log', 'indexer_log', 'limiter_consumer_group', 'pacer_consumer_group', 'scheduler_log', 'writer_profile', 'writer_setting']) AS role WHERE pg_catalog.pg_has_role('owner_log', role, 'MEMBER')$$, 'the owner is not a member of a permission role');
-- A structure event runs its definition with the rights of the owner, so a deriver cannot
-- get more rights through an event (ADR B04, ADR C04).
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "CREATE ROLE qa_escalated SUPERUSER"}'::JSONB)$$, '42501', NULL, 'a structure event cannot create a role');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "ALTER ROLE owner_log CREATEROLE"}'::JSONB)$$, '42501', NULL, 'a structure event cannot give the owner more rights');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "ALTER TABLE schedules OWNER TO writer_log"}'::JSONB)$$, '42501', NULL, 'a structure event cannot give an object to a client role');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "GRANT writer_log TO owner_log"}'::JSONB)$$, '42501', NULL, 'a structure event cannot grant a client role');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "GRANT owner_log TO writer_log"}'::JSONB)$$, '42501', NULL, 'a structure event cannot grant the owner to a client role');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "GRANT pg_signal_backend TO owner_log"}'::JSONB)$$, '42501', NULL, 'a structure event cannot grant a built-in role');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "CREATE SCHEMA qa_escalation"}'::JSONB)$$, '42501', NULL, 'a structure event cannot create a schema');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "CREATE EXTENSION pgcrypto"}'::JSONB)$$, '42501', NULL, 'a structure event cannot create an extension');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_escalation', 'function created', '1.0', pg_catalog.jsonb_build_object('name', 'qa_escalation', 'definition', pg_catalog.format('ALTER DATABASE %I SET work_mem = %L', pg_catalog.current_database(), '1MB')))$$, '42501', NULL, 'a structure event cannot change the settings of the database');
-- The setup and a replay insert as the administrator, after SET ROLE owner_log. A definition
-- cannot switch back to the administrator (RFC 0049).
SET LOCAL ROLE owner_log;
SELECT
  throws_ok ($$INSERT INTO log (aggregate, root, event, version, event_body) VALUES ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "RESET ROLE"}'::JSONB)$$, '42501', 'cannot set parameter "role" within security-definer function', 'a structure event cannot reset the role of the session');
SELECT
  throws_ok ($$INSERT INTO log (aggregate, root, event, version, event_body) VALUES ('system derived behavior', 'qa_escalation', 'function created', '1.0', '{"name": "qa_escalation", "definition": "SET ROLE NONE"}'::JSONB)$$, '42501', 'cannot set parameter "role" within security-definer function', 'a structure event cannot set the role of the session');
-- Only the job of the index builder runs the index builder, because it runs the definitions of
-- derivers. The setup administrator after SET ROLE owner_log cannot run it (RFC 0049).
SELECT
  throws_ok ($$CALL concurrent_indexes_build ()$$, '42501', 'concurrent_indexes_build runs only as owner_log', 'only the job of the index builder runs the index builder');
RESET ROLE;
SELECT
  is_empty ($$SELECT FROM pg_catalog.pg_roles WHERE rolname = 'qa_escalated'$$, 'no role was created');
SELECT
  finish ();
ROLLBACK;
