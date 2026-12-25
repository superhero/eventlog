BEGIN;
SELECT
  plan (12);
SELECT
  IS (event_body_limit (), 1048576, 'the default limit is 1 MiB');
SELECT
  ok (NOT has_function_privilege('writer_log', 'event_body_limit()', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'event_body_size(JSONB)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'event_body_oversized(TEXT,JSONB)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'event_body_check(TEXT,JSONB)', 'EXECUTE'),
    'the limit and its checks are private');
-- A smaller limit for this test, as a structure event that replaces the function would set.
CREATE OR REPLACE FUNCTION event_body_limit ()
  RETURNS INTEGER
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    200
$$;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-body","event":"created","schema":{}}'::JSONB);
CREATE FUNCTION pg_temp.qa_big ()
  RETURNS JSONB
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.jsonb_build_object('a', pg_catalog.repeat('x', 300));
$$;
SELECT
  lives_ok ($$CALL log_insert_with_retry ('qa-body', '1', 'created', '1.0', '{"a":"x"}'::JSONB, NULL)$$, 'a body within the limit is appended');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('qa-body', '1', 'created', '1.0', pg_temp.qa_big (), NULL)$$, '54000', pg_catalog.format('event body of %s bytes exceeds the limit of 200 bytes', event_body_size (pg_temp.qa_big ())), 'an append over the limit raises SQLSTATE 54000, with the size and the limit');
SELECT
  throws_ok ($$CALL log_insert_and_queue_with_retry ('qa-body', '1', 'created', '1.0', pg_temp.qa_big (), NULL)$$, '54000', NULL, 'a publication over the limit raises SQLSTATE 54000');
SELECT
  is_empty ($$SELECT 1 FROM log WHERE aggregate = 'qa-body' AND event_body ? 'a' AND pg_catalog.length(event_body ->> 'a') = 300$$, 'nothing over the limit is stored');
-- RFC 0036, BL7: the event has no contract, so validation would raise another error.
SELECT
  throws_ok ($$CALL log_insert_with_retry ('qa-body', '1', 'missing', '1.0', pg_temp.qa_big (), NULL)$$, '54000', NULL, 'the size is checked before the validation');
-- RFC 0036, BL3: a body read from a table can be compressed. The limit applies to its size
-- before compression.
CREATE TEMPORARY TABLE qa_body
(
  body JSONB
);
INSERT INTO qa_body (body)
  VALUES (pg_catalog.jsonb_build_object('a', pg_catalog.repeat('x', 5000)));
CREATE FUNCTION pg_temp.qa_compressed ()
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  STORED JSONB;
  appended NUMERIC;
BEGIN
  SELECT
    b.body INTO STORED
  FROM
    qa_body AS b;
  IF pg_catalog.pg_column_size(STORED) > event_body_limit () THEN
    RETURN 'not compressed below the limit';
  END IF;
  CALL log_insert_with_retry ('qa-body', '1', 'created', '1.0', STORED, appended);
  RETURN 'appended';
EXCEPTION
  WHEN program_limit_exceeded THEN
    RETURN 'rejected';
END;
$$;
SELECT
  IS (pg_temp.qa_compressed (), 'rejected', 'a compressed body is measured before compression');
-- RFC 0036, BL5: a structure event is not limited, so a low limit cannot block the event
-- that raises it again.
SELECT
  lives_ok ($$CALL log_insert_with_retry ('system derived behavior', 'qa_body_padded', 'function created', '1.0', pg_catalog.jsonb_build_object('name', 'qa_body_padded', 'definition', 'CREATE FUNCTION qa_body_padded () RETURNS INTEGER LANGUAGE sql AS $f$ SELECT 1 $f$; -- ' || pg_catalog.repeat('x', 300)), NULL)$$, 'a structure event over the limit is appended');
-- The system's own appends are not limited: their bodies do not come from a caller.
SELECT
  lives_ok ($$CALL log_insert ('qa-body', '1', 'created', '1.0', pg_temp.qa_big ())$$, 'a system append over the limit is appended');
-- RFC 0036, BL1: the role check comes before the size check, so the SQLSTATE is not 54000.
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa', 'event dead-lettered', '1.0', pg_temp.qa_big (), NULL)$$, '42501', NULL, 'a role check fails before the size check');
-- A replacement that returns NULL rejects each body, so it does not turn the limit off.
CREATE OR REPLACE FUNCTION event_body_limit ()
  RETURNS INTEGER
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    NULL::INTEGER
$$;
SELECT
  throws_ok ($$CALL log_insert_with_retry ('qa-body', '1', 'created', '1.0', '{"a":"x"}'::JSONB, NULL)$$, '54000', NULL, 'a limit of NULL rejects each body');
SELECT
  finish ();
ROLLBACK;
