BEGIN;
SELECT
  plan (36);
-- The server log is the record of a failed write, so the database keeps none (RFC 0041).
SELECT
  hasnt_extension ('dblink', 'no extension writes over a second connection');
SELECT
  hasnt_table ('public', 'event_failures', 'no table stores failures');
SELECT
  hasnt_role ('failure_recorder', 'no login records failures');
-- A QA-only trigger raises the requested SQLSTATE on every attempt, or on the first attempts. A sequence counts the
-- attempts, because its value survives the rollback of each attempt. The trigger runs in the
-- append, as the owner (RFC 0049).
CREATE SEQUENCE qa_attempts;
GRANT USAGE, UPDATE ON SEQUENCE qa_attempts
  TO owner_log;
CREATE FUNCTION qa_raise_on_append ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  attempt BIGINT := nextval('qa_attempts');
BEGIN
  -- A body with "failures" fails only that number of first attempts.
  IF attempt > (NEW.event_body ->> 'failures')::BIGINT THEN
    RETURN NEW;
  END IF;
  -- A constraint violation with the detail and the hint that the body supplies.
  IF NEW.event_body ->> 'sqlstate' = '23514' AND NEW.event_body ? 'detail' AND NEW.event_body ? 'hint' THEN
    RAISE EXCEPTION 'diagnostic fixture rejected write'
      USING ERRCODE = '23514', DETAIL = NEW.event_body ->> 'detail', HINT = NEW.event_body ->> 'hint', CONSTRAINT = 'qa_constraint', TABLE = 'log', SCHEMA = 'public', COLUMN = 'event_body', DATATYPE = 'jsonb';
  ELSIF NEW.event_body ->> 'sqlstate' = '23514' AND NEW.event_body ? 'detail' THEN
    RAISE EXCEPTION 'diagnostic fixture rejected write'
      USING ERRCODE = '23514', DETAIL = NEW.event_body ->> 'detail', CONSTRAINT = 'qa_constraint', TABLE = 'log', SCHEMA = 'public', COLUMN = 'event_body', DATATYPE = 'jsonb';
  ELSIF NEW.event_body ->> 'sqlstate' = '23514' AND NEW.event_body ? 'hint' THEN
    RAISE EXCEPTION 'diagnostic fixture rejected write'
      USING ERRCODE = '23514', HINT = NEW.event_body ->> 'hint', CONSTRAINT = 'qa_constraint', TABLE = 'log', SCHEMA = 'public', COLUMN = 'event_body', DATATYPE = 'jsonb';
  ELSIF NEW.event_body ->> 'sqlstate' = '23514' THEN
    RAISE EXCEPTION 'diagnostic fixture rejected write'
      USING ERRCODE = '23514', CONSTRAINT = 'qa_constraint', TABLE = 'log', SCHEMA = 'public', COLUMN = 'event_body', DATATYPE = 'jsonb';
  END IF;
  RAISE EXCEPTION 'qa forced failure'
    USING ERRCODE = NEW.event_body ->> 'sqlstate';
END;
$$;
CREATE TRIGGER qa_raise_on_append
  BEFORE INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'qa-retries')
  EXECUTE FUNCTION qa_raise_on_append ();
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-retries","event":"created","schema":{"type":"object"}}'::JSONB);
SELECT
  throws_ok ($$CALL log_insert_with_retry ('qa-retries', '1', 'created', '1.0', '{"sqlstate":"40P01"}'::JSONB, NULL)$$, '40P01', 'qa forced failure', 'a deadlock is raised after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'a deadlock is attempted three times');
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL log_insert_with_retry ('qa-retries', '1', 'created', '1.0', '{"sqlstate":"40001"}'::JSONB, NULL)$$, '40001', 'qa forced failure', 'a serialization failure is raised');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[1]::BIGINT[], 'a serialization failure is attempted once');
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL log_insert_with_retry ('qa-retries', '1', 'created', '1.0', '{"sqlstate":"55P03"}'::JSONB, NULL)$$, '55P03', 'qa forced failure', 'a lock timeout is raised after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'a lock timeout is attempted three times');
-- An append that fails two times succeeds on attempt 3, and stores one event.
CREATE TEMPORARY TABLE qa_appended
(
  event_id NUMERIC
);
SELECT
  setval('qa_attempts', 1, FALSE);
DO $$
DECLARE
  appended NUMERIC;
BEGIN
  CALL log_insert_with_retry ('qa-retries', 'attempt-3', 'created', '1.0', '{"sqlstate":"55P03","failures":2}'::JSONB, appended);
  INSERT INTO qa_appended
    VALUES (appended);
END;
$$;
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'the append succeeds on attempt 3');
SELECT
  results_eq ($$SELECT event_id FROM log WHERE aggregate = 'qa-retries' AND root = 'attempt-3'$$, $$SELECT event_id FROM qa_appended$$, 'the append stores one event, and returns its event_id');
-- The caller gets every field of the original error, unchanged.
CREATE FUNCTION pg_temp.qa_raised (ROUTINE TEXT, body JSONB)
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  state TEXT;
  message TEXT;
  detail TEXT;
  hint TEXT;
  raised_constraint TEXT;
  raised_table TEXT;
  raised_schema TEXT;
  raised_column TEXT;
  raised_datatype TEXT;
  appended NUMERIC;
  appended_ids NUMERIC[];
BEGIN
  IF ROUTINE = 'log_insert_with_retry' THEN
    CALL log_insert_with_retry ('qa-retries', '1', 'created', '1.0', body, appended);
  ELSIF ROUTINE = 'log_insert_batch_with_retry' THEN
    CALL log_insert_batch_with_retry ('qa-retries', ARRAY['1'], 'created', '1.0', ARRAY[body], appended_ids);
  ELSIF ROUTINE = 'log_insert_and_queue_batch_with_retry' THEN
    CALL log_insert_and_queue_batch_with_retry ('qa-retries', ARRAY['1'], 'created', '1.0', ARRAY[body], appended_ids);
  ELSE
    CALL log_insert_and_queue_with_retry ('qa-retries', '1', 'created', '1.0', body, appended);
  END IF;
  RETURN NULL;
EXCEPTION
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS state = returned_sqlstate,
      message = message_text,
      detail = pg_exception_detail,
      hint = pg_exception_hint,
      raised_constraint = constraint_name,
      raised_table = table_name,
      raised_schema = schema_name,
      raised_column = column_name,
      raised_datatype = pg_datatype_name;
    RETURN pg_catalog.concat_ws(' | ', state, message, detail, hint, raised_constraint, raised_table, raised_schema, raised_column, raised_datatype);
END;
$$;
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  IS (pg_temp.qa_raised ('log_insert_with_retry', '{"sqlstate":"23514","detail":"fixture detail","hint":"fixture hint"}'),
    '23514 | diagnostic fixture rejected write | fixture detail | fixture hint | qa_constraint | log | public | event_body | jsonb',
    'the append raises the diagnostics unchanged, with a detail and a hint');
SELECT
  results_eq ($$SELECT last_value, is_called FROM qa_attempts$$, $$VALUES (1::BIGINT, TRUE)$$, 'a constraint violation is attempted once');
SELECT
  IS (pg_temp.qa_raised ('log_insert_with_retry', '{"sqlstate":"23514","detail":"fixture detail"}'),
    '23514 | diagnostic fixture rejected write | fixture detail |  | qa_constraint | log | public | event_body | jsonb',
    'the append raises a detail without a hint');
SELECT
  IS (pg_temp.qa_raised ('log_insert_with_retry', '{"sqlstate":"23514","hint":"fixture hint"}'),
    '23514 | diagnostic fixture rejected write |  | fixture hint | qa_constraint | log | public | event_body | jsonb',
    'the append raises a hint without a detail');
SELECT
  IS (pg_temp.qa_raised ('log_insert_with_retry', '{"sqlstate":"23514"}'),
    '23514 | diagnostic fixture rejected write |  |  | qa_constraint | log | public | event_body | jsonb',
    'the append raises neither a detail nor a hint when the fixture supplies none');
SELECT
  IS (pg_temp.qa_raised ('log_insert_and_queue_with_retry', '{"sqlstate":"23514","detail":"fixture detail","hint":"fixture hint"}'),
    '23514 | diagnostic fixture rejected write | fixture detail | fixture hint | qa_constraint | log | public | event_body | jsonb',
    'the publication raises the diagnostics unchanged, with a detail and a hint');
SELECT
  IS (pg_temp.qa_raised ('log_insert_and_queue_with_retry', '{"sqlstate":"23514"}'),
    '23514 | diagnostic fixture rejected write |  |  | qa_constraint | log | public | event_body | jsonb',
    'the publication raises neither a detail nor a hint when the fixture supplies none');
SELECT
  IS (pg_temp.qa_raised ('log_insert_batch_with_retry', '{"sqlstate":"23514","detail":"fixture detail","hint":"fixture hint"}'),
    '23514 | diagnostic fixture rejected write | fixture detail | fixture hint | qa_constraint | log | public | event_body | jsonb',
    'an append batch raises the diagnostics unchanged');
SELECT
  IS (pg_temp.qa_raised ('log_insert_and_queue_batch_with_retry', '{"sqlstate":"23514","detail":"fixture detail","hint":"fixture hint"}'),
    '23514 | diagnostic fixture rejected write | fixture detail | fixture hint | qa_constraint | log | public | event_body | jsonb',
    'a publish batch raises the diagnostics unchanged');
-- A batch runs again as a whole: two items, three attempts, so the second item is never reached.
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL log_insert_batch_with_retry ('qa-retries', ARRAY['1', '2'], 'created', '1.0', ARRAY['{"sqlstate":"40P01"}', '{"sqlstate":"40P01"}']::JSONB[], NULL)$$, '40P01', 'qa forced failure', 'a deadlock in a batch is raised after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'a batch with a deadlock is attempted three times');
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL log_insert_and_queue_due_batch_with_retry ('qa-retries', ARRAY['1'], 'created', '1.0', ARRAY['{"sqlstate":"55P03"}']::JSONB[], ARRAY[pg_catalog.now()], NULL, NULL)$$, '55P03', 'qa forced failure', 'a lock timeout in a due batch is raised after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'a due batch with a lock timeout is attempted three times');
-- Each consumer entry point with a retry makes three attempts after a lock timeout. The
-- consumer registers before the fixture exists, so the connection is online for the
-- unregistration of another consumer. The fixture raises on the coordination events of one
-- group only, so the connection event of connections_identify passes.
CALL consumers_register_with_retry ('qa-retry-group', NULL);
CREATE FUNCTION qa_raise_on_coordination ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM
    nextval('qa_attempts');
  RAISE EXCEPTION 'qa forced failure'
    USING ERRCODE = '55P03';
END;
$$;
CREATE TRIGGER qa_raise_on_coordination
  BEFORE INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system consumer coordination' AND NEW.root = 'qa-retry-group')
  EXECUTE FUNCTION qa_raise_on_coordination ();
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL consumers_register_with_retry ('qa-retry-group', NULL)$$, '55P03', 'qa forced failure', 'a registration raises a lock timeout after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'a registration is attempted three times');
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL consumers_confirm_with_retry ('qa-retry-group', '1000000000000', NULL)$$, '55P03', 'qa forced failure', 'a confirmation raises a lock timeout after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'a confirmation is attempted three times');
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL consumers_finalize_with_retry ('qa-retry-group', '1000000000000', NULL)$$, '55P03', 'qa forced failure', 'a finalization raises a lock timeout after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'a finalization is attempted three times');
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL consumers_unregister_with_retry ('qa-retry-group', NULL)$$, '55P03', 'qa forced failure', 'an unregistration raises a lock timeout after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'an unregistration is attempted three times');
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL consumers_handle_dead_letter_with_retry ('qa-retry-group', '1000000000000', NULL)$$, '55P03', 'qa forced failure', 'the handling of a dead letter raises a lock timeout after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'the handling of a dead letter is attempted three times');
SELECT
  setval('qa_attempts', 1, FALSE);
SELECT
  throws_ok ($$CALL consumers_unregister_other_with_retry ('qa-retry-group', connections_current (), NULL)$$, '55P03', 'qa forced failure', 'the unregistration of another consumer raises a lock timeout after the retries');
SELECT
  results_eq ($$SELECT last_value FROM qa_attempts$$, ARRAY[3]::BIGINT[], 'the unregistration of another consumer is attempted three times');
SELECT
  finish ();
ROLLBACK;
