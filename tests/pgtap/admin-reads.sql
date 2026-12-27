BEGIN;
SELECT
  plan (42);
-- The reads of the admin portal (RFC 0051). The events have event IDs at chosen times, so the
-- reads by day and by week have known results. The queue rows are inserted directly, with
-- the times that the reads use. A test has one connection, so c1 and c2 are stand-in
-- connections. Each event names c1, so the append keeps its event ID (ADR B05). c1 has the
-- process ID and the start time of the test connection, so it is open. c3 is a closed
-- connection whose consumer the system did not mark offline yet.
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
SELECT
  '1000000000193',
  a.pid,
  a.backend_start,
  'qa_admin_login',
  'qa_channel_1000000000193'
FROM
  pg_catalog.pg_stat_activity AS a
WHERE
  a.pid = pg_catalog.pg_backend_pid();
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
  VALUES ('1000000000194', 0, 'epoch'::TIMESTAMPTZ + INTERVAL '1 second', 'qa_admin_login', 'qa_channel_1000000000194'),
  ('1000000000195', 0, 'epoch'::TIMESTAMPTZ + INTERVAL '2 seconds', 'qa_admin_login', 'qa_channel_1000000000195');
CREATE TEMPORARY TABLE qa_admin
(
  n INTEGER,
  event_id NUMERIC,
  moment TIMESTAMPTZ
);
-- The start of the current UTC day.
CREATE FUNCTION pg_temp.qa_today ()
  RETURNS TIMESTAMPTZ
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
$$;
CREATE FUNCTION pg_temp.qa_event (n INTEGER)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    a.event_id
  FROM
    qa_admin AS a
  WHERE
    a.n = $1;
$$;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-admin","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-admin","event":"updated","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-admin","event":"created","change":"minor","schema":{"type":"object","required":[]}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-admin-b","event":"created","schema":{"type":"object"},"format":"json-schema"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-admin-g', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-admin-g","aggregate":"qa-admin","event":"created","version":"1.*"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-admin-h', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-admin-h","aggregate":"qa-admin-b","event":"*","version":"*","recovery_mode":"DLQ_RECOVERY","recovery_limit":5}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-admin-g', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-admin-g","events":5,"seconds":60}'::JSONB);
-- Each event gets an ID from the sequence and a chosen time. Events 3 and 4 have an older time
-- than the events before them, as an event of a slow transaction can have.
INSERT INTO qa_admin (n, event_id, moment)
  VALUES (1, pg_catalog.nextval('log_event_id'), pg_temp.qa_today () + INTERVAL '1 second'),
  (2, pg_catalog.nextval('log_event_id'), pg_temp.qa_today () + INTERVAL '2 seconds'),
  (3, pg_catalog.nextval('log_event_id'), pg_temp.qa_today () - INTERVAL '1 day' + INTERVAL '1 second'),
  (4, pg_catalog.nextval('log_event_id'), pg_temp.qa_today () - INTERVAL '20 days'),
  (5, pg_catalog.nextval('log_event_id'), pg_temp.qa_today () + INTERVAL '3 seconds');
INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id, recorded_at)
SELECT
  a.event_id,
  e.aggregate,
  e.root,
  e.event,
  '1.0',
  pg_catalog.jsonb_build_object('n', a.n),
  '1000000000193',
  a.moment
FROM
  qa_admin AS a
  INNER JOIN
  (
    VALUES (1, 'qa-admin', 'r1', 'created'),
      (2, 'qa-admin', 'r1', 'updated'),
      (3, 'qa-admin', 'r2', 'created'),
      (4, 'qa-admin-b', 'r9', 'created'),
      (5, 'qa-admin-b', 'a0', 'created')
  ) AS e (n, aggregate, root, event) ON e.n = a.n;
INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, consumer_offline, pg_session_user)
  VALUES ('qa-admin-g', '1000000000193', pg_temp.qa_today (), NULL, 'qa_admin_login'),
  ('qa-admin-g', '1000000000194', pg_temp.qa_today (), pg_temp.qa_today () + INTERVAL '1 second', 'qa_admin_login'),
  ('qa-admin-h', '1000000000194', pg_temp.qa_today (), pg_temp.qa_today () + INTERVAL '1 minute', 'qa_admin_login'),
  ('qa-admin-g', '1000000000195', pg_temp.qa_today (), NULL, 'qa_admin_login');
-- Event 1 is in two groups. Event 2 is an open dead letter, and waited for a due time.
-- Event 3 is a handled dead letter of yesterday. Event 5 is an open dead letter in group h.
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_dead_lettered_queued_event, consumer_handled_queued_event, consumer_due_queued_event)
  VALUES ('qa-admin-g', pg_temp.qa_event (1), 'qa-admin', '1000000000193', pg_temp.qa_today () + INTERVAL '1.1 seconds', NULL, NULL, NULL, NULL),
  ('qa-admin-h', pg_temp.qa_event (1), 'qa-admin', '1000000000193', pg_temp.qa_today () + INTERVAL '1.3 seconds', NULL, NULL, NULL, NULL),
  ('qa-admin-g', pg_temp.qa_event (2), 'qa-admin', '1000000000193', pg_temp.qa_today () + INTERVAL '2.2 seconds', pg_temp.qa_today () + INTERVAL '2.3 seconds', pg_temp.qa_today () + INTERVAL '10 seconds', NULL, pg_temp.qa_today () + INTERVAL '2.15 seconds'),
  ('qa-admin-g', pg_temp.qa_event (3), 'qa-admin', '1000000000193', pg_temp.qa_today () - INTERVAL '1 day' + INTERVAL '1.05 seconds', pg_temp.qa_today () - INTERVAL '1 day' + INTERVAL '2 seconds', pg_temp.qa_today () - INTERVAL '1 day' + INTERVAL '10 seconds', pg_temp.qa_today () - INTERVAL '1 day' + INTERVAL '20 seconds', NULL),
  ('qa-admin-h', pg_temp.qa_event (5), 'qa-admin-b', '1000000000194', pg_temp.qa_today () + INTERVAL '3.5 seconds', pg_temp.qa_today () + INTERVAL '4 seconds', pg_temp.qa_today () + INTERVAL '20 seconds', NULL, NULL);
-- The structure
SELECT
  results_eq ($$SELECT c.aggregate, c.event, c.version, c.format FROM structure_read_contracts () AS c WHERE c.aggregate LIKE 'qa-admin%'$$, $$VALUES ('qa-admin', 'created', '1.0', 'json-schema'), ('qa-admin', 'created', '1.1', 'json-schema'), ('qa-admin', 'updated', '1.0', 'json-schema'), ('qa-admin-b', 'created', '1.0', 'json-schema')$$, 'the contracts are in order of aggregate, event and version');
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.count(*)
      FROM
        structure_read_contracts () AS c
      WHERE
        c.aggregate = 'system contract'
    ) > 0, 'the contracts of the system aggregates are in the list'
  );
SELECT
  results_eq ($$SELECT c.schema FROM structure_read_contracts () AS c WHERE c.aggregate = 'qa-admin' AND c.version = '1.1'$$, $$VALUES ('{"type":"object","required":[]}'::JSONB)$$, 'a contract has its schema');
SELECT
  results_eq ($$SELECT * FROM structure_read_subscriptions () AS s WHERE s.consumer_group_name LIKE 'qa-admin%'$$, $$VALUES ('qa-admin-g', 'qa-admin', 'created', '1.*', 'ACK_RECOVERY', 3::INTEGER), ('qa-admin-h', 'qa-admin-b', '*', '*', 'DLQ_RECOVERY', 5::INTEGER)$$, 'the subscriptions are the patterns of each group, with the recovery mode and limit');
SELECT
  results_eq ($$SELECT * FROM structure_read_paces () AS p WHERE p.consumer_group_name LIKE 'qa-admin%'$$, $$VALUES ('qa-admin-g', 5, 60)$$, 'the paces are the events and the seconds of each paced group');
-- The online consumers
SELECT
  results_eq ($$SELECT c.consumer_id, c.pg_session_user = 'qa_admin_login' FROM consumer_queue_read_consumers (' QA-Admin-G ') AS c$$, $$VALUES ('1000000000193'::NUMERIC, TRUE)$$, 'only the online consumer is in the list, not an offline one and not one with a closed connection, by a normalized group');
SELECT
  is_empty ($$SELECT * FROM consumer_queue_read_consumers ('qa-admin-h')$$, 'a group without online consumers has no rows');
SELECT
  throws_ok ($$SELECT * FROM consumer_queue_read_consumers (row_limit => 0)$$, '22023', NULL, 'the row limit of the consumers is between 1 and 10000');
-- The roots and the timeline
SELECT
  results_eq ($$SELECT r.root, r.last_event, r.created, r.updated FROM aggregate_read_roots ('qa-admin') AS r$$, $$VALUES ('r1', 'updated', pg_temp.qa_today () + INTERVAL '1 second', pg_temp.qa_today () + INTERVAL '2 seconds'), ('r2', 'created', pg_temp.qa_today () - INTERVAL '1 day' + INTERVAL '1 second', pg_temp.qa_today () - INTERVAL '1 day' + INTERVAL '1 second')$$, 'the roots are in root order, with their last event, and their created and updated time');
SELECT
  results_eq ($$SELECT r.root FROM aggregate_read_roots ('qa-admin-b') AS r$$, ARRAY['a0', 'r9'], 'the order is the root, not the time of the root');
SELECT
  results_eq ($$SELECT r.root FROM aggregate_read_roots (' QA-Admin ', descending => TRUE) AS r$$, ARRAY['r2', 'r1'], 'the roots are in descending order, by a normalized aggregate');
SELECT
  results_eq ($$SELECT r.root FROM aggregate_read_roots ('qa-admin', row_limit => 1) AS r UNION ALL SELECT r.root FROM aggregate_read_roots ('qa-admin', after_root => 'r1', row_limit => 1) AS r$$, ARRAY['r1', 'r2'], 'a page starts after the last root of the page before it');
SELECT
  results_eq ($$SELECT r.root FROM aggregate_read_roots ('qa-admin', after_root => 'r2', descending => TRUE) AS r$$, ARRAY['r1'], 'a page in descending order starts before the given root');
SELECT
  is_empty ($$SELECT * FROM aggregate_read_roots ('qa-admin', after_root => 'r2')$$, 'a page after the last root is empty');
SELECT
  throws_ok ($$SELECT * FROM aggregate_read_roots ('qa-admin', row_limit => 0)$$, '22023', NULL, 'the row limit of the roots is between 1 and 10000');
SELECT
  throws_ok ($$SELECT * FROM aggregate_read_roots ('qa-admin', descending => NULL)$$, '22023', NULL, 'the direction of the roots is true or false');
SELECT
  results_eq ($$SELECT e.event_id, e.event, e.version, e.event_body, e.recorded, e.dead_lettered FROM aggregate_read_events ('qa-admin', 'r1') AS e$$, $$VALUES (pg_temp.qa_event (1), 'created', '1.0', '{"n":1}'::JSONB, pg_temp.qa_today () + INTERVAL '1 second', FALSE), (pg_temp.qa_event (2), 'updated', '1.0', '{"n":2}'::JSONB, pg_temp.qa_today () + INTERVAL '2 seconds', TRUE)$$, 'the timeline of a root has its events, oldest first, with the dead letters marked');
SELECT
  is_empty ($$SELECT * FROM aggregate_read_events ('qa-admin', 'R1')$$, 'the root is an exact instance ID');
SELECT
  throws_ok ($$SELECT * FROM aggregate_read_events ('qa-admin', 'r1', 0)$$, '22023', NULL, 'the row limit of the timeline is between 1 and 10000');
-- The statistics
SELECT
  results_eq ($$SELECT s.day, s.aggregate, s.events, s.events_one_group, s.events_many_groups FROM statistics_read_events (2) AS s WHERE s.aggregate LIKE 'qa-admin%'$$, $$VALUES ((pg_temp.qa_today () AT TIME ZONE 'UTC')::DATE - 1, 'qa-admin', 1::BIGINT, 1::BIGINT, 0::BIGINT), ((pg_temp.qa_today () AT TIME ZONE 'UTC')::DATE, 'qa-admin', 2::BIGINT, 2::BIGINT, 1::BIGINT), ((pg_temp.qa_today () AT TIME ZONE 'UTC')::DATE, 'qa-admin-b', 1::BIGINT, 1::BIGINT, 0::BIGINT)$$, 'the events of each day and aggregate, with the ones that one group and two groups got');
SELECT
  is_empty ($$SELECT * FROM statistics_read_events (14) AS s WHERE s.aggregate LIKE 'system%' OR s.day < (pg_temp.qa_today () AT TIME ZONE 'UTC')::DATE - 13$$, 'the events leave out the system aggregates and the older days');
SELECT
  results_eq ($$SELECT * FROM statistics_read_dead_letters (1) AS s WHERE s.aggregate LIKE 'qa-admin%'$$, $$VALUES ('qa-admin', 1::BIGINT, 1::BIGINT), ('qa-admin-b', 1::BIGINT, 0::BIGINT)$$, 'the dead letters of the last days and of the days before, handled or not');
SELECT
  results_eq ($$SELECT s.aggregate, s.event, s.consumer_group_name, s.p50_ms::NUMERIC(10, 1), s.p95_ms::NUMERIC(10, 1), s.daily_p95_ms::NUMERIC(10, 1)[] FROM statistics_read_assignment (2) AS s WHERE s.aggregate LIKE 'qa-admin%'$$, $$VALUES ('qa-admin-b', 'created', 'qa-admin-h', 500.0, 500.0, ARRAY[NULL, 500.0]::NUMERIC(10, 1)[]), ('qa-admin', 'created', 'qa-admin-h', 300.0, 300.0, ARRAY[NULL, 300.0]::NUMERIC(10, 1)[]), ('qa-admin', 'created', 'qa-admin-g', 75.0, 97.5, ARRAY[50.0, 100.0]::NUMERIC(10, 1)[]), ('qa-admin', 'updated', 'qa-admin-g', 50.0, 50.0, ARRAY[NULL, 50.0]::NUMERIC(10, 1)[])$$, 'the time to assignment runs from the event or its due time, slowest first, with a value for each day');
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.sum(s.events) >= 4
        AND pg_catalog.min(s.bytes) > 0
      FROM
        statistics_read_log_growth (2) AS s
    ),
      'the log growth counts the events and their bytes of each week'
  );
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.count(*) = 1
        AND pg_catalog.min(s.week) = pg_catalog.date_trunc('week', pg_catalog.now() AT TIME ZONE 'UTC')::DATE
      FROM
        statistics_read_log_growth (1) AS s
    ),
      'one week is the current week, from Monday'
  );
SELECT
  throws_ok ($$SELECT * FROM statistics_read_events (0)$$, '22023', NULL, 'the days are 1 or more');
SELECT
  throws_ok ($$SELECT * FROM statistics_read_assignment (91)$$, '22023', NULL, 'the days are 90 or fewer');
SELECT
  throws_ok ($$SELECT * FROM statistics_read_log_growth (53)$$, '22023', NULL, 'the weeks are 52 or fewer');
-- The sorted dead-letter list (RFC 0053)
SELECT
  results_eq ($$SELECT d.event_id, d.aggregate, d.root, d.event, d.consumer_group_name FROM consumer_queue_read_dead_letters () AS d WHERE d.aggregate LIKE 'qa-admin%'$$, $$VALUES (pg_temp.qa_event (2), 'qa-admin', 'r1', 'updated', 'qa-admin-g'), (pg_temp.qa_event (5), 'qa-admin-b', 'a0', 'created', 'qa-admin-h')$$, 'the dead letters have their root and event, oldest first');
SELECT
  results_eq ($$SELECT pg_catalog.array_agg(d.event_id ORDER BY o.n) FROM pg_catalog.unnest(ARRAY['dead lettered', 'root', 'aggregate', 'event', 'consumer group']) WITH ORDINALITY AS o (sort_column, n) CROSS JOIN LATERAL consumer_queue_read_dead_letters (sort_column => o.sort_column, descending => TRUE) AS d WHERE d.aggregate LIKE 'qa-admin%' GROUP BY o.n ORDER BY o.n$$, $$VALUES (ARRAY[pg_temp.qa_event (5), pg_temp.qa_event (2)]), (ARRAY[pg_temp.qa_event (2), pg_temp.qa_event (5)]), (ARRAY[pg_temp.qa_event (5), pg_temp.qa_event (2)]), (ARRAY[pg_temp.qa_event (2), pg_temp.qa_event (5)]), (ARRAY[pg_temp.qa_event (5), pg_temp.qa_event (2)])$$, 'each column sorts in descending order');
SELECT
  results_eq ($$SELECT d.event_id FROM consumer_queue_read_dead_letters (sort_column => 'root') AS d WHERE d.aggregate LIKE 'qa-admin%'$$, $$VALUES (pg_temp.qa_event (5)), (pg_temp.qa_event (2))$$, 'a column sorts in ascending order');
SELECT
  results_eq ($$SELECT d.event_id FROM consumer_queue_read_dead_letters (group_filter => 'qa-admin-g', descending => TRUE) AS d UNION ALL SELECT d.event_id FROM consumer_queue_read_dead_letters (consumer_filter => '1000000000194', descending => TRUE) AS d UNION ALL SELECT d.event_id FROM consumer_queue_read_dead_letters ('qa-admin-b', 'qa-admin-h', sort_column => 'event') AS d$$, $$VALUES (pg_temp.qa_event (2)), (pg_temp.qa_event (5)), (pg_temp.qa_event (5))$$, 'the filters apply in each order');
SELECT
  results_eq ($$SELECT d.event_id, d.root FROM consumer_queue_read_dead_letters (group_filter => 'qa-admin-g', handled_filter => TRUE, sort_column => 'root') AS d$$, $$VALUES (pg_temp.qa_event (3), 'r2')$$, 'the handled dead letters sort too');
-- One event is a dead letter in three groups at the same time. The group is the last key of each
-- order, so a page cuts such a tie in the same place, open or handled.
CREATE FUNCTION pg_temp.qa_ties (handled BOOLEAN, sort_column TEXT, descending BOOLEAN, aggregate TEXT DEFAULT NULL, consumer NUMERIC DEFAULT NULL)
  RETURNS TEXT
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.string_agg(pg_catalog.right (d.consumer_group_name, 1), '' ORDER BY d.n)
  FROM
    consumer_queue_read_dead_letters (aggregate_filter => aggregate, consumer_filter => consumer, handled_filter => handled, sort_column => sort_column, descending => descending)
  WITH ORDINALITY AS d (event_id, aggregate, root, event, recorded, consumer_group_name, consumer_id, assigned, confirmed, dead_lettered, handled_at, due, deadline, n)
WHERE
  d.consumer_group_name LIKE 'qa-tie-%';
$$;
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_dead_lettered_queued_event, consumer_handled_queued_event)
SELECT
  'qa-tie-' || h.name,
  pg_temp.qa_event (1),
  'qa-admin',
  '1000000000193',
  pg_temp.qa_today (),
  pg_temp.qa_today (),
  pg_temp.qa_today (),
  CASE WHEN h.handled THEN
    pg_temp.qa_today ()
  END
FROM
(
  VALUES ('open-b', FALSE),
    ('open-c', FALSE),
    ('open-a', FALSE),
    ('handled-y', TRUE),
    ('handled-z', TRUE),
    ('handled-x', TRUE)
) AS h (name, handled);
INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, pg_session_user)
SELECT DISTINCT
  q.consumer_group_name,
  q.consumer_id,
  pg_temp.qa_today (),
  SESSION_USER
FROM
  consumer_queues AS q
WHERE
  q.consumer_group_name LIKE 'qa-tie-%';
SELECT
  results_eq ($$SELECT DISTINCT pg_temp.qa_ties (FALSE, s.sort_column, FALSE, a.aggregate, c.consumer), pg_temp.qa_ties (FALSE, s.sort_column, TRUE, a.aggregate, c.consumer), pg_temp.qa_ties (TRUE, s.sort_column, FALSE, a.aggregate, c.consumer), pg_temp.qa_ties (TRUE, s.sort_column, TRUE, a.aggregate, c.consumer) FROM pg_catalog.unnest(ARRAY['dead lettered', 'aggregate', 'root', 'event', 'consumer group']) AS s (sort_column) CROSS JOIN pg_catalog.unnest(ARRAY[NULL, 'qa-admin']) AS a (aggregate) CROSS JOIN pg_catalog.unnest(ARRAY[NULL, 1000000000193::NUMERIC]) AS c (consumer)$$, $$VALUES ('abc', 'cba', 'xyz', 'zyx')$$, 'the group is the last key of each order of the dead letters, in the two directions and with each filter');
SELECT
  results_eq ($$SELECT pg_catalog.count(*)::INTEGER FROM consumer_queue_read_dead_letters (aggregate_filter => ' QA-Admin ', handled_filter => TRUE) AS d WHERE d.aggregate <> 'qa-admin' OR d.consumer_handled_queued_event IS NULL$$, ARRAY[0], 'the history of all groups of one aggregate has only its handled dead letters');
SELECT
  results_eq ($$SELECT 'max_parallel_workers_per_gather=0' = ANY (p.proconfig) FROM pg_catalog.pg_proc AS p WHERE p.oid = 'consumer_queue_read_dead_letters'::REGPROC$$, ARRAY[TRUE], 'the list of the dead letters by time starts no parallel workers');
DELETE FROM consumer_queues AS q
WHERE q.consumer_group_name LIKE 'qa-tie-%';
DELETE FROM consumers AS c
WHERE c.consumer_group_name LIKE 'qa-tie-%';
-- The caller turns sorting off, so a leak of the sort setting of a sorted list shows.
SET LOCAL enable_sort = OFF;
SELECT
  results_eq ($$SELECT pg_catalog.count(*)::INTEGER FROM consumer_queue_read_dead_letters (sort_column => 'root') AS d WHERE d.aggregate LIKE 'qa-admin%' UNION ALL SELECT pg_catalog.current_setting('enable_sort')::BOOLEAN::INTEGER$$, ARRAY[2, 0], 'the caller''s session keeps its sort setting after a sorted list (ADR C02)');
RESET enable_sort;
SELECT
  throws_ok ($$SELECT * FROM consumer_queue_read_dead_letters (sort_column => 'consumer_id')$$, '22023', NULL, 'the dead letters sort only by the five columns');
SELECT
  throws_ok ($$SELECT * FROM consumer_queue_read_dead_letters (descending => NULL)$$, '22023', NULL, 'the direction of the dead letters is true or false');
-- The permission roles
SELECT
  results_eq ($$SELECT u.routine, pg_catalog.array_agg(r.role ORDER BY r.role) FROM pg_catalog.unnest(ARRAY['structure_read_contracts()', 'structure_read_subscriptions()', 'structure_read_paces()', 'structure_read_limits()', 'consumer_queue_read_consumers(TEXT,INTEGER)', 'aggregate_read_roots(TEXT,TEXT,BOOLEAN,INTEGER)', 'aggregate_read_events(TEXT,TEXT,INTEGER)', 'statistics_read_events(INTEGER)', 'statistics_read_dead_letters(INTEGER)', 'statistics_read_assignment(INTEGER)', 'statistics_read_paces(INTEGER)', 'statistics_read_log_growth(INTEGER)']) WITH ORDINALITY AS u (routine, n) CROSS JOIN pg_catalog.unnest(ARRAY['deriver_log', 'indexer_log', 'limiter_consumer_group', 'pacer_consumer_group', 'publisher_log', 'reader_aggregate', 'reader_consumer_queue', 'reader_log', 'reader_statistics', 'reader_structure', 'scheduler_log', 'writer_log', 'writer_profile', 'writer_setting']) AS r (role) WHERE pg_catalog.has_function_privilege(r.role, u.routine, 'EXECUTE') GROUP BY u.routine, u.n ORDER BY u.n$$, $$VALUES ('structure_read_contracts()', ARRAY['reader_structure']), ('structure_read_subscriptions()', ARRAY['reader_structure']), ('structure_read_paces()', ARRAY['reader_structure']), ('structure_read_limits()', ARRAY['reader_structure']), ('consumer_queue_read_consumers(TEXT,INTEGER)', ARRAY['reader_consumer_queue']), ('aggregate_read_roots(TEXT,TEXT,BOOLEAN,INTEGER)', ARRAY['reader_aggregate']), ('aggregate_read_events(TEXT,TEXT,INTEGER)', ARRAY['reader_aggregate']), ('statistics_read_events(INTEGER)', ARRAY['reader_statistics']), ('statistics_read_dead_letters(INTEGER)', ARRAY['reader_statistics']), ('statistics_read_assignment(INTEGER)', ARRAY['reader_statistics']), ('statistics_read_paces(INTEGER)', ARRAY['reader_statistics']), ('statistics_read_log_growth(INTEGER)', ARRAY['reader_statistics'])$$, 'each read is granted only to the permission role of its capability');
SELECT
  ok (NOT pg_catalog.has_function_privilege('public', 'event_id_lower_bound(TIMESTAMPTZ)', 'EXECUTE')
    AND NOT pg_catalog.has_function_privilege('reader_statistics', 'event_id_lower_bound(TIMESTAMPTZ)', 'EXECUTE'),
    'the event ID bound is private');
SELECT
  is_empty ($$SELECT r.role, t.relname FROM pg_catalog.unnest(ARRAY['reader_aggregate', 'reader_statistics', 'reader_structure']) AS r (role) CROSS JOIN pg_catalog.pg_class AS t WHERE t.relnamespace = 'public'::REGNAMESPACE AND t.relkind = 'r' AND pg_catalog.has_table_privilege(r.role, t.oid, 'SELECT')$$, 'the new reader roles read through the functions, not the tables');
SELECT
  finish ();
ROLLBACK;
