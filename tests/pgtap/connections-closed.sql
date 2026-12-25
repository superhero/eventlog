BEGIN;
SELECT
  plan (32);
-- A test has one connection, so the other consumers are stand-in connections (ADR B05). An
-- open one points at a server process. A test closes one by moving it to a process ID that
-- is not running. d0 has the lowest ID, so it is picked first while it is free.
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
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
SELECT
  t.id::NUMERIC,
  a.pid,
  a.backend_start,
  SESSION_USER,
  'qa_channel_' || t.id
FROM
  pg_catalog.unnest(ARRAY['1000000000208', '1000000000225', '1000000000226', '1000000000241', '1000000000242', '1000000000243', '1000000000244'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CREATE FUNCTION pg_temp.qa_close (connection_id NUMERIC)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  UPDATE
    connections
  SET
    pg_backend_pid = 0,
    pg_backend_start = 'epoch'::TIMESTAMPTZ + pg_catalog.hashtext($1::TEXT) * INTERVAL '1 microsecond'
  WHERE
    connections.connection_id = $1;
$$;
CREATE FUNCTION pg_temp.qa_owner (group_name TEXT, event_id NUMERIC)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    q.consumer_id
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = $1
    AND q.event_id = $2;
$$;
CREATE FUNCTION pg_temp.qa_closures (connection_id NUMERIC)
  RETURNS BIGINT
  LANGUAGE sql
  AS $$
  SELECT
    COUNT(*)
  FROM
    log AS e
  WHERE
    e.aggregate = 'system connection'
    AND e.event = 'connection closed'
    AND e.event_body ->> 'connection_id' = $1::TEXT;
$$;
CREATE TEMPORARY TABLE qa_closed
(
  n SERIAL,
  event_id NUMERIC
);
CREATE PROCEDURE pg_temp.qa_publish (event TEXT)
LANGUAGE plpgsql
AS $$
DECLARE
  published NUMERIC;
BEGIN
  CALL log_insert_and_queue ('qa-closed', '1', event, '1.0', '{}'::JSONB, published);
  INSERT INTO qa_closed (event_id)
    VALUES (published);
END;
$$;
CREATE FUNCTION pg_temp.qa_event (n INTEGER)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    q.event_id
  FROM
    qa_closed AS q
  WHERE
    q.n = $1;
$$;
-- Group a gets "created" and "only-a", group b gets "created" and "only-b".
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-closed","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-closed","event":"only-a","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-closed","event":"only-b","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-closed-a', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-closed-a","aggregate":"qa-closed","event":"created|only-a","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-closed-b', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-closed-b","aggregate":"qa-closed","event":"created|only-b","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-closed-a', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-a","consumer_id":"1000000000208"}'::JSONB, NULL, '1000000000208');
CALL log_insert ('system consumer coordination', 'qa-closed-b', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-b","consumer_id":"1000000000208"}'::JSONB, NULL, '1000000000208');
CALL log_insert ('system consumer coordination', 'qa-closed-a', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-a","consumer_id":"1000000000225"}'::JSONB, NULL, '1000000000225');
CALL log_insert ('system consumer coordination', 'qa-closed-b', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-b","consumer_id":"1000000000226"}'::JSONB, NULL, '1000000000226');
-- 1: d0 gets the first event in both groups, confirms it in group a, and closes. e1 and e2
-- get the second event.
CALL pg_temp.qa_publish ('created');
CALL consumers_confirm ('qa-closed-a', '1000000000208', pg_temp.qa_event (1));
CALL pg_temp.qa_publish ('created');
CALL consumers_confirm ('qa-closed-a', '1000000000225', pg_temp.qa_event (2));
SELECT
  pg_temp.qa_close ('1000000000208');
CALL pg_temp.qa_publish ('only-a');
SELECT
  IS (pg_temp.qa_closures ('1000000000208'), 1::BIGINT, 'a publication records a closed connection once');
SELECT
  results_eq ($$SELECT consumer_group_name, consumer_offline = (SELECT c.connection_closed FROM connections_closed c WHERE c.connection_id = '1000000000208') FROM consumers WHERE consumer_id = '1000000000208' ORDER BY 1$$, $$VALUES ('qa-closed-a', TRUE), ('qa-closed-b', TRUE)$$, 'the closed consumer is offline in all its groups, at the closing time');
SELECT
  IS (pg_temp.qa_owner ('qa-closed-a', pg_temp.qa_event (3)),
    '1000000000225'::NUMERIC,
    'the event goes to an open consumer, not to the free closed one');
SELECT
  ok
  (
    (
      SELECT
        q.consumer_id = '1000000000208'
        AND q.consumer_confirmed_queued_event IS NOT NULL
      FROM
        consumer_queues q
      WHERE
        q.consumer_group_name = 'qa-closed-a'
        AND q.event_id = pg_temp.qa_event (1)
    ),
      'confirmed work stays with the closed consumer'
  );
SELECT
  IS (pg_temp.qa_owner ('qa-closed-b', pg_temp.qa_event (1)),
    NULL::NUMERIC,
    'the closure also releases the unconfirmed work in the other groups of the consumer');
SELECT
  ok
  (
    NOT EXISTS
    (
      SELECT
      FROM
        consumer_queues q
      WHERE
        q.consumer_group_name = 'qa-closed-b'
        AND q.event_id = pg_temp.qa_event (3)
    )
      AND
      (
        SELECT
          e.event_body -> 'consumer_group_names'
        FROM
          log e
        WHERE
          e.event = 'event queued'
          AND e.event_body ->> 'event_id' = pg_temp.qa_event (3)::TEXT
      ) = '["qa-closed-a"]'::JSONB,
        'an added group does not get the published event'
  );
-- 2: the next assignment in group b does not release the work again, or close again.
CALL pg_temp.qa_publish ('only-b');
SELECT
  IS (pg_temp.qa_owner ('qa-closed-b', pg_temp.qa_event (1)),
    NULL::NUMERIC,
    'the released work waits, while no consumer of the other group is free');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        log e
      WHERE
        e.event = 'event recovered'
        AND e.event_body ->> 'consumer_id' = '1000000000208'
    ),
      1::BIGINT,
      'the release is an event recovered (RFC 0057)'
  );
SELECT
  IS (pg_temp.qa_closures ('1000000000208'), 1::BIGINT, 'a connection is closed once, across groups');
CALL consumers_confirm ('qa-closed-b', '1000000000226', pg_temp.qa_event (2));
SELECT
  IS (pg_temp.qa_owner ('qa-closed-b', pg_temp.qa_event (1)),
    '1000000000226'::NUMERIC,
    'the released work goes to an open consumer');
SELECT
  throws_ok ($$CALL log_insert ('system connection', '1000000000208', 'connection closed', '1.0', '{"connection_id":"1000000000208"}'::JSONB)$$, '23505', NULL, 'a second connection closed for one connection is rejected');
-- 3: an unregister time in one group stays when the connection closes later.
CALL log_insert ('system consumer coordination', 'qa-closed-a', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-a","consumer_id":"1000000000241"}'::JSONB, NULL, '1000000000241');
CALL log_insert ('system consumer coordination', 'qa-closed-b', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-b","consumer_id":"1000000000241"}'::JSONB, NULL, '1000000000241');
CALL consumers_unregister ('qa-closed-a', '1000000000241');
SELECT
  pg_temp.qa_close ('1000000000241');
CALL pg_temp.qa_publish ('only-b');
SELECT
  results_eq ($$SELECT c.consumer_group_name, c.consumer_offline = e.recorded_at FROM consumers c JOIN log e ON e.event_body ->> 'consumer_id' = c.consumer_id::TEXT AND e.event = CASE c.consumer_group_name WHEN 'qa-closed-a' THEN 'consumer unregistered' ELSE 'consumer registered' END AND e.event_body ->> 'consumer_group_name' = c.consumer_group_name WHERE c.consumer_id = '1000000000241' ORDER BY 1$$, $$VALUES ('qa-closed-a', TRUE), ('qa-closed-b', FALSE)$$, 'an earlier unregister time stays, and the open group gets the closing time');
-- 4: a registration, a confirmation and an unregister each check the group.
CALL log_insert ('system consumer coordination', 'qa-closed-a', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-a","consumer_id":"1000000000242"}'::JSONB, NULL, '1000000000242');
CALL log_insert ('system consumer coordination', 'qa-closed-a', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-a","consumer_id":"1000000000243"}'::JSONB, NULL, '1000000000243');
CALL log_insert ('system consumer coordination', 'qa-closed-a', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-a","consumer_id":"1000000000244"}'::JSONB, NULL, '1000000000244');
SELECT
  pg_temp.qa_close ('1000000000242');
CALL consumers_register_with_retry ('qa-closed-a', NULL);
SELECT
  IS (pg_temp.qa_closures ('1000000000242'), 1::BIGINT, 'a registration closes the closed consumers of its group');
SELECT
  pg_temp.qa_close ('1000000000243');
CALL consumers_confirm ('qa-closed-a', '1000000000225', pg_temp.qa_event (3));
SELECT
  IS (pg_temp.qa_closures ('1000000000243'), 1::BIGINT, 'a confirmation closes the closed consumers of its group');
SELECT
  pg_temp.qa_close ('1000000000244');
CALL consumers_unregister_with_retry ('qa-closed-a', NULL);
SELECT
  IS (pg_temp.qa_closures ('1000000000244'), 1::BIGINT, 'an unregister closes the closed consumers of its group');
-- 5: open consumers and their connections are not touched.
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        connections_closed c
      WHERE
        c.connection_id IN ('1000000000225', '1000000000226')
        OR c.connection_id = connections_current ()
    ),
      0::BIGINT,
      'open connections are not closed'
  );
SELECT
  results_eq ($$SELECT consumer_id, consumer_offline IS NULL FROM consumers WHERE consumer_id IN ('1000000000225', '1000000000226') ORDER BY 1$$, $$VALUES ('1000000000225'::NUMERIC, TRUE), ('1000000000226'::NUMERIC, TRUE)$$, 'open consumers stay online');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        connections_closed
    ),
      5::BIGINT,
      'each closed connection has one row'
  );
SELECT
  ok
  (
    (
      SELECT
        bool_and(e.connection_id = connections_current ())
      FROM
        log e
      WHERE
        e.event = 'connection closed'
    ), 'the connection that found the closure is recorded on its event'
  );
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system connection', '1000000000225', 'connection closed', '1.0', '{"connection_id":"1000000000225"}'::JSONB, NULL)$$, '42501', NULL, 'a client cannot append connection closed');
SELECT
  throws_like ($$CALL log_insert ('system connection', 'qa', 'connection closed', '1.0', '{}'::JSONB)$$, '%invalid contract%', 'connection closed names the connection');
SELECT
  ok (NOT has_function_privilege('writer_log', 'consumer_queues_release_closed(TEXT)', 'EXECUTE')
    AND NOT has_table_privilege('writer_log', 'connections_closed', 'SELECT'),
    'the check and its table are private');
-- 6: a publication to two groups finds a closed consumer with work in both. Each group
-- releases the work once, and each event is assigned once in each group.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-closed","event":"both","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-closed-c', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-closed-c","aggregate":"qa-closed","event":"both","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-closed-d', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-closed-d","aggregate":"qa-closed","event":"both","version":"1.0"}'::JSONB);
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
    AND NOT EXISTS
    (
      SELECT
      FROM
        connections AS used
      WHERE
        used.pg_backend_pid = s.pid
        AND used.pg_backend_start = s.backend_start
    )
)
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
SELECT
  t.id::NUMERIC,
  a.pid,
  a.backend_start,
  SESSION_USER,
  'qa_channel_' || t.id
FROM
  pg_catalog.unnest(ARRAY['1000000000161', '1000000000162', '1000000000163'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system consumer coordination', 'qa-closed-c', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-c","consumer_id":"1000000000161"}'::JSONB, NULL, '1000000000161');
CALL log_insert ('system consumer coordination', 'qa-closed-d', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-d","consumer_id":"1000000000161"}'::JSONB, NULL, '1000000000161');
CALL log_insert ('system consumer coordination', 'qa-closed-c', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-c","consumer_id":"1000000000162"}'::JSONB, NULL, '1000000000162');
CALL log_insert ('system consumer coordination', 'qa-closed-d', 'consumer registered', '1.0', '{"consumer_group_name":"qa-closed-d","consumer_id":"1000000000163"}'::JSONB, NULL, '1000000000163');
CALL pg_temp.qa_publish ('both');
SELECT
  results_eq ($$SELECT q.consumer_group_name, q.consumer_id FROM consumer_queues q WHERE q.event_id = pg_temp.qa_event (6) ORDER BY 1$$, $$VALUES ('qa-closed-c', '1000000000161'::NUMERIC), ('qa-closed-d', '1000000000161'::NUMERIC)$$, 'the consumer in both groups gets the event in both');
SELECT
  pg_temp.qa_close ('1000000000161');
CALL pg_temp.qa_publish ('both');
SELECT
  results_eq ($$SELECT q.consumer_group_name, q.consumer_id FROM consumer_queues q WHERE q.event_id = pg_temp.qa_event (6) ORDER BY 1$$, $$VALUES ('qa-closed-c', '1000000000162'::NUMERIC), ('qa-closed-d', '1000000000163'::NUMERIC)$$, 'one publication releases the work in both groups, and gives it to their open consumers');
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        log e
      WHERE
        e.event = 'event recovered'
        AND e.event_body ->> 'consumer_id' = '1000000000161'
    ),
      2::BIGINT,
      'each group releases the work once'
  );
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
        log e
      WHERE
        e.event = 'event assigned'
        AND e.event_body ->> 'event_id' = pg_temp.qa_event (6)::TEXT
    ),
      1::BIGINT,
      'the released event is assigned once, in both groups'
  );
SELECT
  IS
  (
    (
      SELECT
        COUNT(*)
      FROM
      (
        SELECT
        FROM
          consumer_queues q
        WHERE
          q.consumer_id IS NOT NULL
          AND q.consumer_confirmed_queued_event IS NULL
        GROUP BY
          q.consumer_group_name,
          q.consumer_id
        HAVING
          COUNT(*) > 1
      ) AS twice
    ),
      0::BIGINT,
      'no consumer has two unconfirmed events in a group'
  );
-- 7: a3 is a consumer only in group d, and closes while it holds work there. A publication
-- in another group does not find the closure. The next assignment in group d does.
SELECT
  pg_temp.qa_close ('1000000000163');
CALL pg_temp.qa_publish ('only-a');
SELECT
  ok (pg_temp.qa_closures ('1000000000163') = 0
    AND pg_temp.qa_owner ('qa-closed-d', pg_temp.qa_event (6)) = '1000000000163',
    'a closed consumer in one quiet group keeps its work while other groups assign');
CALL pg_temp.qa_publish ('both');
SELECT
  ok (pg_temp.qa_closures ('1000000000163') = 1
    AND pg_temp.qa_owner ('qa-closed-d', pg_temp.qa_event (6)) IS NULL,
    'the next assignment in that group releases the work');
-- A group collects the offline rows of restarted consumers (RFC 0027). The closure update
-- finds a consumer's online rows in all its groups, so it must not read the offline rows. The
-- statement is a copy of the one in on_connection_closed, planned at a realistic size.
SET LOCAL session_replication_role = REPLICA;
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
SELECT
  pg_catalog.nextval('log_event_id')::NUMERIC,
  0,
  'epoch'::TIMESTAMPTZ + n * INTERVAL '1 microsecond',
  SESSION_USER,
  'qa_channel_' || n
FROM
  pg_catalog.generate_series(1, 20000) AS n;
INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, consumer_offline, pg_session_user)
SELECT
  'qa-closed-churn',
  c.connection_id,
  'epoch',
  'epoch',
  SESSION_USER
FROM
  connections AS c
WHERE
  c.pg_backend_pid = 0
  AND c.pg_backend_start < 'epoch'::TIMESTAMPTZ + INTERVAL '1 second'
  AND c.pg_backend_start > 'epoch';
SET LOCAL session_replication_role = origin;
ANALYZE connections,
consumers;
CREATE FUNCTION pg_temp.qa_plan (statement TEXT)
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  plan TEXT;
BEGIN
  EXECUTE 'EXPLAIN (FORMAT JSON) ' || statement INTO plan;
  RETURN plan;
END;
$$;
SELECT
  matches (pg_temp.qa_plan ($$UPDATE consumers AS registered SET consumer_offline = pg_catalog.now() WHERE registered.consumer_id = '1000000000162'::NUMERIC AND registered.consumer_offline IS NULL$$), '"Index Name": "consumers_(online|consumer)"', 'the closure update reads only the rows of the closed connection, so it does not grow with offline rows');
SELECT
  ok
  (
    pg_catalog.pg_has_role
    (
      (
        SELECT
        proowner
        FROM pg_catalog.pg_proc
        WHERE
        oid = 'log_administrator.connection_starts(INTEGER)'::REGPROCEDURE
      ), 'pg_read_all_stats', 'USAGE'
    ), 'the closed-connection check sees the connections of other logins, through the function of the administrator'
  );
-- The root of a "connection closed" event is the closed connection (RFC 0044).
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.count(*) > 0
        AND pg_catalog.bool_and(e.root = e.event_body ->> 'connection_id')
      FROM
        log AS e
      WHERE
        e.aggregate = 'system connection'
        AND e.event = 'connection closed'
    ),
      'the root of each connection closed event is the closed connection'
  );
SELECT
  finish ();
ROLLBACK;
