BEGIN;
SELECT
  plan (18);
SELECT
  results_eq ($$SELECT COUNT(*) FROM contract WHERE aggregate = 'system derived behavior'$$, ARRAY[16]::BIGINT[], 'derived behavior has a contract for each event');
SELECT
  results_eq ($$SELECT event, event_body ->> 'name' FROM log WHERE aggregate = 'system derived behavior' ORDER BY event_id LIMIT 2$$, $$VALUES ('function created', 'aggregate_is_system'), ('procedure created', 'contract_reject_supplied_version')$$, 'the lineage starts with the append path, after the kernel, which validates its events');
CREATE ROLE qa_derived_grantee NOLOGIN;
CALL log_insert ('system derived behavior', 'qa_derived', 'table created', '1.0', '{"name":"qa_derived","definition":"CREATE TABLE qa_derived (n INTEGER)"}'::JSONB);
SELECT
  has_table ('qa_derived', 'a table created event creates the table');
CALL log_insert ('system derived behavior', 'qa_derived_n', 'index created', '1.0', '{"name":"qa_derived_n","definition":"CREATE INDEX qa_derived_n ON qa_derived (n)"}'::JSONB);
SELECT
  has_index ('qa_derived', 'qa_derived_n', 'an index created event creates the index');
CALL log_insert ('system derived behavior', 'qa_derived_count', 'function created', '1.0', '{"name":"qa_derived_count","definition":"CREATE FUNCTION qa_derived_count () RETURNS BIGINT LANGUAGE sql SECURITY DEFINER AS $f$ SELECT COUNT(*) FROM qa_derived $f$","granted_to":["qa_derived_grantee"]}'::JSONB);
SELECT
  ok (NOT has_function_privilege('public', 'qa_derived_count()', 'EXECUTE')
    AND has_function_privilege('qa_derived_grantee', 'qa_derived_count()', 'EXECUTE'),
    'a created routine is revoked from PUBLIC and granted to granted_to');
SELECT
  IS
  (
    (
      SELECT
        proconfig::TEXT
      FROM
        pg_catalog.pg_proc
      WHERE
        proname = 'qa_derived_count'
    ), '{"search_path=public, pg_temp",jit=off}', 'an owner-rights routine gets a fixed search path, and no JIT'
  );
CALL log_insert ('system derived behavior', 'qa_derived_count', 'routine replaced', '1.0', '{"name":"qa_derived_count","definition":"CREATE OR REPLACE FUNCTION qa_derived_count () RETURNS BIGINT LANGUAGE sql AS $f$ SELECT 0::BIGINT $f$"}'::JSONB);
SELECT
  ok
  (
    has_function_privilege('qa_derived_grantee', 'qa_derived_count()', 'EXECUTE')
    AND NOT has_function_privilege('public', 'qa_derived_count()', 'EXECUTE')
    AND
    (
      SELECT
        proconfig IS NULL
      FROM
        pg_catalog.pg_proc
      WHERE
        proname = 'qa_derived_count'
    ), 'a replaced routine keeps its grants, stays private and gets the settings of its definition'
  );
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_named', 'table created', '1.0', '{"name":"qa_named","definition":"CREATE TABLE qa_other (n INTEGER)"}'::JSONB)$$, '42P17', NULL, 'a definition that creates another object is rejected');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_derived', 'function created', '1.0', '{"name":"qa_derived","definition":"SELECT 1"}'::JSONB)$$, '42P17', NULL, 'a definition that does not create the object is rejected');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_derived', 'table created', '1.0', '{"name":"qa_derived","definition":"SELECT 1"}'::JSONB)$$, '42P17', NULL, 'a definition that creates nothing is rejected, also when the object exists');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_derived_count', 'routine replaced', '1.0', '{"name":"qa_derived_count","definition":"SELECT 1"}'::JSONB)$$, '42P17', NULL, 'a replaced event whose definition replaces nothing is rejected');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_derived_count', 'routine replaced', '1.0', '{"name":"qa_derived_count","definition":"GRANT EXECUTE ON FUNCTION qa_derived_count () TO qa_derived_grantee"}'::JSONB)$$, '42P17', NULL, 'a replaced event whose definition only grants is rejected');
SELECT
  throws_ok ($$CALL log_insert ('system derived behavior', 'qa_derived_count', 'function created', '1.0', '{"name":"qa_derived_count","definition":"CREATE FUNCTION qa_derived_count (n INTEGER) RETURNS BIGINT LANGUAGE sql AS $f$ SELECT 0::BIGINT $f$"}'::JSONB)$$, '42P17', NULL, 'a created routine that overloads an existing name is rejected');
SELECT
  lives_ok ($$CALL log_insert ('system derived behavior', 'qa_derived_touch', 'trigger created', '1.0', '{"name":"qa_derived_touch","definition":"CREATE TRIGGER qa_derived_touch BEFORE INSERT ON qa_derived FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger ()"}'::JSONB);
    CALL log_insert ('system derived behavior', 'qa_derived_other', 'table created', '1.0', '{"name":"qa_derived_other","definition":"CREATE TABLE qa_derived_other (n INTEGER)"}'::JSONB);
    CALL log_insert ('system derived behavior', 'qa_derived_touch', 'trigger created', '1.0', '{"name":"qa_derived_touch","definition":"CREATE TRIGGER qa_derived_touch BEFORE INSERT ON qa_derived_other FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger ()"}'::JSONB)$$, 'a trigger can have the name of a trigger on another table');
SELECT
  throws_like ($$CALL log_insert ('system derived behavior', 'qa_derived', 'table created', '1.0', '{"name":"qa_derived"}'::JSONB)$$, '%invalid contract%', 'an event without a definition is rejected');
CALL log_insert ('system derived behavior', 'qa_derived_n', 'index dropped', '1.0', '{"name":"qa_derived_n","definition":"DROP INDEX qa_derived_n"}'::JSONB);
CALL log_insert ('system derived behavior', 'qa_derived', 'table dropped', '1.0', '{"name":"qa_derived","definition":"DROP TABLE qa_derived"}'::JSONB);
SELECT
  hasnt_table ('qa_derived', 'a table dropped event drops the table');
SELECT
  ok (NOT has_function_privilege('writer_log', 'on_derived_behavior()', 'EXECUTE'),
    'the projection is private');
-- Scheduling an index build is a capability of its own role (ADR C04, RFC 0031).
SELECT
  ok (has_function_privilege('indexer_log', 'concurrent_indexes_schedule_with_retry(TEXT,TEXT,TEXT)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'concurrent_indexes_schedule_with_retry(TEXT,TEXT,TEXT)', 'EXECUTE')
    AND NOT has_function_privilege('deriver_log', 'concurrent_indexes_schedule_with_retry(TEXT,TEXT,TEXT)', 'EXECUTE')
    AND NOT has_function_privilege('indexer_log', 'concurrent_indexes_schedule(TEXT,TEXT,TEXT,NUMERIC)', 'EXECUTE'),
    'only indexer_log schedules an index build, through the entry point');
SELECT
  finish ();
ROLLBACK;
