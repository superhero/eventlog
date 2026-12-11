-- The connection is registered under the caller's session settings, so the start time must
-- not depend on them (ADR C02). The test uses a zone and a date style that differ from the
-- server's. PostgreSQL 18 also read the earlier text form correctly here, so the test guards
-- the behavior, and cannot prove that the JSON form was needed.
BEGIN;
SELECT
  plan (2);
SET LOCAL TimeZone = 'Asia/Kolkata';
SET LOCAL DateStyle = 'Postgres, DMY';
SELECT
  lives_ok ($$CALL log_insert('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa connection settings","event":"created","schema":{"type":"integer"}}'::JSONB)$$, 'an append registers the connection under an unusual zone and date style');
SELECT
  results_eq ($$SELECT n.pg_backend_start FROM connections n WHERE n.pg_backend_pid = pg_catalog.pg_backend_pid()$$, $$SELECT a.backend_start FROM pg_catalog.pg_stat_get_activity(pg_catalog.pg_backend_pid()) a$$, 'the recorded start time is the real start time, so the open connection is not taken as closed');
SELECT
  finish ();
ROLLBACK;
