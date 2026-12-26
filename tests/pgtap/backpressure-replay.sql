BEGIN;
SELECT
  plan (5);
-- A history with a limited group replays to the same queue and the same limits (RFC 0069, ADR
-- B02). Each decision of the limits is a stored event, so the replay decides nothing again and
-- appends nothing. The history is replayed in place, as in pacing-replay.sql.
-- Stand-in connections are the consumers (ADR B05).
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
  pg_catalog.unnest(ARRAY['1000000000311', '1000000000312', '1000000000313'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-limit-replay","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-limit-replay', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-limit-replay","aggregate":"qa-limit-replay","event":"created","version":"1.0"}'::JSONB);
CALL consumers_register ('qa-limit-replay', '1000000000311');
CALL consumers_register ('qa-limit-replay', '1000000000312');
CALL consumers_register ('qa-limit-replay', '1000000000313');
-- The history is every event after this ID. The session generates both, so they are in order.
CREATE TEMPORARY TABLE qa_marker AS
SELECT
  pg_catalog.nextval('log_event_id')::NUMERIC AS event_id;
CREATE FUNCTION pg_temp.qa_marker ()
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    m.event_id
  FROM
    qa_marker AS m;
$$;
-- The limits change in the middle of the history: the higher limits assign waiting work, so a
-- projection that decided would decide again here. A finalization assigns, and an unregister
-- releases work. The limits of a second group are removed.
DO $$
DECLARE
  item RECORD;
  appended NUMERIC;
BEGIN
  appended := NULL;
  CALL log_insert_checked ('system consumer coordination', 'qa-limit-replay', 'consumer group limited', '1.0', '{"consumer_group_name":"qa-limit-replay","consumer_unconfirmed":2,"group_ongoing":1,"group_unfinished":3}', appended);
  appended := NULL;
  CALL log_insert_checked ('system consumer coordination', 'qa-limit-replay-other', 'consumer group limited', '1.0', '{"consumer_group_name":"qa-limit-replay-other","group_ongoing":1}', appended);
  appended := NULL;
  CALL log_insert_checked ('system consumer coordination', 'qa-limit-replay-other', 'consumer group unlimited', '1.0', '{"consumer_group_name":"qa-limit-replay-other"}', appended);
  FOR i IN 1..8 LOOP
    appended := NULL;
    CALL log_insert_and_queue ('qa-limit-replay', '1', 'created', '1.0', '{}', appended);
  END LOOP;
  FOR i IN 1..3 LOOP
    SELECT
      q.event_id,
      q.consumer_id INTO item
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name = 'qa-limit-replay'
      AND q.consumer_id IS NOT NULL
      AND q.consumer_confirmed_queued_event IS NULL
    ORDER BY
      q.event_id
    LIMIT 1;
    appended := NULL;
    CALL consumers_confirm ('qa-limit-replay', item.consumer_id, item.event_id, appended);
    IF i < 3 THEN
      appended := NULL;
      CALL consumers_finalize ('qa-limit-replay', item.consumer_id, item.event_id, appended);
    END IF;
  END LOOP;
  appended := NULL;
  CALL log_insert_checked ('system consumer coordination', 'qa-limit-replay', 'consumer group limited', '1.0', '{"consumer_group_name":"qa-limit-replay","consumer_unconfirmed":2,"consumer_ongoing":1,"consumer_unfinished":2,"group_unfinished":5}', appended);
  appended := NULL;
  CALL consumers_unregister ('qa-limit-replay', '1000000000312', appended);
END;
$$;
SELECT
  results_eq ($$SELECT pg_catalog.count(*) FILTER (WHERE q.consumer_finalized_queued_event IS NOT NULL), pg_catalog.count(*) FILTER (WHERE q.consumer_id IS NOT NULL AND q.consumer_finalized_queued_event IS NULL), pg_catalog.count(*) FILTER (WHERE q.consumer_id IS NULL) FROM consumer_queues AS q WHERE q.consumer_group_name = 'qa-limit-replay'$$, $$VALUES (2::BIGINT, 4::BIGINT, 2::BIGINT)$$, 'the history has finalized work, unfinished work, and work that waits for the limit of the two consumers');
SELECT
  cmp_ok
  (
    (
      SELECT
      COUNT(*)
      FROM log AS assigned
      WHERE
      assigned.event = 'event assigned'
      AND assigned.event_id >
      (
        SELECT
          MAX(l.event_id)
        FROM log AS l
        WHERE
          l.event = 'consumer group limited'
      )
        AND assigned.event_id <
        (
          SELECT
            MAX(l.event_id)
          FROM log AS l
          WHERE
          l.event = 'consumer unregistered'
        )
    ), '>', 0::BIGINT, 'the higher limits assigned waiting work'
  );
-- Each row is kept whole, so the comparison covers every column.
CREATE TEMPORARY TABLE qa_queue AS
SELECT
  q AS queued
FROM
  consumer_queues AS q
WHERE
  q.event_id > pg_temp.qa_marker ();
CREATE TEMPORARY TABLE qa_limits AS
SELECT
  l AS limited
FROM
  consumer_group_limits AS l
WHERE
  l.consumer_group_name LIKE 'qa-limit-replay%';
CREATE TEMPORARY TABLE qa_history AS
SELECT
  e.event_id,
  e.aggregate,
  e.root,
  e.event,
  e.version,
  e.event_body,
  e.pg_session_user,
  e.connection_id,
  e.recorded_at
FROM
  log AS e
WHERE
  e.event_id > pg_temp.qa_marker ();
-- Remove the history and its rows, also its rows of the projection aggregates, then insert
-- the stored events again in event_id order.
DELETE FROM consumer_queues AS q
WHERE q.event_id > pg_temp.qa_marker ();
DELETE FROM consumer_group_limits AS l
WHERE l.consumer_group_name LIKE 'qa-limit-replay%';
DELETE FROM aggregates AS a USING log AS e
WHERE e.event_id > pg_temp.qa_marker ()
  AND a.aggregate = e.aggregate
  AND a.root = e.root
  AND a.event_id = e.event_id;
DELETE FROM log AS e
WHERE e.event_id > pg_temp.qa_marker ();
-- One insert for each event, as a replay appends them, so each projection sees the state
-- of the events before it.
DO $$
DECLARE
  replayed RECORD;
BEGIN
  FOR replayed IN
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
      qa_history AS h
    ORDER BY
      h.event_id
  LOOP
    INSERT INTO log (event_id, aggregate, root, event, version, event_body, pg_session_user, connection_id, recorded_at)
      VALUES (replayed.event_id, replayed.aggregate, replayed.root, replayed.event, replayed.version, replayed.event_body, replayed.pg_session_user, replayed.connection_id, replayed.recorded_at);
  END LOOP;
END;
$$;
SELECT
  results_eq ($$SELECT q FROM consumer_queues AS q WHERE q.event_id > pg_temp.qa_marker () ORDER BY q.event_id$$, $$SELECT queued FROM qa_queue ORDER BY (queued).event_id$$, 'the replay gives the same queue');
SELECT
  results_eq ($$SELECT l FROM consumer_group_limits AS l WHERE l.consumer_group_name LIKE 'qa-limit-replay%'$$, $$SELECT limited FROM qa_limits$$, 'the replay gives the same limits');
SELECT
  results_eq ($$SELECT event_id, event FROM log WHERE event_id > pg_temp.qa_marker () ORDER BY event_id$$, $$SELECT event_id, event FROM qa_history ORDER BY event_id$$, 'the replay appends no event: no assignment is decided again');
SELECT
  finish ();
ROLLBACK;
