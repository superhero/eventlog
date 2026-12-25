BEGIN;
SELECT
  plan (7);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-read","event":"created","schema":{"type":"object"}}'::JSONB);
CREATE TEMPORARY TABLE qa_read_event AS
SELECT
  '214933908028434348869433058034173607936'::NUMERIC AS event_id;
INSERT INTO log (event_id, aggregate, root, event, version, event_body)
SELECT
  event_id,
  'qa-read',
  '1',
  'created',
  '1.0',
  '{"n":1}'::JSONB
FROM
  qa_read_event;
SELECT
  results_eq ($$SELECT aggregate, root, event, version, event_body FROM event_read('214933908028434348869433058034173607936')$$, $$VALUES ('qa-read', '1', 'created', '1.0', '{"n":1}'::JSONB)$$, 'a reader gets the event, with its root, by its ID');
SELECT
  results_eq ($$SELECT r.recorded_at FROM event_read('214933908028434348869433058034173607936') AS r$$, $$SELECT l.recorded_at FROM log AS l WHERE l.event_id = '214933908028434348869433058034173607936'$$, 'a reader gets the recorded time of the event');
SELECT
  is_empty ($$SELECT 1 FROM event_read('214933908028434348869433058034173607937')$$, 'an unknown ID returns no rows');
SELECT
  ok (has_function_privilege('reader_log', 'event_read(NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'event_read(NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'event_read(NUMERIC)', 'EXECUTE'),
    'only readers can read events');
SELECT
  ok (NOT has_function_privilege('reader_log', 'log_insert_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)', 'EXECUTE')
    AND NOT has_function_privilege('reader_log', 'log_insert_and_queue_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)', 'EXECUTE'),
    'readers cannot append or publish');
SELECT
  ok (NOT has_table_privilege('reader_log', 'log', 'SELECT'),
    'readers have no table access');
SELECT
  is_empty ($$SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid = m.roleid JOIN pg_catalog.pg_roles g ON g.oid = m.member WHERE r.rolname IN ('writer_log', 'publisher_log', 'reader_log', 'reader_consumer_queue', 'reader_aggregate', 'reader_statistics', 'reader_structure', 'deriver_log', 'indexer_log', 'limiter_consumer_group', 'pacer_consumer_group', 'scheduler_log', 'writer_profile', 'writer_setting') AND g.rolname IN ('writer_log', 'publisher_log', 'reader_log', 'reader_consumer_queue', 'reader_aggregate', 'reader_statistics', 'reader_structure', 'deriver_log', 'indexer_log', 'limiter_consumer_group', 'pacer_consumer_group', 'scheduler_log', 'writer_profile', 'writer_setting')$$, 'permission roles are not granted to each other');
SELECT
  finish ();
ROLLBACK;
