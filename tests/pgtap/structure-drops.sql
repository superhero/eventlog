BEGIN;
SELECT
  plan (8);
CALL log_insert ('system derived behavior', 'qa_dropped', 'table created', '1.0', '{"name":"qa_dropped","definition":"CREATE TABLE qa_dropped (n INTEGER)"}'::JSONB);
CALL log_insert ('system derived behavior', 'qa_dropped_function', 'function created', '1.0', '{"name":"qa_dropped_function","definition":"CREATE FUNCTION qa_dropped_function () RETURNS TRIGGER LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END; $f$"}'::JSONB);
CALL log_insert ('system derived behavior', 'qa_dropped_procedure', 'procedure created', '1.0', '{"name":"qa_dropped_procedure","definition":"CREATE PROCEDURE qa_dropped_procedure () LANGUAGE sql AS $f$ SELECT 1 $f$"}'::JSONB);
CALL log_insert ('system derived behavior', 'qa_dropped_trigger', 'trigger created', '1.0', '{"name":"qa_dropped_trigger","definition":"CREATE TRIGGER qa_dropped_trigger BEFORE INSERT ON qa_dropped FOR EACH ROW EXECUTE FUNCTION qa_dropped_function ()"}'::JSONB);
SELECT
  ok
  (
    to_regprocedure ('qa_dropped_function()') IS NOT NULL
    AND to_regprocedure ('qa_dropped_procedure()') IS NOT NULL
    AND EXISTS
    (
      SELECT
      FROM
        pg_catalog.pg_trigger
      WHERE
        tgname = 'qa_dropped_trigger'
    ), 'the function, the procedure and the trigger exist'
  );
SELECT
  lives_ok ($$CALL log_insert ('system derived behavior', 'qa_dropped_trigger', 'trigger dropped', '1.0', '{"name":"qa_dropped_trigger","definition":"DROP TRIGGER qa_dropped_trigger ON qa_dropped"}'::JSONB);
    CALL log_insert ('system derived behavior', 'qa_dropped_function', 'function dropped', '1.0', '{"name":"qa_dropped_function","definition":"DROP FUNCTION qa_dropped_function ()"}'::JSONB);
    CALL log_insert ('system derived behavior', 'qa_dropped_procedure', 'procedure dropped', '1.0', '{"name":"qa_dropped_procedure","definition":"DROP PROCEDURE qa_dropped_procedure ()"}'::JSONB)$$, 'the owner drops the trigger, the function and the procedure through events');
SELECT
  ok
  (
    to_regprocedure ('qa_dropped_function()') IS NULL
    AND to_regprocedure ('qa_dropped_procedure()') IS NULL
    AND NOT EXISTS
    (
      SELECT
      FROM
        pg_catalog.pg_trigger
      WHERE
        tgname = 'qa_dropped_trigger'
    ), 'none of the three objects exists'
  );
SELECT
  throws_like ($$CALL log_insert ('system derived behavior', 'QA Derived', 'table created', '1.0', '{"name":"QA Derived","definition":"CREATE TABLE \"QA Derived\" (n INTEGER)"}'::JSONB)$$, '%invalid contract%', 'a name that is not a plain lowercase identifier breaks the contract');
SELECT
  ok (to_regclass ('"QA Derived"') IS NULL, 'the table does not exist');
-- A replay of a concurrent index: the stored events, in order, without the builder
DO $$
DECLARE
  scheduled NUMERIC;
BEGIN
  CALL log_insert ('system derived behavior', 'qa_replayed_n', 'concurrent index scheduled', '1.0', '{"name":"qa_replayed_n","action":"create","definition":"CREATE INDEX CONCURRENTLY IF NOT EXISTS qa_replayed_n ON qa_dropped (n)"}'::JSONB, scheduled);
  PERFORM
    pg_catalog.set_config('qa.scheduled', scheduled::TEXT, TRUE);
END;
$$;
SELECT
  ok (to_regclass ('qa_replayed_n') IS NULL, 'the scheduled event alone builds no index');
SELECT
  lives_ok (pg_catalog.format($$CALL log_insert ('system derived behavior', 'qa_replayed_n', 'concurrent index succeeded', '1.0', '{"name":"qa_replayed_n","scheduled_event_id":"%s"}'::JSONB)$$, pg_catalog.current_setting('qa.scheduled')), 'the succeeded event is appended in a transaction block, where CONCURRENTLY is not possible');
SELECT
  has_index ('qa_dropped', 'qa_replayed_n', 'the succeeded event builds the index without waiting');
SELECT
  finish ();
ROLLBACK;
