BEGIN;
SELECT
  plan (5);
-- A history with a paced group, due work, an expiry and a schedule with runs replays to the
-- same queue (RFC 0035, ADR B02). The clock decisions are stored as events, so the replay reads
-- no clock and appends nothing. The history is replayed in place: its events and their rows
-- are removed, and the stored events are inserted again in event_id order, with their IDs and
-- connections, as a replay inserts them.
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
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)
SELECT
  t.id::UUID,
  a.pid,
  a.backend_start,
  SESSION_USER
FROM
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000f4'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-replay","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-replay-paced', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-replay-paced","aggregate":"qa-replay","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-replay-due', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-replay-due","aggregate":"qa-replay","event":"created","version":"1.0"}'::JSONB);
CALL consumers_register ('qa-replay-paced', '00000000-0000-0000-0000-0000000000f1');
CALL consumers_register ('qa-replay-paced', '00000000-0000-0000-0000-0000000000f2');
CALL consumers_register ('qa-replay-paced', '00000000-0000-0000-0000-0000000000f3');
CALL consumers_register ('qa-replay-due', '00000000-0000-0000-0000-0000000000f4');
-- The history is every event after this ID. The session generates both, so they are in order.
CREATE TEMPORARY TABLE qa_marker AS
SELECT
  pg_catalog.uuidv7 () AS event_id;
CREATE FUNCTION pg_temp.qa_marker ()
  RETURNS UUID
  LANGUAGE sql
  AS $$
  SELECT
    m.event_id
  FROM
    qa_marker AS m;
$$;
-- The published event with the given number in its body.
CREATE FUNCTION pg_temp.qa_event (n INTEGER)
  RETURNS UUID
  LANGUAGE sql
  AS $$
  SELECT
    e.event_id
  FROM
    log AS e
  WHERE
    e.aggregate = 'qa-replay'
    AND e.event_body ->> 'n' = n::TEXT;
$$;
-- The paced group gets 2 events an hour. Both groups get every event.
CALL log_insert ('system consumer coordination', 'qa-replay-paced', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-replay-paced","events":2,"seconds":3600}'::JSONB);
CALL log_insert_and_queue ('qa-replay', '1', 'created', '1.0', '{"n":1}'::JSONB);
CALL log_insert_and_queue ('qa-replay', '1', 'created', '1.0', '{"n":2}'::JSONB);
CALL log_insert_and_queue ('qa-replay', '1', 'created', '1.0', '{"n":3}'::JSONB);
-- Event 4 becomes due after event 3 was published, so the paced step takes event 3 first
-- (RFC 0062).
CALL log_insert_and_queue_due ('qa-replay', '1', 'created', '1.0', '{"n":4}'::JSONB, pg_catalog.now() + INTERVAL '1 minute', pg_catalog.now() + INTERVAL '2 hours');
CALL log_insert_and_queue_due ('qa-replay', '1', 'created', '1.0', '{"n":5}'::JSONB, pg_catalog.now() - INTERVAL '1 minute', pg_catalog.now() + INTERVAL '1 minute');
-- A schedule that missed three runs, each with a deadline of 10 minutes.
CALL log_insert ('system consumer coordination', 'qa-replay', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-replay', 'aggregate', 'qa-replay', 'root', '1', 'event', 'created', 'version', '1.0', 'body', '{"n":6}'::JSONB, 'due_at', pg_catalog.to_char(pg_catalog.timezone('UTC', pg_catalog.now() - INTERVAL '150 minutes'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'interval_seconds', 3600, 'deadline_seconds', 600));
DO $$
DECLARE
  published UUID;
BEGIN
  FOR i IN 1..3 LOOP
    published := NULL;
    CALL schedules_run ('qa-replay', pg_catalog.now(), published);
  END LOOP;
END;
$$;
-- The steps expire event 5 and the runs. In the due group, f4 confirms each event, and the
-- step assigns the due event 4. In the paced group, the step after the window assigns event 3.
DO $$
DECLARE
  appended UUID;
BEGIN
  CALL consumer_queues_step ('qa-replay-due', pg_catalog.now() + INTERVAL '2 minutes');
  CALL consumers_confirm ('qa-replay-due', '00000000-0000-0000-0000-0000000000f4', pg_temp.qa_event (1), appended);
  appended := NULL;
  CALL consumers_confirm ('qa-replay-due', '00000000-0000-0000-0000-0000000000f4', pg_temp.qa_event (2), appended);
  appended := NULL;
  CALL consumers_confirm ('qa-replay-due', '00000000-0000-0000-0000-0000000000f4', pg_temp.qa_event (3), appended);
  CALL consumer_queues_step ('qa-replay-due', pg_catalog.now() + INTERVAL '2 minutes');
  CALL consumer_queues_step ('qa-replay-paced', pg_catalog.now() + INTERVAL '2 minutes');
  CALL consumer_queues_step ('qa-replay-paced', pg_catalog.now() + INTERVAL '61 minutes');
END;
$$;
SELECT
  ok
  (
    (
      SELECT
        COUNT(*) FILTER (WHERE e.event = 'event expired') = 8
        AND COUNT(*) FILTER (WHERE e.event = 'schedule run') = 3
        AND COUNT(*) FILTER (WHERE e.event = 'event assigned'
          AND e.event_body ->> 'event_id' = pg_temp.qa_event (4)::TEXT) = 1
        AND COUNT(*) FILTER (WHERE e.event = 'event assigned'
          AND e.event_body ->> 'event_id' = pg_temp.qa_event (3)::TEXT
          AND e.event_body -> 'consumer_group_names' ? 'qa-replay-paced') = 1
      FROM
        log AS e
      WHERE
        e.event_id > pg_temp.qa_marker ()
    )
      AND EXISTS
      (
        SELECT
        FROM
          consumer_queues AS q
        WHERE
          q.consumer_group_name = 'qa-replay-paced'
          AND q.event_id = pg_temp.qa_event (4)
          AND q.consumer_id IS NULL
          AND q.consumer_expired_queued_event IS NULL
      ),
        'the history has a pace, assignments by the step, expiries, three schedule runs, and paced work that waits'
  );
-- Each row is kept whole, so the comparison covers every column.
CREATE TEMPORARY TABLE qa_queue AS
SELECT
  q AS queued
FROM
  consumer_queues AS q
WHERE
  q.event_id > pg_temp.qa_marker ();
CREATE TEMPORARY TABLE qa_paces AS
SELECT
  p AS paced
FROM
  consumer_group_paces AS p
WHERE
  p.consumer_group_name = 'qa-replay-paced';
CREATE TEMPORARY TABLE qa_schedules AS
SELECT
  s AS scheduled
FROM
  schedules AS s
WHERE
  s.schedule_name = 'qa-replay';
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
DELETE FROM consumer_group_paces AS p
WHERE p.consumer_group_name = 'qa-replay-paced';
DELETE FROM schedules AS s
WHERE s.schedule_name = 'qa-replay';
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
  results_eq ($$SELECT q FROM consumer_queues AS q WHERE q.event_id > pg_temp.qa_marker () ORDER BY q.consumer_group_name, q.event_id$$, $$SELECT queued FROM qa_queue ORDER BY (queued).consumer_group_name, (queued).event_id$$, 'the replay gives the same queue: assignments, due times, deadlines and expiries');
SELECT
  results_eq ($$SELECT p FROM consumer_group_paces AS p WHERE p.consumer_group_name = 'qa-replay-paced'$$, $$SELECT paced FROM qa_paces$$, 'the replay gives the same pace window');
SELECT
  results_eq ($$SELECT s FROM schedules AS s WHERE s.schedule_name = 'qa-replay'$$, $$SELECT scheduled FROM qa_schedules$$, 'the replay gives the same schedule, with the same next run');
SELECT
  results_eq ($$SELECT event_id, event FROM log WHERE event_id > pg_temp.qa_marker () ORDER BY event_id$$, $$SELECT event_id, event FROM qa_history ORDER BY event_id$$, 'the replay appends no event: no run, assignment or expiry is decided again');
SELECT
  finish ();
ROLLBACK;
