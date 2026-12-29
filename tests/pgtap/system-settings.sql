BEGIN;
SELECT
  plan (21);
-- RFC 0058: the settings that the database holds are events of the aggregate "system setting",
-- one contract for each key. The setup appends the value of each key, and make config appends a
-- change through system_settings_change_with_retry, which needs writer_setting.
CREATE ROLE qa_setting_writer NOLOGIN IN ROLE writer_setting;
CREATE ROLE qa_setting_log_writer NOLOGIN IN ROLE writer_log;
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
SELECT
  results_eq ($$SELECT setting FROM system_settings ORDER BY setting$$, $$VALUES ('connection_watcher.interval_ms'::TEXT), ('index_builder.interval_seconds')$$, 'the setup gives each setting of the kinds CALL, RUN and SCHEDULE its value');
SELECT
  results_eq ($$SELECT event FROM contract WHERE aggregate = 'system setting' ORDER BY event$$, $$VALUES ('connection watcher interval changed'::TEXT), ('index builder interval changed')$$, 'each setting has a contract of its own');
SELECT
  is_empty ($$SELECT s.setting FROM system_settings AS s JOIN log AS e ON e.event_id = s.event_id WHERE e.aggregate <> 'system setting' OR e.root <> s.setting OR e.event_body -> 'value' <> s.value$$, 'the row of each setting is the value of its last event, which has the key as its root');
SELECT
  results_eq ($$SELECT system_setting_value ('connection_watcher.interval_ms')$$, $$SELECT value FROM system_settings WHERE setting = 'connection_watcher.interval_ms'$$, 'system_setting_value reads the value of a setting');
SELECT
  throws_ok ($$SELECT system_setting_value ('pacer.unknown')$$, '42704', NULL, 'a setting without a value is an error, not a silent default');
SELECT
  IS (pg_temp.qa_as ('qa_setting_writer', $$CALL system_settings_change_with_retry ('connection watcher interval changed', '{"setting":"connection_watcher.interval_ms","value":2000}'::JSONB, NULL)$$), NULL, 'a login with writer_setting changes a setting');
SELECT
  IS ((system_setting_value ('connection_watcher.interval_ms'))::INTEGER, 2000, 'the change replaces the value of the setting');
SELECT
  isnt (pg_temp.qa_as ('qa_setting_writer', $$CALL system_settings_change_with_retry ('connection watcher interval changed', '{"setting":"connection_watcher.interval_ms","value":60000}'::JSONB, NULL)$$), NULL, 'the contract refuses a value outside the range of the key');
SELECT
  isnt (pg_temp.qa_as ('qa_setting_writer', $$CALL system_settings_change_with_retry ('connection watcher interval changed', '{"setting":"connection_watcher.interval_ms","value":"2 seconds"}'::JSONB, NULL)$$), NULL, 'the contract refuses a value of another type');
SELECT
  isnt (pg_temp.qa_as ('qa_setting_writer', $$CALL system_settings_change_with_retry ('connection watcher interval changed', '{"setting":"index_builder.interval_seconds","value":30}'::JSONB, NULL)$$), NULL, 'the event of one key cannot change another key');
SELECT
  isnt (pg_temp.qa_as ('qa_setting_writer', $$CALL system_settings_change_with_retry ('index builder interval changed', '{"setting":"index_builder.interval_seconds","value":20,"job":"pacer"}'::JSONB, NULL)$$), NULL, 'the event of a schedule key cannot name another job');
SELECT
  IS (pg_temp.qa_as ('qa_setting_writer', $$CALL system_settings_change_with_retry ('index builder interval changed', '{"setting":"index_builder.interval_seconds","value":20,"job":"index builder"}'::JSONB, NULL)$$), NULL, 'a login with writer_setting changes the interval of the index builder');
SELECT
  results_eq ($$SELECT schedule FROM cron.job WHERE jobname = 'index builder'$$, $$VALUES ('20 seconds'::TEXT)$$, 'the projection reschedules the job of a schedule key');
-- recovery.default_mode was a runtime setting before 2026-12-25. A database of that time keeps the
-- contract of its event, but nothing reads the value, so a change is refused (RFC 0058).
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"system setting","event":"recovery default mode changed","schema":{"type":"object"}}'::JSONB);
SELECT
  IS (pg_temp.qa_as ('qa_setting_writer', $$CALL system_settings_change_with_retry ('recovery default mode changed', '{"setting":"recovery.default_mode","value":"DLQ_RECOVERY"}'::JSONB, NULL)$$),
    '22023',
    'a key that is a build setting now is refused, also with the contract of its event');
SELECT
  is_empty ($$SELECT FROM log WHERE aggregate = 'system setting' AND root LIKE 'recovery.%'$$, 'a refused change stores no event');
-- The index builder has no subscription. It has ACK_RECOVERY with no limit, and no setting changes
-- it (RFC 0031, review round 7). Another group with no match gets the build settings.
SELECT
  results_eq ($$SELECT r.recovery_mode, r.recovery_limit FROM consumer_group_recovery ('index builder', '528914269453437118709760'::NUMERIC) AS r$$, $$VALUES ('ACK_RECOVERY'::TEXT, NULL::INTEGER)$$, 'the index builder has its own recovery, with no limit');
SELECT
  results_eq ($$SELECT r.recovery_mode, r.recovery_limit FROM consumer_group_recovery ('qa-setting-no-match', '528914269453437118709760'::NUMERIC) AS r$$, $$VALUES ('ACK_RECOVERY'::TEXT, 3)$$, 'a group with no matching subscription gets the default mode and limit of the build');
-- The append writes the defaults into the body, so the projection reads only the body, and a
-- replay gives the subscription the values of its registration (ADR B02, RFC 0058, review
-- round 6).
CALL log_insert_with_retry ('system consumer coordination', 'qa-setting-group', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-setting-group","aggregate":"qa-setting","event":"created","version":"1.0"}'::JSONB, NULL);
SELECT
  results_eq ($$SELECT event_body ->> 'recovery_mode', (event_body -> 'recovery_limit')::INTEGER FROM log WHERE aggregate = 'system consumer coordination' AND root = 'qa-setting-group' AND event = 'consumer group subscription registered'$$, $$VALUES ('ACK_RECOVERY'::TEXT, 3)$$, 'a registration without a mode stores the default mode and limit of the build in its event body');
SELECT
  results_eq ($$SELECT recovery_mode, recovery_limit FROM consumer_groups WHERE consumer_group_name = 'qa-setting-group'$$, $$VALUES ('ACK_RECOVERY'::TEXT, 3)$$, 'a new subscription without a mode gets the default mode and limit of the build');
SELECT
  IS (pg_temp.qa_as ('qa_setting_log_writer', $$CALL log_insert_with_retry ('system setting', 'connection_watcher.interval_ms', 'connection watcher interval changed', '1.0', '{"setting":"connection_watcher.interval_ms","value":3000}'::JSONB, NULL)$$),
    '42501',
    'a writer cannot append a setting through log_insert_with_retry');
SELECT
  results_eq ($$SELECT r.role, pg_catalog.has_function_privilege(r.role, 'system_settings_change_with_retry(TEXT,JSONB)', 'EXECUTE'), pg_catalog.has_function_privilege(r.role, 'system_settings_read()', 'EXECUTE'), pg_catalog.has_function_privilege(r.role, 'system_setting_value(TEXT)', 'EXECUTE') FROM pg_catalog.unnest(ARRAY['public', 'reader_log', 'writer_log', 'writer_setting']) AS r (role)$$, $$VALUES ('public', FALSE, FALSE, FALSE), ('reader_log', FALSE, FALSE, FALSE), ('writer_log', FALSE, FALSE, FALSE), ('writer_setting', TRUE, TRUE, FALSE)$$, 'only writer_setting can change and read the settings, and no client role reads one setting directly');
SELECT
  finish ();
ROLLBACK;
