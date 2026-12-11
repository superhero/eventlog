BEGIN;
SELECT
  plan (14);
-- The profile of a login is its last "login profile saved" event (RFC 0051). Each call runs
-- as the login, because the entry point takes the login from the session user.
CREATE ROLE qa_profile_login NOLOGIN IN ROLE writer_profile;
CREATE ROLE qa_profile_other NOLOGIN IN ROLE writer_profile;
CREATE ROLE qa_profile_reader NOLOGIN IN ROLE reader_log;
GRANT reader_aggregate TO qa_profile_reader;
CREATE ROLE qa_profile_writer NOLOGIN IN ROLE writer_log;
CREATE ROLE qa_profile_none NOLOGIN;
-- Runs the statement as the role. Returns the SQLSTATE, or NULL if the call did not fail.
CREATE FUNCTION pg_temp.qa_as (role_name TEXT, statement TEXT)
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  state TEXT;
BEGIN
  EXECUTE pg_catalog.format('SET SESSION AUTHORIZATION %I', role_name);
  EXECUTE statement;
  RESET SESSION AUTHORIZATION;
  RETURN NULL;
EXCEPTION
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS state = returned_sqlstate;
    RETURN state;
END;
$$;
-- Reads the profile as the role, as "login|name|title|email".
CREATE FUNCTION pg_temp.qa_read_as (role_name TEXT)
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  found TEXT;
BEGIN
  EXECUTE pg_catalog.format('SET SESSION AUTHORIZATION %I', role_name);
  SELECT
    pg_catalog.concat_ws('|', p.login, p.name, p.title, p.email) INTO found
  FROM
    login_profiles_read () AS p;
  RESET SESSION AUTHORIZATION;
  RETURN found;
END;
$$;
SELECT
  IS (pg_temp.qa_as ('qa_profile_login', $$CALL login_profiles_save_with_retry (' Ada Lovelace ', 'Analyst', 'ada@example.com', NULL)$$), NULL, 'a login with writer_profile saves its profile');
SELECT
  IS (pg_temp.qa_read_as ('qa_profile_login'), 'qa_profile_login|Ada Lovelace|Analyst|ada@example.com', 'the profile has the login of the session and the trimmed texts');
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.count(*)::INTEGER
      FROM
        log
      WHERE
        aggregate = 'system login'
        AND event = 'login profile saved'
        AND root = 'qa_profile_login'
    ),
      1,
      'the event has the login as its root'
  );
SELECT
  IS (pg_temp.qa_as ('qa_profile_login', $$CALL login_profiles_save_with_retry ('Ada', '', '', NULL)$$), NULL, 'a save with empty texts is accepted');
SELECT
  IS (pg_temp.qa_read_as ('qa_profile_login'), 'qa_profile_login|Ada||', 'a later save replaces the profile');
SELECT
  IS (pg_temp.qa_read_as ('qa_profile_other'), NULL, 'a login reads only its own profile');
SELECT
  isnt (pg_temp.qa_as ('qa_profile_login', $$CALL login_profiles_save_with_retry ('Ada', '', 'not an email', NULL)$$), NULL, 'the contract refuses an email without @');
SELECT
  IS (pg_temp.qa_read_as ('qa_profile_login'), 'qa_profile_login|Ada||', 'a refused save changes nothing');
SELECT
  IS (pg_temp.qa_as ('qa_profile_writer', $$CALL log_insert_with_retry ('system login', 'qa_profile_login', 'login profile saved', '1.0', '{"login":"qa_profile_login","name":"x","title":"","email":""}'::JSONB, NULL)$$),
    '42501',
    'a writer cannot append a profile of another login');
SELECT
  IS (pg_temp.qa_as ('qa_profile_none', $$CALL login_profiles_save_with_retry ('x', '', '', NULL)$$),
    '42501',
    'a login without a permission role cannot save a profile');
SELECT
  IS (pg_temp.qa_as ('qa_profile_reader', $$CALL login_profiles_save_with_retry ('x', '', '', NULL)$$),
    '42501',
    'a reader cannot save a profile, because saving is the capability of writer_profile');
SELECT
  IS (pg_temp.qa_as ('qa_profile_reader', $$SELECT * FROM aggregate_read_roots (' System Login ')$$),
    '42501',
    'the roots read refuses the private profiles, also with another spelling');
SELECT
  IS (pg_temp.qa_as ('qa_profile_reader', $$SELECT * FROM aggregate_read_events ('system login', 'qa_profile_login')$$),
    '42501',
    'the timeline read refuses the private profiles');
SELECT
  results_eq ($$SELECT r.role, pg_catalog.has_function_privilege(r.role, 'login_profiles_save_with_retry(TEXT,TEXT,TEXT)', 'EXECUTE'), pg_catalog.has_function_privilege(r.role, 'login_profiles_read()', 'EXECUTE') FROM pg_catalog.unnest(ARRAY['reader_log', 'writer_log', 'writer_profile']) AS r (role)$$, $$VALUES ('reader_log', FALSE, FALSE), ('writer_log', FALSE, FALSE), ('writer_profile', TRUE, TRUE)$$, 'only writer_profile can save and read a profile');
SELECT
  finish ();
ROLLBACK;
