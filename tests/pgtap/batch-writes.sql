BEGIN;
SELECT
  plan (25);
-- A batch is one event with many roots and bodies (RFC 0052).
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-batch","event":"created","schema":{"type":"object","required":["n"]}}'::JSONB);
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  VALUES ('qa-batch', 'qa-batch', 'created', '1.0');
CREATE TEMPORARY TABLE qa_ids
(
  name TEXT NOT NULL,
  ids NUMERIC[]
);
DO $$
DECLARE
  ids NUMERIC[];
BEGIN
  CALL log_insert_batch_with_retry ('qa-batch', ARRAY['1', '2', '3'], 'created', '1.0', ARRAY['{"n":1}', '{"n":2}', '{"n":3}']::JSONB[], ids);
  INSERT INTO qa_ids
    VALUES ('append', ids);
  CALL log_insert_and_queue_batch_with_retry ('qa-batch', ARRAY['4', '5'], 'created', '1.0', ARRAY['{"n":4}', '{"n":5}']::JSONB[], ids);
  INSERT INTO qa_ids
    VALUES ('publish', ids);
  CALL log_insert_and_queue_due_batch_with_retry ('qa-batch', ARRAY['6', '7'], 'created', '1.0', ARRAY['{"n":6}', '{"n":7}']::JSONB[], ARRAY['2030-01-01 10:00+00', '2030-01-02 10:00+00']::TIMESTAMPTZ[], ARRAY[NULL, '2030-01-02 11:00+00']::TIMESTAMPTZ[], ids);
  INSERT INTO qa_ids
    VALUES ('due', ids);
  CALL log_insert_batch_with_retry ('qa-batch', '{}', 'created', '1.0', '{}', ids);
  INSERT INTO qa_ids
    VALUES ('empty', ids);
END;
$$;
-- The append
SELECT
  results_eq ($$SELECT l.root, l.event_body ->> 'n' FROM qa_ids AS q CROSS JOIN LATERAL pg_catalog.unnest(q.ids) WITH ORDINALITY AS i (event_id, ordinal) JOIN log AS l USING (event_id) WHERE q.name = 'append' ORDER BY i.ordinal$$, $$VALUES ('1', '1'), ('2', '2'), ('3', '3')$$, 'an append batch stores each root and body, and returns the event IDs in the order of the items');
SELECT
  ok
  (
    (
      SELECT
        ids[1] < ids[2]
        AND ids[2] < ids[3]
      FROM
        qa_ids
      WHERE
        name = 'append'
    ), 'the event IDs have the order of the items'
  );
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM consumer_queues AS c JOIN qa_ids AS q ON c.event_id = ANY (q.ids) WHERE q.name = 'append'$$, ARRAY[0::BIGINT], 'an append batch queues nothing');
SELECT
  IS
  (
    (
      SELECT
        ids
      FROM
        qa_ids
      WHERE
        name = 'empty'
    ), '{}'::NUMERIC[], 'an empty batch appends nothing'
  );
-- The publication
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM consumer_queues AS c JOIN qa_ids AS q ON c.event_id = ANY (q.ids) WHERE q.name = 'publish' AND c.consumer_group_name = 'qa-batch'$$, ARRAY[2::BIGINT], 'a publish batch queues each event in the subscribed group');
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM log AS l JOIN qa_ids AS q ON l.root = ANY (SELECT pg_catalog.unnest(q.ids)::TEXT) WHERE q.name = 'publish' AND l.event = 'event queued'$$, ARRAY[2::BIGINT], 'each event of a publish batch gets its own event queued');
SELECT
  results_eq ($$SELECT c.consumer_due_queued_event, c.consumer_deadline_queued_event FROM qa_ids AS q CROSS JOIN LATERAL pg_catalog.unnest(q.ids) WITH ORDINALITY AS i (event_id, ordinal) JOIN consumer_queues AS c USING (event_id) WHERE q.name = 'due' ORDER BY i.ordinal$$, $$VALUES ('2030-01-01 10:00+00'::TIMESTAMPTZ, NULL::TIMESTAMPTZ), ('2030-01-02 10:00+00', '2030-01-02 11:00+00')$$, 'each item of a due batch has its own due time and deadline');
-- The rules
SELECT
  throws_ok ($$CALL log_insert_batch_with_retry ('qa-batch', ARRAY['1', '2'], 'created', '1.0', ARRAY['{"n":1}']::JSONB[], NULL)$$, '22023', NULL, 'a batch needs one root for each body');
SELECT
  throws_ok ($$CALL log_insert_batch_with_retry ('qa-batch', NULL, 'created', '1.0', ARRAY['{"n":1}']::JSONB[], NULL)$$, '22023', NULL, 'a batch needs the roots');
SELECT
  throws_ok ($$CALL log_insert_and_queue_due_batch_with_retry ('qa-batch', ARRAY['1'], 'created', '1.0', ARRAY['{"n":1}']::JSONB[], ARRAY['2030-01-01 10:00+00', '2030-01-01 10:00+00']::TIMESTAMPTZ[], NULL, NULL)$$, '22023', NULL, 'a due batch needs one due time for each body');
SELECT
  throws_ok ($$CALL log_insert_and_queue_due_batch_with_retry ('qa-batch', ARRAY['1'], 'created', '1.0', ARRAY['{"n":1}']::JSONB[], ARRAY['2030-01-01 10:00+00']::TIMESTAMPTZ[], ARRAY['2030-01-01 09:00+00']::TIMESTAMPTZ[], NULL)$$, '22023', NULL, 'each deadline must be after its due time');
SELECT
  throws_ok ($$CALL log_insert_batch_with_retry ('qa-batch', pg_catalog.array_fill('1'::TEXT, ARRAY[1001]), 'created', '1.0', pg_catalog.array_fill('{"n":1}'::JSONB, ARRAY[1001]), NULL)$$, '54000', NULL, 'a batch has at most 1000 items');
SELECT
  lives_ok ($$CALL log_insert_batch_with_retry ('qa-batch', pg_catalog.array_fill('1'::TEXT, ARRAY[1000]), 'created', '1.0', pg_catalog.array_fill('{"n":1}'::JSONB, ARRAY[1000]), NULL)$$, 'a batch of 1000 items is appended');
SELECT
  lives_ok ($$CALL log_insert_batch_with_retry ('system contract', ARRAY[NULL, NULL], 'contract registered', '1.0', ARRAY['{"aggregate":"qa-batch-a","event":"created","schema":{"type":"object"}}', '{"aggregate":"qa-batch-b","event":"created","schema":{"type":"object"}}']::JSONB[], NULL)$$, 'an append batch registers two contracts, as two single appends do');
SELECT
  results_eq ($$SELECT aggregate, root FROM log WHERE aggregate = 'system contract' AND event_body ->> 'aggregate' IN ('qa-batch-a', 'qa-batch-b') ORDER BY event_id$$, $$VALUES ('system contract', 'qa-batch-a.created.1.0'), ('system contract', 'qa-batch-b.created.1.0')$$, 'the system sets the root of each contract event of a batch');
SELECT
  throws_ok ($$CALL log_insert_batch_with_retry ('system consumer coordination', ARRAY['qa-batch'], 'event confirmed', '1.0', ARRAY['{}']::JSONB[], NULL)$$, '42501', NULL, 'an append batch rejects a system event that a single append rejects');
SELECT
  throws_ok ($$CALL log_insert_batch_with_retry ('system consumer coordination', ARRAY['qa-batch', 'wrong'], 'consumer group subscription registered', '1.0', ARRAY['{"consumer_group_name":"qa-batch","aggregate":"qa-x","event":"*","version":"*"}', '{"consumer_group_name":"qa-batch-2","aggregate":"qa-x","event":"*","version":"*"}']::JSONB[], NULL)$$, '22023', NULL, 'an append batch checks the root of each item, as a single append does');
SELECT
  throws_ok ($$CALL log_insert_batch_with_retry ('system reserved', ARRAY['x'], 'created', '1.0', ARRAY['{}']::JSONB[], NULL)$$, '42501', NULL, 'an append batch rejects a reserved aggregate');
SELECT
  throws_ok ($$CALL log_insert_and_queue_batch_with_retry ('system contract', ARRAY['x'], 'contract registered', '1.0', ARRAY['{}']::JSONB[], NULL)$$, '42501', NULL, 'a publish batch rejects a system aggregate');
SELECT
  throws_ok ($$CALL log_insert_and_queue_due_batch_with_retry ('system contract', ARRAY['x'], 'contract registered', '1.0', ARRAY['{}']::JSONB[], ARRAY[pg_catalog.now()], NULL, NULL)$$, '42501', NULL, 'a due batch rejects a system aggregate');
-- One failure fails the whole batch, with the error of the item unchanged.
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM log WHERE aggregate = 'qa-batch' AND root = 'x'$$, ARRAY[0::BIGINT], 'no item with root x exists before the failed batch');
SELECT
  throws_like ($$CALL log_insert_batch_with_retry ('qa-batch', ARRAY['x', 'x'], 'created', '1.0', ARRAY['{"n":1}', '{}']::JSONB[], NULL)$$, 'invalid contract qa-batch/created/1.0%', 'an invalid body raises the error of a single append');
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FROM log WHERE aggregate = 'qa-batch' AND root = 'x'$$, ARRAY[0::BIGINT], 'the valid items of a failed batch are not stored');
-- The single append has the bodies of the two shared procedures inline, because two calls
-- cost it about 7 % (RFC 0052). White space aside, each body must be in it unchanged.
CREATE FUNCTION pg_temp.qa_source (signature TEXT)
  RETURNS TEXT
  LANGUAGE SQL
  AS $$
  SELECT
    pg_catalog.btrim(pg_catalog.regexp_replace(p.prosrc, '\s+', ' ', 'g'))
  FROM
    pg_catalog.pg_proc AS p
  WHERE
    p.oid = signature::REGPROCEDURE;
$$;
SELECT
  ok (pg_catalog.strpos(pg_temp.qa_source ('log_insert_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)'), pg_temp.qa_source ('log_insert_check_event(TEXT,TEXT)')) > 0,
    'the single append has the body of log_insert_check_event inline');
SELECT
  ok (pg_catalog.strpos(pg_temp.qa_source ('log_insert_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)'), pg_temp.qa_source ('log_insert_checked(TEXT,TEXT,TEXT,TEXT,JSONB,NUMERIC)')) > 0,
    'the single append has the body of log_insert_checked inline');
SELECT
  finish ();
ROLLBACK;
