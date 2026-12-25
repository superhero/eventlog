BEGIN;
SELECT
  plan (29);
-- The logins of the feature, each with only its permission roles. SET LOCAL ROLE gives a login's
-- rights, as a connection of that login has them.
CREATE ROLE acl_none LOGIN;
CREATE ROLE acl_writer LOGIN IN ROLE writer_log;
CREATE ROLE acl_publisher LOGIN IN ROLE publisher_log;
CREATE ROLE acl_reader LOGIN IN ROLE reader_log;
CREATE ROLE acl_combined LOGIN;
GRANT writer_log TO acl_combined;
GRANT publisher_log TO acl_combined;
GRANT reader_log TO acl_combined;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa acl","event":"created","schema":{"type":"integer"}}'::JSONB);
-- The application routines that each login can execute: all routines of the system schemas,
-- except the routines of extensions.
CREATE FUNCTION pg_temp.qa_executable (LOGIN TEXT)
  RETURNS TEXT[]
  LANGUAGE sql
  AS $$
  SELECT
    COALESCE(pg_catalog.array_agg(DISTINCT p.proname::TEXT ORDER BY p.proname::TEXT), '{}')
  FROM
    pg_catalog.pg_proc AS p
    INNER JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE
    n.nspname IN ('public', 'contract_validator_functions', 'log_administrator')
    AND NOT EXISTS
    (
      SELECT
      FROM
        pg_catalog.pg_depend AS d
      WHERE
        d.classid = 'pg_catalog.pg_proc'::REGCLASS
        AND d.objid = p.oid
        AND d.deptype = 'e'
    )
      AND pg_catalog.has_function_privilege($1, p.oid, 'EXECUTE');
$$;
-- A user without a permission role
SET LOCAL ROLE acl_none;
SELECT
  throws_ok ($$CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa acl","event":"amended","schema":{"type":"integer"}}'::JSONB, NULL)$$, '42501', NULL, 'a user without a role cannot register a contract');
SELECT
  throws_ok ($$CALL log_insert_with_retry('qa acl', '123', 'created', '1.0', '123'::JSONB, NULL)$$, '42501', NULL, 'a user without a role cannot append');
SELECT
  throws_ok ($$CALL log_insert_and_queue_with_retry('qa acl', '123', 'created', '1.0', '123'::JSONB, NULL)$$, '42501', NULL, 'a user without a role cannot publish');
SELECT
  throws_ok ($$SELECT * FROM event_read('1000000000000')$$, '42501', NULL, 'a user without a role cannot read');
RESET ROLE;
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.count(*) FROM contract WHERE aggregate = 'qa acl'), (SELECT pg_catalog.count(*) FROM log WHERE aggregate = 'qa acl' OR event_body ->> 'aggregate' = 'qa acl')$$, $$VALUES (1::BIGINT, 1::BIGINT)$$, 'the denied calls add no contract row and no event row');
-- A user with all three roles
SET LOCAL ROLE acl_combined;
SELECT
  lives_ok ($$
    DO $do$
    DECLARE
      appended NUMERIC;
    BEGIN
      CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa acl","event":"amended","schema":{"type":"string"}}'::JSONB, appended);
      PERFORM pg_catalog.set_config('qa.registered', appended::TEXT, TRUE);
      CALL log_insert_with_retry('qa acl', '123', 'amended', '1.0', '"changed"'::JSONB, appended);
      PERFORM pg_catalog.set_config('qa.appended', appended::TEXT, TRUE);
      CALL log_insert_and_queue_with_retry('qa acl', '123', 'amended', '1.0', '"published"'::JSONB, appended);
      PERFORM pg_catalog.set_config('qa.published', appended::TEXT, TRUE);
    END;
    $do$ $$, 'a user with the three roles registers, appends and publishes');
SELECT
  results_eq ($$SELECT event_body ->> 'version' FROM event_read(pg_catalog.current_setting('qa.registered')::NUMERIC)$$, ARRAY['1.0'], 'the user reads the registration with its allocated version');
SELECT
  results_eq ($$SELECT event_body FROM event_read(pg_catalog.current_setting('qa.appended')::NUMERIC) UNION ALL SELECT event_body FROM event_read(pg_catalog.current_setting('qa.published')::NUMERIC)$$, ARRAY['"changed"'::JSONB, '"published"'::JSONB], 'the user reads the appended and the published event');
RESET ROLE;
SELECT
  ok (pg_catalog.current_setting('qa.registered') ~ '^[1-9][0-9]*$'
    AND pg_catalog.current_setting('qa.appended') ~ '^[1-9][0-9]*$'
    AND pg_catalog.current_setting('qa.published') ~ '^[1-9][0-9]*$',
    'each call returns an event ID in its one text form');
SELECT
  ok
  (
    NOT EXISTS
    (
      SELECT
      FROM
        information_schema.role_routine_grants
      WHERE
        grantee = 'acl_combined'
    )
      AND NOT EXISTS
      (
        SELECT
        FROM
          information_schema.role_table_grants
        WHERE
          grantee = 'acl_combined'
      ), 'acl_combined has no direct grant'
  );
-- No direct access to the tables
SELECT
  results_eq ($$
    SELECT
      u.login || ' ' || c.relname || ' ' || p.privilege
    FROM
      pg_catalog.unnest(ARRAY['acl_none', 'acl_writer', 'acl_publisher', 'acl_reader', 'acl_combined']) AS u (login)
      CROSS JOIN pg_catalog.pg_class AS c
      CROSS JOIN pg_catalog.unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p (privilege)
    WHERE
      c.relnamespace = 'public'::REGNAMESPACE
      AND c.relkind IN ('r', 'p', 'v', 'm')
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend AS d WHERE d.classid = 'pg_catalog.pg_class'::REGCLASS AND d.objid = c.oid AND d.deptype = 'e')
      AND (pg_catalog.has_table_privilege(u.login, c.oid, p.privilege)
        OR (p.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') AND pg_catalog.has_any_column_privilege(u.login, c.oid, p.privilege)))
    $$, ARRAY[]::TEXT[], 'no login has a privilege on a table of the system');
SET LOCAL ROLE acl_combined;
SELECT
  throws_ok ($$SELECT pg_catalog.count(*) FROM log$$, '42501', NULL, 'a SELECT from log is denied');
SELECT
  throws_ok ($$INSERT INTO log (aggregate, root, event, version, event_body) VALUES ('qa acl', '1', 'created', '1.0', '1')$$, '42501', NULL, 'an INSERT into log is denied');
SELECT
  throws_ok ($$UPDATE contract SET schema = '{}' WHERE aggregate = 'qa acl'$$, '42501', NULL, 'an UPDATE of contract is denied');
SELECT
  throws_ok ($$DELETE FROM consumer_queues$$, '42501', NULL, 'a DELETE from consumer_queues is denied');
SELECT
  throws_ok ($$TRUNCATE consumers$$, '42501', NULL, 'a TRUNCATE of consumers is denied');
RESET ROLE;
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM log WHERE aggregate = 'qa acl'$$, ARRAY[2::BIGINT], 'the denied operations change no row');
-- The routines of each login
SELECT
  IS (pg_temp.qa_executable ('acl_none'),
    '{}'::TEXT[],
    'acl_none can execute no application routine');
SELECT
  IS (pg_temp.qa_executable ('acl_writer'),
    ARRAY['connections_current', 'connections_identify', 'consumer_queue_read_groups', 'consumers_confirm_with_retry', 'consumers_finalize_with_retry', 'consumers_handle_dead_letter_with_retry', 'consumers_register_with_retry', 'consumers_unregister_other_with_retry', 'consumers_unregister_with_retry', 'log_insert_batch_with_retry', 'log_insert_with_retry'],
    'acl_writer can execute only the routines of writer_log');
SELECT
  IS (pg_temp.qa_executable ('acl_publisher'),
    ARRAY['connections_current', 'connections_identify', 'consumer_queue_read_groups', 'consumers_confirm_with_retry', 'consumers_finalize_with_retry', 'consumers_handle_dead_letter_with_retry', 'consumers_register_with_retry', 'consumers_unregister_other_with_retry', 'consumers_unregister_with_retry', 'log_insert_and_queue_batch_with_retry', 'log_insert_and_queue_due_batch_with_retry', 'log_insert_and_queue_due_with_retry', 'log_insert_and_queue_with_retry', 'log_insert_batch_with_retry', 'log_insert_with_retry'],
    'acl_publisher can execute only the routines of publisher_log');
SELECT
  IS (pg_temp.qa_executable ('acl_reader'),
    ARRAY['connections_current', 'event_read'],
    'acl_reader can execute only the routines of reader_log');
SELECT
  IS (pg_temp.qa_executable ('acl_combined'),
    ARRAY['connections_current', 'connections_identify', 'consumer_queue_read_groups', 'consumers_confirm_with_retry', 'consumers_finalize_with_retry', 'consumers_handle_dead_letter_with_retry', 'consumers_register_with_retry', 'consumers_unregister_other_with_retry', 'consumers_unregister_with_retry', 'event_read', 'log_insert_and_queue_batch_with_retry', 'log_insert_and_queue_due_batch_with_retry', 'log_insert_and_queue_due_with_retry', 'log_insert_and_queue_with_retry', 'log_insert_batch_with_retry', 'log_insert_with_retry'],
    'acl_combined can execute the routines of its three roles');
-- No login writes plv8 code. In plv8 3.2.4 a plv8.prepare after a call of a SECURITY DEFINER
-- plv8 routine, in one DO block, stops the server process (RFC 0059).
SELECT
  ok (NOT pg_catalog.has_language_privilege('acl_combined', 'plv8', 'USAGE'),
    'a login with all roles cannot use the language plv8');
SET LOCAL ROLE acl_writer;
SELECT
  throws_ok ($$DO $do$ plv8.execute('CALL connections_identify (NULL)'); plv8.prepare('SELECT 1').free(); $do$ LANGUAGE plv8$$, '42501', NULL, 'a writer cannot run a plv8 DO block');
RESET ROLE;
-- A revocation
REVOKE publisher_log FROM acl_combined;
SET LOCAL ROLE acl_combined;
SELECT
  throws_ok ($$CALL log_insert_and_queue_with_retry('qa acl', '123', 'amended', '1.0', '"again"'::JSONB, NULL)$$, '42501', NULL, 'after the revocation of publisher_log, the user cannot publish');
SELECT
  lives_ok ($$CALL log_insert_with_retry('qa acl', '123', 'amended', '1.0', '"again"'::JSONB, NULL)$$, 'the user can still append');
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM event_read(pg_catalog.current_setting('qa.appended')::NUMERIC)$$, ARRAY[1::BIGINT], 'the user can still read');
RESET ROLE;
REVOKE writer_log FROM acl_combined;
REVOKE reader_log FROM acl_combined;
SELECT
  IS (pg_temp.qa_executable ('acl_combined'),
    '{}'::TEXT[],
    'after the revocation of all roles, the user can execute no application routine');
SET LOCAL ROLE acl_combined;
SELECT
  throws_ok ($$SELECT pg_catalog.count(*) FROM contract$$, '42501', NULL, 'the user still cannot read a table directly');
RESET ROLE;
SELECT
  finish ();
ROLLBACK;
