-- The NUMERIC event ID (RFC 0056): one text form, text in each payload, no loss of digits, the
-- numeric order of the JSON keys, and the time ranges of a log whose times are not in ID order.
BEGIN;
SELECT
  plan (15);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-id-form","event":"created","schema":{"type":"object"}}'::JSONB);
-- The key accepts only the one text form. Each insert gives its connection, so the trigger
-- of the connection does not give the event a new ID.
SELECT
  throws_ok ($$INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id) VALUES (1.10, 'qa-id-form', 'r', 'created', '1.0', '{}', connections_current ())$$, '23514', NULL, 'an ID with a trailing zero breaks the key');
SELECT
  throws_ok ($$INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id) VALUES ('NaN', 'qa-id-form', 'r', 'created', '1.0', '{}', connections_current ())$$, '23514', NULL, 'NaN is not an ID');
SELECT
  throws_ok ($$INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id) VALUES ('Infinity', 'qa-id-form', 'r', 'created', '1.0', '{}', connections_current ())$$, '23514', NULL, 'Infinity is not an ID');
SELECT
  throws_ok ($$INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id) VALUES (0, 'qa-id-form', 'r', 'created', '1.0', '{}', connections_current ())$$, '23514', NULL, '0 is not an ID');
SELECT
  throws_ok ($$INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id) VALUES (-1, 'qa-id-form', 'r', 'created', '1.0', '{}', connections_current ())$$, '23514', NULL, 'a negative number is not an ID');
-- An ID above 2^53 keeps each digit as text.
SELECT
  IS (event_id_text (9007199254740993.0), '9007199254740993', 'the text form of an ID has no trailing zero and keeps each digit');
SELECT
  IS (pg_catalog.jsonb_typeof(event_notification_form (9007199254740993, 'qa-id-form', 'r', 'created', '1.0', '{}', '["g"]', 1) -> 0),
    'string',
    'the notification form gives the ID as text');
SELECT
  IS (event_notification_form (9007199254740993, 'qa-id-form', 'r', 'created', '1.0', '{}', '["g"]', 1) ->> 0,
    '9007199254740993',
    'the notification form keeps each digit of the ID');
SELECT
  results_eq ($$SELECT pg_catalog.jsonb_typeof(n.payload -> 0) FROM consumer_queues_notifications (9007199254740993, 'qa-id-form', 'r', 'created', '1.0', '{}', '{"g":"9007199254740995"}') AS n$$, ARRAY['string'], 'the notification of a consumer gives the ID as text');
SELECT
  IS (consumers_unregistered_notification ('g', 9007199254740995, 9007199254740993, 9007199254740997) ->> 'consumer_id',
    '9007199254740995',
    'the unregistration notification gives the IDs as text');
-- The JSON keys of an assignment pass are sorted as numbers. Two groups wait for one event each,
-- and the two IDs are on both sides of the next power of ten above the IDs of the setup, so
-- their text order is the reverse of their order (P - 1 and P + 1).
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-id-form-recent","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-id-order","event":"a","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-id-order","event":"b","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-id-order-a', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-id-order-a","aggregate":"qa-id-order","event":"a","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-id-order-b', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-id-order-b","aggregate":"qa-id-order","event":"b","version":"1.0"}'::JSONB);
CREATE TEMPORARY TABLE qa_id_form_order
(
  name TEXT,
  event_id NUMERIC
);
SELECT
  pg_catalog.setval
  (
    'log_event_id',
    (
      SELECT
        pg_catalog.power(10::NUMERIC, pg_catalog.length(s.last_value::TEXT))::BIGINT - 2 FROM log_event_id AS s
    ), TRUE
  );
DO $$
DECLARE
  published NUMERIC;
BEGIN
  -- No group has a consumer, so each event waits. Its "event queued" takes the next ID.
  CALL log_insert_and_queue ('qa-id-order', '1', 'a', '1.0', '{}', published);
  INSERT INTO qa_id_form_order
    VALUES ('a', published);
  published := NULL;
  CALL log_insert_and_queue ('qa-id-order', '2', 'b', '1.0', '{}', published);
  INSERT INTO qa_id_form_order
    VALUES ('b', published);
END;
$$;
SELECT
  ok
  (
    (
      SELECT
        a.event_id < b.event_id
        AND a.event_id::TEXT > b.event_id::TEXT
      FROM
        qa_id_form_order a,
        qa_id_form_order b
      WHERE
        a.name = 'a'
        AND b.name = 'b'
    ),
      'the two IDs cross a power of ten, so their text order is the reverse of their order'
  );
-- One free consumer in each group, then one pass for both groups.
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
  pg_catalog.unnest(ARRAY['1000000000301', '1000000000302'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, pg_session_user)
  VALUES ('qa-id-order-a', 1000000000301, pg_catalog.now(), SESSION_USER),
  ('qa-id-order-b', 1000000000302, pg_catalog.now(), SESSION_USER);
SELECT
  consumer_queues_assign_waiting (ARRAY['qa-id-order-a', 'qa-id-order-b']);
SELECT
  results_eq ($$SELECT e.event_body ->> 'event_id' FROM log AS e WHERE e.event = 'event assigned' AND e.event_body #>> '{consumer_group_names,0}' LIKE 'qa-id-order-%' ORDER BY e.event_id$$, $$SELECT o.event_id::TEXT FROM qa_id_form_order AS o ORDER BY o.event_id$$, 'the pass assigns the waiting events in the order of their IDs, not of their text');
-- Events whose times are not in ID order. The statistics read the time, so an event with an
-- old time and a high ID is not in a recent day or week.
-- The late event is between two recent events, so the search of the lower bound ends below it,
-- and only the filter on the time keeps it out.
INSERT INTO log (event_id, aggregate, root, event, version, event_body, recorded_at)
  VALUES (pg_catalog.nextval('log_event_id'), 'qa-id-form-recent', 'before', 'created', '1.0', '{}', pg_catalog.now());
INSERT INTO log (event_id, aggregate, root, event, version, event_body, recorded_at)
  VALUES (pg_catalog.nextval('log_event_id'), 'qa-id-form', 'late', 'created', '1.0', '{}', pg_catalog.now() - INTERVAL '30 days');
INSERT INTO log (event_id, aggregate, root, event, version, event_body, recorded_at)
  VALUES (pg_catalog.nextval('log_event_id'), 'qa-id-form-recent', 'after', 'created', '1.0', '{}', pg_catalog.now());
SELECT
  ok
  (
    (
      SELECT
        event_id_lower_bound (pg_catalog.now() - INTERVAL '7 days') <= l.event_id
      FROM
        log AS l
      WHERE
        l.aggregate = 'qa-id-form'
        AND l.root = 'late'
    ),
      'the lower bound of the recent days is at or below the late event, so the filter on the time decides'
  );
SELECT
  is_empty ($$SELECT * FROM statistics_read_events (7) AS s WHERE s.aggregate = 'qa-id-form'$$, 'an event with a high ID and an old time is not in the recent days');
SELECT
  is_empty ($$SELECT * FROM statistics_read_log_growth (1) AS g WHERE g.week < (pg_catalog.date_trunc('week', pg_catalog.now() AT TIME ZONE 'UTC'))::DATE$$, 'an event with a high ID and an old time is not in the weeks of the log growth');
SELECT
  finish ();
ROLLBACK;
