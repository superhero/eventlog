BEGIN;
SELECT
  plan (16);
-- The notification channel of a consumer has a random token, and no client role can read the
-- channel of another connection (ADR E03). The consumer is the connection of this test.
-- One connection can show two tokens: it registers in a block that is rolled back, and then
-- registers again. The first channel comes out of its block in the message of the error.
CREATE FUNCTION pg_temp.qa_rolled_back_channel ()
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  identified NUMERIC;
  channel TEXT;
BEGIN
  CALL connections_identify (identified, channel);
  RAISE EXCEPTION '%', channel;
EXCEPTION
  WHEN raise_exception THEN
    RETURN SQLERRM;
END;
$$;
CREATE FUNCTION pg_temp.qa_identify ()
  RETURNS TABLE
  (
    connection_id NUMERIC,
    channel TEXT
  )
  LANGUAGE plpgsql
  AS $$
BEGIN
  CALL connections_identify (connection_id, channel);
  RETURN NEXT;
END;
$$;
CREATE TEMPORARY TABLE qa_rolled_back AS
SELECT
  pg_temp.qa_rolled_back_channel () AS channel;
CREATE TEMPORARY TABLE qa_consumer AS
SELECT
  i.connection_id,
  i.channel,
  pg_catalog.substring(i.channel, '^consumer_(.*)$') AS token
FROM
  pg_temp.qa_identify () AS i;
SELECT
  matches
  (
    (
      SELECT
      channel
      FROM qa_consumer
    ), '^consumer_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', 'the channel is "consumer_" and a random token, a version 4 UUID, without the consumer ID'
  );
SELECT
  results_eq ($$SELECT l.event_body ->> 'channel_token' FROM log AS l INNER JOIN qa_consumer AS c ON c.connection_id = l.event_id$$, $$SELECT token FROM qa_consumer$$, 'the token of the channel is in the connection registered event');
SELECT
  results_eq ($$SELECT connection_id, channel FROM pg_temp.qa_identify ()$$, $$SELECT connection_id, channel FROM qa_consumer$$, 'a second identification gives the same consumer ID and the same channel');
SELECT
  matches
  (
    (
      SELECT
      channel
      FROM qa_rolled_back
    ), '^consumer_[0-9a-f-]{36}$', 'the registration that is rolled back had a channel'
  );
SELECT
  isnt
  (
    (
      SELECT
      channel
      FROM qa_rolled_back
    ),
    (
      SELECT
      channel
      FROM qa_consumer
    ), 'each registration gets a new token'
  );
SELECT
  throws_like ($$CALL log_insert('system connection', NULL, 'connection registered', '1.0', '{"pg_backend_pid":1,"pg_backend_start":"2000-01-01T00:00:00Z"}'::JSONB)$$, '%invalid contract%', 'a connection registered event needs a token');
SELECT
  throws_like ($$CALL log_insert('system connection', NULL, 'connection registered', '1.0', '{"pg_backend_pid":1,"pg_backend_start":"2000-01-01T00:00:00Z","channel_token":"1"}'::JSONB)$$, '%invalid contract%', 'the token must have the form of a UUID');
-- The replay in place, as in pacing-replay.sql: the event and its rows are removed, and the
-- stored event is inserted again, with its ID and its time.
CREATE TEMPORARY TABLE qa_history AS
SELECT
  l.event_id,
  l.aggregate,
  l.root,
  l.event,
  l.version,
  l.event_body,
  l.pg_session_user,
  l.connection_id,
  l.recorded_at
FROM
  log AS l
  INNER JOIN qa_consumer AS c ON c.connection_id = l.event_id;
CREATE TEMPORARY TABLE qa_connection AS
SELECT
  n AS recorded
FROM
  connections AS n
  INNER JOIN qa_consumer AS c ON c.connection_id = n.connection_id;
DELETE FROM aggregates AS a USING qa_history AS h
WHERE a.aggregate = h.aggregate
  AND a.root = h.root
  AND a.event_id = h.event_id;
DELETE FROM log AS l USING qa_history AS h
WHERE l.event_id = h.event_id;
DELETE FROM connections AS n USING qa_consumer AS c
WHERE n.connection_id = c.connection_id;
SELECT
  is_empty ($$SELECT 1 FROM connections AS n INNER JOIN qa_consumer AS c ON c.connection_id = n.connection_id$$, 'the state before the replay does not record the connection');
INSERT INTO log (event_id, aggregate, root, event, version, event_body, pg_session_user, connection_id, recorded_at)
SELECT
  h.event_id,
  h.aggregate,
  h.root,
  h.event,
  h.version,
  h.event_body,
  h.pg_session_user,
  h.connection_id,
  h.recorded_at
FROM
  qa_history AS h;
SELECT
  results_eq ($$SELECT n FROM connections AS n INNER JOIN qa_consumer AS c ON c.connection_id = n.connection_id$$, $$SELECT recorded FROM qa_connection$$, 'the replay gives the same connection row, with the same channel');
-- The reads of a login with every client role. The consumer has work, so its connection ID is
-- in the lists.
CREATE ROLE qa_channel_reader LOGIN;
GRANT deriver_log TO qa_channel_reader;
GRANT indexer_log TO qa_channel_reader;
GRANT limiter_consumer_group TO qa_channel_reader;
GRANT pacer_consumer_group TO qa_channel_reader;
GRANT publisher_log TO qa_channel_reader;
GRANT reader_aggregate TO qa_channel_reader;
GRANT reader_consumer_queue TO qa_channel_reader;
GRANT reader_log TO qa_channel_reader;
GRANT reader_statistics TO qa_channel_reader;
GRANT reader_structure TO qa_channel_reader;
GRANT scheduler_log TO qa_channel_reader;
GRANT writer_log TO qa_channel_reader;
GRANT writer_profile TO qa_channel_reader;
GRANT writer_setting TO qa_channel_reader;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-channel","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-channel', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-channel","aggregate":"qa-channel","event":"created","version":"1.0"}'::JSONB);
CALL consumers_register_with_retry ('qa-channel', NULL);
CALL log_insert_and_queue ('qa-channel', '1', 'created', '1.0', '{}'::JSONB);
CREATE TEMPORARY TABLE qa_reads
(
  routine TEXT,
  arguments TEXT
);
INSERT INTO qa_reads (ROUTINE, arguments)
  VALUES
  (
    'aggregate_read_events', pg_catalog.format
    (
      '%L, %L', 'system connection',
      (
        SELECT
          connection_id
        FROM qa_consumer
      )
    )
  ),
('aggregate_read_roots', '''system connection'', NULL, TRUE, 10000'),
('connections_current', ''),
('consumer_queue_read_consumers', ''),
('consumer_queue_read_dead_letters', ''),
('consumer_queue_read_expired', ''),
(
  'consumer_queue_read_groups',
  (
    SELECT
      pg_catalog.max(l.event_id)::TEXT
    FROM
      log AS l
    WHERE
      l.aggregate = 'qa-channel'
  )
),
('consumer_queue_read_ongoing', ''),
('consumer_queue_read_unassigned', ''),
('consumer_queue_read_unconfirmed', ''),
(
  'event_read',
  (
    SELECT
      connection_id::TEXT
    FROM
      qa_consumer
  )
),
('login_profiles_read', ''),
('statistics_read_assignment', ''),
('statistics_read_dead_letters', ''),
('statistics_read_events', ''),
('statistics_read_log_growth', ''),
('statistics_read_paces', ''),
('structure_read_contracts', ''),
('structure_read_limits', ''),
('structure_read_paces', ''),
('structure_read_subscriptions', ''),
('system_settings_read', '');
CREATE FUNCTION pg_temp.qa_output (ROUTINE TEXT, arguments TEXT)
  RETURNS TEXT
  LANGUAGE plpgsql
  AS $$
DECLARE
  output TEXT;
BEGIN
  SET LOCAL ROLE qa_channel_reader;
  EXECUTE pg_catalog.format('SELECT pg_catalog.string_agg(r::TEXT, %L) FROM %I (%s) AS r', ' ', ROUTINE, arguments) INTO output;
  RESET ROLE;
  RETURN output;
END;
$$;
CREATE TEMPORARY TABLE qa_outputs AS
SELECT
  r.routine,
  pg_temp.qa_output (r.routine, r.arguments) AS output
FROM
  qa_reads AS r;
CREATE TEMPORARY TABLE qa_routines AS
SELECT
  p.proname::TEXT COLLATE "default" AS routine,
  p.prokind,
  p.proargmodes,
  p.proallargtypes
FROM
  pg_catalog.pg_proc AS p
WHERE
  p.pronamespace = 'public'::REGNAMESPACE
  AND NOT EXISTS
  (
    SELECT
    FROM
      pg_catalog.pg_depend AS d
    WHERE
      d.classid = 'pg_catalog.pg_proc'::REGCLASS
      AND d.objid = p.oid
      AND d.deptype = 'e'
  )
  AND pg_catalog.has_function_privilege('qa_channel_reader', p.oid, 'EXECUTE');
-- A new read fails here until this test calls it.
SELECT
  results_eq ($$SELECT routine COLLATE "C" FROM qa_routines WHERE prokind = 'f' ORDER BY 1$$, $$SELECT routine COLLATE "C" FROM qa_reads ORDER BY 1$$, 'the test calls each function that a client role can execute');
SELECT
  results_eq ($$SELECT o.routine FROM qa_outputs AS o CROSS JOIN qa_consumer AS c WHERE pg_catalog.strpos(o.output, c.connection_id::TEXT) > 0 AND o.routine IN ('aggregate_read_roots', 'consumer_queue_read_consumers', 'consumer_queue_read_unconfirmed', 'event_read') ORDER BY o.routine$$, ARRAY['aggregate_read_roots', 'consumer_queue_read_consumers', 'consumer_queue_read_unconfirmed', 'event_read'], 'the reads show the consumer, so its ID is easy to find');
SELECT
  is_empty ($$SELECT o.routine FROM qa_outputs AS o CROSS JOIN qa_consumer AS c WHERE pg_catalog.strpos(o.output, c.token) > 0$$, 'no read of a client role gives the token, also not event_read with the consumer ID');
SELECT
  results_eq ($$SELECT e.event_body, a.event_body FROM qa_consumer AS c CROSS JOIN LATERAL event_read (c.connection_id) AS e CROSS JOIN LATERAL aggregate_read_events ('system connection', c.connection_id::TEXT) AS a$$, $$SELECT h.event_body - 'channel_token', h.event_body - 'channel_token' FROM qa_history AS h$$, 'both reads of the event give the rest of its body');
SELECT
  results_eq ($$SELECT DISTINCT r.routine FROM qa_routines AS r CROSS JOIN LATERAL ROWS FROM (pg_catalog.unnest(r.proargmodes), pg_catalog.unnest(r.proallargtypes)) AS a (mode, type) WHERE r.prokind = 'p' AND a.mode IN ('b', 'o') AND a.type NOT IN ('NUMERIC'::REGTYPE, 'NUMERIC[]'::REGTYPE)$$, ARRAY['connections_identify'], 'connections_identify is the only procedure that returns more than event IDs to a client, and it gives the channel of the caller');
SELECT
  is_empty ($$SELECT t.name, p.privilege FROM pg_catalog.unnest(ARRAY['connections', 'log']) AS t (name) CROSS JOIN pg_catalog.unnest(ARRAY['SELECT', 'REFERENCES']) AS p (privilege) WHERE pg_catalog.has_any_column_privilege('qa_channel_reader', t.name, p.privilege)$$, 'no client role reads the tables that hold the token');
-- The publish path reads the channel with one index lookup for each consumer, whatever the
-- number of connections is. The statement comes from the source of the routine, with its
-- variables as parameters. A long session keeps the generic plan, so the test reads that plan.
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
SELECT
  pg_catalog.nextval('log_event_id')::NUMERIC,
  0,
  'epoch'::TIMESTAMPTZ + n * INTERVAL '1 microsecond',
  SESSION_USER,
  'qa_channel_' || n
FROM
  pg_catalog.generate_series(1, 20000) AS n;
ANALYZE connections;
CREATE FUNCTION pg_temp.qa_notify_plan ()
  RETURNS JSONB
  LANGUAGE plpgsql
  AS $$
DECLARE
  statement TEXT;
  choices JSONB;
  plan JSONB;
BEGIN
  SELECT
    pg_catalog.substring(p.prosrc, 'FOR recipient IN\s+?(SELECT.*?)\s+?LOOP') INTO STRICT statement
  FROM
    pg_catalog.pg_proc AS p
  WHERE
    p.oid = 'consumer_queues_notify'::REGPROC;
  statement := pg_catalog.replace(statement, '(event_id, aggregate, root, event, version, event_body, choices, attempts)', '($1, $2, $3, $4, $5, $6, $7, $8)');
  SELECT
    pg_catalog.jsonb_object_agg('group ' || listed.connection_id, listed.connection_id::TEXT) INTO choices
  FROM
  (
    SELECT
      n.connection_id
    FROM
      connections AS n
    WHERE
      n.pg_backend_pid = 0
    ORDER BY
      n.connection_id DESC
    LIMIT 3
  ) AS listed;
  EXECUTE 'PREPARE qa_notify (NUMERIC, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, JSONB) AS ' || statement;
  SET LOCAL plan_cache_mode = force_generic_plan;
  EXECUTE pg_catalog.format('EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, SUMMARY OFF, FORMAT JSON) EXECUTE qa_notify (1, %L, %L, %L, %L, %L, %L, NULL)', 'qa-channel', '1', 'created', '1.0', '{}', choices) INTO plan;
  RETURN plan;
END;
$$;
SELECT
  results_eq ($$SELECT x ->> 'Node Type', x ->> 'Index Name', (x ->> 'Actual Loops')::NUMERIC, (x ->> 'Actual Rows')::NUMERIC FROM pg_catalog.jsonb_path_query(pg_temp.qa_notify_plan (), 'strict $.** ? (@."Relation Name" == "connections")') AS x$$, $$VALUES ('Index Scan', 'connections_pkey', 3::NUMERIC, 1::NUMERIC)$$, 'with 20,000 connections, a publication to 3 consumers reads 3 connection rows by the primary key');
SELECT
  finish ();
ROLLBACK;
