BEGIN;
SELECT
  plan (7);
-- The locks of many aggregates (RFC 0074). A generic plan locks the partition of each aggregate,
-- so each routine that reads aggregates uses custom plans. The transaction made the partitions,
-- so it holds stronger locks on them: the test counts only the locks of a read.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-locks","event":"once","idempotent":true,"schema":{"type":"object"}}'::JSONB);
DO $$
BEGIN
  FOR n IN 1..60 LOOP
    EXECUTE pg_catalog.format('CREATE TABLE aggregate_partitions.%I PARTITION OF aggregates FOR VALUES IN (%L)', 'qa_locks_' || n, 'qa-locks-' || n);
  END LOOP;
END;
$$;
CREATE FUNCTION pg_temp.qa_read_locks ()
  RETURNS BIGINT
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.count(*)
  FROM
    pg_catalog.pg_locks AS k
    JOIN pg_catalog.pg_class AS c ON c.oid = k.relation
  WHERE
    k.pid = pg_catalog.pg_backend_pid()
    AND k.mode = 'AccessShareLock'
    AND c.relnamespace = 'aggregate_partitions'::REGNAMESPACE;
$$;
-- The read locks that 12 runs of a statement add. %s is the number of the run. The exception
-- rolls the runs back, which releases their locks, so each count starts again.
CREATE FUNCTION pg_temp.qa_added_locks (statement TEXT)
  RETURNS BIGINT
  LANGUAGE plpgsql
  AS $$
DECLARE
  held BIGINT := pg_temp.qa_read_locks ();
  added BIGINT;
BEGIN
  FOR n IN 1..12 LOOP
    EXECUTE pg_catalog.format(statement, n);
  END LOOP;
  added := pg_temp.qa_read_locks () - held;
  RAISE EXCEPTION 'release the locks'
    USING ERRCODE = 'QA074';
EXCEPTION
  WHEN SQLSTATE 'QA074' THEN
    RETURN added;
END;
$$;
-- With the default setting, the plan cache makes a generic plan at the sixth call.
SELECT
  cmp_ok (pg_temp.qa_added_locks ('CALL log_insert (''qa-locks'', ''root %s'', ''once'', ''1.0'', ''{}''::JSONB)'), '<=', 8::BIGINT, 'appends of an idempotent event lock only the partition of their aggregate');
-- A session that forces generic plans does not change the plans of a routine (ADR C02). Without
-- the setting of the routine, each of the next counts is at least 60.
SET LOCAL plan_cache_mode = force_generic_plan;
PREPARE qa_generic_read (TEXT) AS
SELECT
  a.event_id
FROM
  aggregates AS a
WHERE
  a.aggregate = $1;
SELECT
  cmp_ok (pg_temp.qa_added_locks ('EXECUTE qa_generic_read (''qa-locks'') /* %s */'), '>=', 60::BIGINT, 'the counter-example, a generic plan, locks each partition');
SELECT
  cmp_ok (pg_temp.qa_added_locks ('CALL log_insert_with_retry (''qa-locks'', ''root 1'', ''once'', ''1.0'', ''{}''::JSONB, NULL) /* %s */'), '<=', 8::BIGINT, 'skipped appends lock only the partition of their aggregate');
SELECT
  cmp_ok (pg_temp.qa_added_locks ('SELECT * FROM aggregate_read_roots (''qa-locks'') /* %s */'), '<=', 8::BIGINT, 'the read of the roots locks only the partition of its aggregate');
SELECT
  cmp_ok (pg_temp.qa_added_locks ('SELECT * FROM aggregate_read_roots (''qa-locks'', ''root 1'', TRUE) /* %s */'), '<=', 8::BIGINT, 'a later page of the roots in descending order locks only the partition of its aggregate');
SELECT
  cmp_ok (pg_temp.qa_added_locks ('SELECT * FROM aggregate_read_events (''qa-locks'', ''root %s'')'), '<=', 8::BIGINT, 'the read of a timeline locks only the partition of its aggregate');
DEALLOCATE qa_generic_read;
-- Each routine that reads aggregates has the setting, also a routine of a later change.
SELECT
  is_empty ($$SELECT p.oid::REGPROCEDURE FROM pg_catalog.pg_proc AS p WHERE p.pronamespace = 'public'::REGNAMESPACE AND p.prosrc ~ '(FROM|JOIN)\s+aggregates\M' AND p.proconfig @> ARRAY['plan_cache_mode=force_custom_plan'] IS NOT TRUE$$, 'each routine that reads aggregates uses custom plans');
SELECT
  finish ();
ROLLBACK;
