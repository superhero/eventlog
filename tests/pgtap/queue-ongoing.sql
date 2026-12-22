BEGIN;
SELECT
  plan (41);
-- A test has one connection, so each consumer is a stand-in connection (ADR B05).
-- qa stand-in connections: each points at a server process, so it stays open (RFC 0026).
WITH a AS
(
  SELECT
    s.pid,
    s.backend_start,
    pg_catalog.row_number() OVER (ORDER BY s.backend_type DESC, s.pid) AS n
  FROM
    pg_catalog.pg_stat_activity AS s
  WHERE
    s.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker')
)
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)
SELECT
  t.id::UUID,
  a.pid,
  a.backend_start,
  SESSION_USER
FROM
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-ongoing-a","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-ongoing-b","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-ongoing', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-ongoing","aggregate":"qa-ongoing-a","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-ongoing', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-ongoing","aggregate":"qa-ongoing-b","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-ongoing-waiting', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-ongoing-waiting","aggregate":"qa-ongoing-b","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-ongoing', 'consumer registered', '1.0', '{"consumer_group_name":"qa-ongoing","consumer_id":"00000000-0000-0000-0000-0000000000c1"}'::JSONB, NULL, '00000000-0000-0000-0000-0000000000c1');
CREATE TEMPORARY TABLE qa_ongoing
(
  n SERIAL,
  event_id UUID
);
-- Five publications to aggregates a, a, b, a and b, while only c1 is online.
DO $$
DECLARE
  published UUID;
  aggregate TEXT;
BEGIN
  FOREACH aggregate IN ARRAY ARRAY['qa-ongoing-a', 'qa-ongoing-a', 'qa-ongoing-b', 'qa-ongoing-a', 'qa-ongoing-b']
  LOOP
    CALL log_insert_and_queue (aggregate, '1', 'created', '1.0', '{}'::JSONB, published);
    INSERT INTO qa_ongoing (event_id)
      VALUES (published);
  END LOOP;
END;
$$;
-- c1 confirms each event and gets the next: it finalizes n1 and confirms n2 and n3, and has
-- n4 unconfirmed. Then c2 registers and gets n5.
DO $$
DECLARE
  confirmed UUID;
  appended UUID;
BEGIN
  FOR i IN 1..3 LOOP
    confirmed :=
    (
      SELECT
        event_id
      FROM
        qa_ongoing
      WHERE
        n = i
    );
    CALL consumers_confirm ('qa-ongoing', '00000000-0000-0000-0000-0000000000c1', confirmed, appended);
    IF i = 1 THEN
      CALL log_insert ('system consumer coordination', 'qa-ongoing', 'event finalized', '1.0', jsonb_build_object('event_id', confirmed, 'consumer_group_name', 'qa-ongoing', 'consumer_id', '00000000-0000-0000-0000-0000000000c1'), appended, '00000000-0000-0000-0000-0000000000c1');
    END IF;
  END LOOP;
  CALL consumers_register ('qa-ongoing', '00000000-0000-0000-0000-0000000000c2', appended);
END;
$$;
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_ongoing()$$, $$SELECT event_id FROM qa_ongoing WHERE n IN (2, 3) ORDER BY n$$, 'the ongoing list holds confirmed work that is not finalized, oldest assignment first');
SELECT
  is_empty ($$SELECT 1 FROM consumer_queue_read_ongoing(group_filter => 'qa-ongoing-waiting') UNION ALL SELECT 1 FROM consumer_queue_read_unconfirmed(group_filter => 'qa-ongoing-waiting')$$, 'waiting work that no consumer got is in neither list');
SELECT
  results_eq ($$SELECT event_id, aggregate, consumer_group_name FROM consumer_queue_read_unassigned()$$, $$SELECT event_id, 'qa-ongoing-b', 'qa-ongoing-waiting' FROM qa_ongoing WHERE n IN (3, 5) ORDER BY n$$, 'the unassigned list holds work without a consumer, oldest publication first');
SELECT
  ok
  (
    (
      SELECT
        bool_and
        (
          latency = pg_catalog.now() -
          (
            SELECT
            l.recorded_at
            FROM log l
            WHERE
            l.event_id = consumer_queue_read_unassigned.event_id
          )
        )
        AND pg_catalog.array_agg(latency) = pg_catalog.array_agg(latency ORDER BY latency DESC)
      FROM
        consumer_queue_read_unassigned ()
    ),
      'each waiting row has its latency since the publication, highest first'
  );
SELECT
  is_empty ($$SELECT 1 FROM consumer_queue_read_unassigned(aggregate_filter => 'qa-ongoing-a') UNION ALL SELECT 1 FROM consumer_queue_read_unassigned(group_filter => 'qa-ongoing')$$, 'the unassigned list filters by aggregate and by group');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unassigned(aggregate_filter => 'qa-ongoing-b', group_filter => ' QA-Ongoing-Waiting ', row_limit => 1)$$, $$SELECT event_id FROM qa_ongoing WHERE n = 3$$, 'the unassigned list filters by a normalized group, and keeps the oldest rows');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unassigned(aggregate_filter => ' QA-Ongoing-B ', group_filter => 'qa-ongoing-waiting', row_limit => 1)$$, $$SELECT event_id FROM qa_ongoing WHERE n = 3$$, 'the unassigned list filters by a normalized aggregate');
SELECT
  throws_ok ($$SELECT * FROM consumer_queue_read_unassigned(row_limit => NULL)$$, '22023', NULL, 'the unassigned row limit must be between 1 and 10000');
SELECT
  results_eq ($$SELECT aggregate, consumer_confirmed_queued_event IS NOT NULL FROM consumer_queue_read_ongoing()$$, $$VALUES ('qa-ongoing-a', TRUE), ('qa-ongoing-b', TRUE)$$, 'each row has its aggregate and its confirmation time');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_ongoing(aggregate_filter => 'qa-ongoing-b')$$, $$SELECT event_id FROM qa_ongoing WHERE n = 3$$, 'the list filters by aggregate');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_ongoing(aggregate_filter => ' QA-Ongoing-B ')$$, $$SELECT event_id FROM qa_ongoing WHERE n = 3$$, 'the list filters by a normalized aggregate');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM consumer_queue_read_ongoing(group_filter => ' QA-Ongoing ', consumer_filter => '00000000-0000-0000-0000-0000000000c1')$$, ARRAY[2], 'the list filters by a normalized group and a consumer');
SELECT
  is_empty ($$SELECT 1 FROM consumer_queue_read_ongoing(consumer_filter => '00000000-0000-0000-0000-0000000000c2')$$, 'another consumer has no ongoing work');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_ongoing(row_limit => 1)$$, $$SELECT event_id FROM qa_ongoing WHERE n = 2$$, 'the row limit keeps the oldest rows');
SELECT
  throws_ok ($$SELECT * FROM consumer_queue_read_ongoing(row_limit => 0)$$, '22023', NULL, 'the row limit must be between 1 and 10000');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unconfirmed()$$, $$SELECT event_id FROM qa_ongoing WHERE n IN (4, 5) ORDER BY n$$, 'the unconfirmed list holds assigned work that is not confirmed, oldest assignment first');
SELECT
  ok
  (
    (
      SELECT
        bool_and(latency = pg_catalog.now() - consumer_assigned_queued_event)
        AND pg_catalog.array_agg(latency) = pg_catalog.array_agg(latency ORDER BY latency DESC)
      FROM
        consumer_queue_read_unconfirmed ()
    ),
      'each row has its latency since the assignment, highest first'
  );
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unconfirmed(aggregate_filter => 'qa-ongoing-a')$$, $$SELECT event_id FROM qa_ongoing WHERE n = 4$$, 'the unconfirmed list filters by aggregate');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unconfirmed(aggregate_filter => ' QA-Ongoing-A ')$$, $$SELECT event_id FROM qa_ongoing WHERE n = 4$$, 'the unconfirmed list filters by a normalized aggregate');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unconfirmed(group_filter => ' QA-Ongoing ', consumer_filter => '00000000-0000-0000-0000-0000000000c2')$$, $$SELECT event_id FROM qa_ongoing WHERE n = 5$$, 'the unconfirmed list filters by a normalized group and a consumer');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unconfirmed(row_limit => 1)$$, $$SELECT event_id FROM qa_ongoing WHERE n = 4$$, 'the unconfirmed row limit keeps the oldest rows');
SELECT
  throws_ok ($$SELECT * FROM consumer_queue_read_unconfirmed(row_limit => 10001)$$, '22023', NULL, 'the unconfirmed row limit must be between 1 and 10000');
DO $$
DECLARE
  confirmed UUID :=
  (
    SELECT
      event_id
    FROM
      qa_ongoing
    WHERE
      n = 4
  );
  appended UUID;
BEGIN
  CALL consumers_confirm ('qa-ongoing', '00000000-0000-0000-0000-0000000000c1', confirmed, appended);
END;
$$;
SELECT
  results_eq ($$SELECT (SELECT pg_catalog.array_agg(event_id) FROM consumer_queue_read_unconfirmed()) = (SELECT pg_catalog.array_agg(event_id) FROM qa_ongoing WHERE n = 5) AND (SELECT event_id FROM qa_ongoing WHERE n = 4) IN (SELECT event_id FROM consumer_queue_read_ongoing())$$, ARRAY[TRUE], 'a confirmation moves the work from the unconfirmed list to the ongoing list');
SELECT
  ok (has_function_privilege('reader_consumer_queue', 'consumer_queue_read_unconfirmed(TEXT,TEXT,UUID,INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('reader_log', 'consumer_queue_read_unconfirmed(TEXT,TEXT,UUID,INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queue_read_unconfirmed(TEXT,TEXT,UUID,INTEGER)', 'EXECUTE'),
    'only reader_consumer_queue reads the unconfirmed list');
SELECT
  ok (has_function_privilege('reader_consumer_queue', 'consumer_queue_read_unassigned(TEXT,TEXT,INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('reader_log', 'consumer_queue_read_unassigned(TEXT,TEXT,INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queue_read_unassigned(TEXT,TEXT,INTEGER)', 'EXECUTE'),
    'only reader_consumer_queue reads the unassigned list');
SELECT
  ok (has_function_privilege('reader_consumer_queue', 'consumer_queue_read_ongoing(TEXT,TEXT,UUID,INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('reader_log', 'consumer_queue_read_ongoing(TEXT,TEXT,UUID,INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queue_read_ongoing(TEXT,TEXT,UUID,INTEGER)', 'EXECUTE'),
    'only reader_consumer_queue reads the ongoing list');
SELECT
  ok (NOT has_table_privilege('reader_consumer_queue', 'consumer_queues', 'SELECT'),
    'the role reads through the function, not the table');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_ongoing(consumer_filter => '00000000-0000-0000-0000-0000000000c1')$$, $$SELECT event_id FROM qa_ongoing WHERE n IN (2, 3, 4) ORDER BY n$$, 'a consumer filter alone keeps the order, with a sort');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_ongoing(aggregate_filter => 'qa-ongoing-b', group_filter => 'qa-ongoing', consumer_filter => '00000000-0000-0000-0000-0000000000c1')$$, $$SELECT event_id FROM qa_ongoing WHERE n = 3$$, 'the list filters by aggregate, group and consumer together');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unconfirmed(consumer_filter => '00000000-0000-0000-0000-0000000000c2')$$, $$SELECT event_id FROM qa_ongoing WHERE n = 5$$, 'the unconfirmed list filters by a consumer alone');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_ongoing(group_filter => ' QA-Ongoing ')$$, $$SELECT event_id FROM qa_ongoing WHERE n IN (2, 3, 4) ORDER BY n$$, 'the ongoing list filters by a group alone, oldest assignment first');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unconfirmed(group_filter => 'qa-ongoing')$$, $$SELECT event_id FROM qa_ongoing WHERE n = 5$$, 'the unconfirmed list filters by a group alone');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM pg_catalog.pg_indexes WHERE schemaname = 'public' AND indexname IN ('consumer_queues_ongoing_group', 'consumer_queues_unconfirmed_group', 'consumer_queues_dead_letters_group')$$, ARRAY[3], 'each list with a consumer has a group index (RFC 0033)');
-- Sorting is off during a list call, so an index gives the order (RFC 0033).
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM pg_catalog.pg_proc AS p WHERE p.oid IN ('consumer_queue_read_dead_letters'::REGPROC, 'consumer_queue_read_ongoing'::REGPROC, 'consumer_queue_read_unassigned'::REGPROC, 'consumer_queue_read_unconfirmed'::REGPROC) AND 'enable_sort=off' = ANY (p.proconfig) AND 'enable_incremental_sort=off' = ANY (p.proconfig)$$, ARRAY[4], 'each list turns sorting off for its call');
-- The caller turns sorting off, so a leak of the consumer filter's sort setting shows.
SET LOCAL enable_sort = OFF;
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM consumer_queue_read_ongoing(consumer_filter => '00000000-0000-0000-0000-0000000000c1') UNION ALL SELECT COUNT(*)::INTEGER FROM consumer_queue_read_unconfirmed(consumer_filter => '00000000-0000-0000-0000-0000000000c2') UNION ALL SELECT pg_catalog.current_setting('enable_sort')::BOOLEAN::INTEGER$$, ARRAY[3, 1, 0], 'the caller''s session keeps its sort setting after a list call (ADR C02)');
-- One helper builds the filters, order and source of every list (RFC 0036 DL8). Each row
-- is the text that the list built inline before, so the plans do not change.
SELECT
  results_eq ($$SELECT FALSE, FALSE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, FALSE, FALSE, 'q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT FALSE, FALSE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, FALSE, TRUE, 'q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT FALSE, TRUE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, TRUE, FALSE, 'q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT FALSE, TRUE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, TRUE, TRUE, 'q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, FALSE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, FALSE, FALSE, 'q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, FALSE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, FALSE, TRUE, 'q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, TRUE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, TRUE, FALSE, 'q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, TRUE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, TRUE, TRUE, 'q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f$$, $$VALUES (FALSE, FALSE, FALSE, '', 'q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (FALSE, FALSE, TRUE, ' AND c.consumer_id = $3', 'q.consumer_assigned_queued_event, q.event_id', 'consumers AS c CROSS JOIN LATERAL (SELECT q.* FROM consumer_queues AS q WHERE q.consumer_group_name = c.consumer_group_name AND q.consumer_id = c.consumer_id AND q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL ORDER BY q.consumer_assigned_queued_event, q.event_id LIMIT $4) AS q'), (FALSE, TRUE, FALSE, ' AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2', 'q.consumer_group_name, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (FALSE, TRUE, TRUE, ' AND q.consumer_group_name = $2 AND q.consumer_id >= $3 AND q.consumer_id <= $3', 'q.consumer_id, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, FALSE, FALSE, ' AND q.aggregate >= $1 AND q.aggregate <= $1', 'q.aggregate, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, FALSE, TRUE, ' AND q.aggregate >= $1 AND q.aggregate <= $1 AND q.consumer_id = $3', 'q.aggregate, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, TRUE, FALSE, ' AND q.aggregate = $1 AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2', 'q.consumer_group_name, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, TRUE, TRUE, ' AND q.aggregate = $1 AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2 AND q.consumer_id = $3', 'q.consumer_group_name, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q')$$, 'the ongoing list gets its filters, order and source from the shared helper');
SELECT
  results_eq ($$SELECT FALSE, FALSE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, FALSE, FALSE, 'q.consumer_id IS NOT NULL AND q.consumer_confirmed_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT FALSE, FALSE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, FALSE, TRUE, 'q.consumer_id IS NOT NULL AND q.consumer_confirmed_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT FALSE, TRUE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, TRUE, FALSE, 'q.consumer_id IS NOT NULL AND q.consumer_confirmed_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT FALSE, TRUE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, TRUE, TRUE, 'q.consumer_id IS NOT NULL AND q.consumer_confirmed_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, FALSE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, FALSE, FALSE, 'q.consumer_id IS NOT NULL AND q.consumer_confirmed_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, FALSE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, FALSE, TRUE, 'q.consumer_id IS NOT NULL AND q.consumer_confirmed_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, TRUE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, TRUE, FALSE, 'q.consumer_id IS NOT NULL AND q.consumer_confirmed_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, TRUE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, TRUE, TRUE, 'q.consumer_id IS NOT NULL AND q.consumer_confirmed_queued_event IS NULL', 'q.consumer_assigned_queued_event, q.event_id') AS f$$, $$VALUES (FALSE, FALSE, FALSE, '', 'q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (FALSE, FALSE, TRUE, ' AND c.consumer_id = $3', 'q.consumer_assigned_queued_event, q.event_id', 'consumers AS c CROSS JOIN LATERAL (SELECT q.* FROM consumer_queues AS q WHERE q.consumer_group_name = c.consumer_group_name AND q.consumer_id = c.consumer_id AND q.consumer_id IS NOT NULL AND q.consumer_confirmed_queued_event IS NULL ORDER BY q.consumer_assigned_queued_event, q.event_id LIMIT $4) AS q'), (FALSE, TRUE, FALSE, ' AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2', 'q.consumer_group_name, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (FALSE, TRUE, TRUE, ' AND q.consumer_group_name = $2 AND q.consumer_id >= $3 AND q.consumer_id <= $3', 'q.consumer_id, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, FALSE, FALSE, ' AND q.aggregate >= $1 AND q.aggregate <= $1', 'q.aggregate, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, FALSE, TRUE, ' AND q.aggregate >= $1 AND q.aggregate <= $1 AND q.consumer_id = $3', 'q.aggregate, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, TRUE, FALSE, ' AND q.aggregate = $1 AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2', 'q.consumer_group_name, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, TRUE, TRUE, ' AND q.aggregate = $1 AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2 AND q.consumer_id = $3', 'q.consumer_group_name, q.consumer_assigned_queued_event, q.event_id', 'consumer_queues AS q')$$, 'the unconfirmed list gets its filters, order and source from the shared helper');
SELECT
  results_eq ($$SELECT FALSE, FALSE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, FALSE, FALSE, 'q.consumer_id IS NULL', 'q.event_id') AS f UNION ALL SELECT FALSE, TRUE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, TRUE, FALSE, 'q.consumer_id IS NULL', 'q.event_id') AS f UNION ALL SELECT TRUE, FALSE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, FALSE, FALSE, 'q.consumer_id IS NULL', 'q.event_id') AS f UNION ALL SELECT TRUE, TRUE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, TRUE, FALSE, 'q.consumer_id IS NULL', 'q.event_id') AS f$$, $$VALUES (FALSE, FALSE, FALSE, '', 'q.event_id', 'consumer_queues AS q'), (FALSE, TRUE, FALSE, ' AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2', 'q.consumer_group_name, q.event_id', 'consumer_queues AS q'), (TRUE, FALSE, FALSE, ' AND q.aggregate >= $1 AND q.aggregate <= $1', 'q.aggregate, q.event_id', 'consumer_queues AS q'), (TRUE, TRUE, FALSE, ' AND q.aggregate = $1 AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2', 'q.consumer_group_name, q.event_id', 'consumer_queues AS q')$$, 'the unassigned list gets its filters, order and source from the shared helper');
SELECT
  results_eq ($$SELECT FALSE, FALSE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, FALSE, FALSE, 'q.consumer_dead_lettered_queued_event IS NOT NULL', 'q.consumer_dead_lettered_queued_event, q.event_id') AS f UNION ALL SELECT FALSE, FALSE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, FALSE, TRUE, 'q.consumer_dead_lettered_queued_event IS NOT NULL', 'q.consumer_dead_lettered_queued_event, q.event_id') AS f UNION ALL SELECT FALSE, TRUE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, TRUE, FALSE, 'q.consumer_dead_lettered_queued_event IS NOT NULL', 'q.consumer_dead_lettered_queued_event, q.event_id') AS f UNION ALL SELECT FALSE, TRUE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (FALSE, TRUE, TRUE, 'q.consumer_dead_lettered_queued_event IS NOT NULL', 'q.consumer_dead_lettered_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, FALSE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, FALSE, FALSE, 'q.consumer_dead_lettered_queued_event IS NOT NULL', 'q.consumer_dead_lettered_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, FALSE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, FALSE, TRUE, 'q.consumer_dead_lettered_queued_event IS NOT NULL', 'q.consumer_dead_lettered_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, TRUE, FALSE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, TRUE, FALSE, 'q.consumer_dead_lettered_queued_event IS NOT NULL', 'q.consumer_dead_lettered_queued_event, q.event_id') AS f UNION ALL SELECT TRUE, TRUE, TRUE, f.filters, f.ordering, f.source FROM consumer_queue_list_filters (TRUE, TRUE, TRUE, 'q.consumer_dead_lettered_queued_event IS NOT NULL', 'q.consumer_dead_lettered_queued_event, q.event_id') AS f$$, $$VALUES (FALSE, FALSE, FALSE, '', 'q.consumer_dead_lettered_queued_event, q.event_id', 'consumer_queues AS q'), (FALSE, FALSE, TRUE, ' AND c.consumer_id = $3', 'q.consumer_dead_lettered_queued_event, q.event_id', 'consumers AS c CROSS JOIN LATERAL (SELECT q.* FROM consumer_queues AS q WHERE q.consumer_group_name = c.consumer_group_name AND q.consumer_id = c.consumer_id AND q.consumer_dead_lettered_queued_event IS NOT NULL ORDER BY q.consumer_dead_lettered_queued_event, q.event_id LIMIT $4) AS q'), (FALSE, TRUE, FALSE, ' AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2', 'q.consumer_group_name, q.consumer_dead_lettered_queued_event, q.event_id', 'consumer_queues AS q'), (FALSE, TRUE, TRUE, ' AND q.consumer_group_name = $2 AND q.consumer_id >= $3 AND q.consumer_id <= $3', 'q.consumer_id, q.consumer_dead_lettered_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, FALSE, FALSE, ' AND q.aggregate >= $1 AND q.aggregate <= $1', 'q.aggregate, q.consumer_dead_lettered_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, FALSE, TRUE, ' AND q.aggregate >= $1 AND q.aggregate <= $1 AND q.consumer_id = $3', 'q.aggregate, q.consumer_dead_lettered_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, TRUE, FALSE, ' AND q.aggregate = $1 AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2', 'q.consumer_group_name, q.consumer_dead_lettered_queued_event, q.event_id', 'consumer_queues AS q'), (TRUE, TRUE, TRUE, ' AND q.aggregate = $1 AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2 AND q.consumer_id = $3', 'q.consumer_group_name, q.consumer_dead_lettered_queued_event, q.event_id', 'consumer_queues AS q')$$, 'the dead letters list gets its filters, order and source from the shared helper');
SELECT
  ok (NOT has_function_privilege('reader_consumer_queue', 'consumer_queue_list_filters(BOOLEAN,BOOLEAN,BOOLEAN,TEXT,TEXT)', 'EXECUTE')
    AND NOT has_function_privilege('public', 'consumer_queue_list_filters(BOOLEAN,BOOLEAN,BOOLEAN,TEXT,TEXT)', 'EXECUTE'),
    'only the owner executes the filter helper (ADR C01)');
-- The lists run as their owner, so a reader gets rows without the right to execute the helper.
SET LOCAL ROLE reader_consumer_queue;
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM consumer_queue_read_ongoing(aggregate_filter => 'qa-ongoing-b') UNION ALL SELECT COUNT(*)::INTEGER FROM consumer_queue_read_unassigned(group_filter => 'qa-ongoing-waiting')$$, ARRAY[1, 2], 'a reader calls the lists, which call the helper as their owner');
RESET ROLE;
SELECT
  finish ();
ROLLBACK;
