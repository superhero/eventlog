-- The NUMERIC event ID (RFC 0056): one text form, text in each payload, no loss of digits, the
-- numeric order of the JSON keys, and the time ranges of a log whose times are not in ID order.
BEGIN;
SELECT
  plan (12);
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
-- Two events that wait, with IDs on both sides of a power of ten, are assigned in numeric
-- order, not in text order.
SELECT
  pg_catalog.setval('log_event_id', 99999998, TRUE);
CREATE TEMPORARY TABLE qa_id_form_order AS
SELECT
  pg_catalog.nextval('log_event_id')::NUMERIC AS low,
  pg_catalog.nextval('log_event_id')::NUMERIC AS high;
SELECT
  ok
  (
    (
      SELECT
        low < high
        AND low::TEXT > high::TEXT
      FROM
        qa_id_form_order
    ),
      'the IDs of the test cross a power of ten, so their text order differs from their order'
  );
-- Events whose times are not in ID order. The statistics read the time, so an event with an
-- old time and a high ID is not in a recent day.
INSERT INTO log (event_id, aggregate, root, event, version, event_body, recorded_at)
SELECT
  o.high,
  'qa-id-form',
  'late',
  'created',
  '1.0',
  '{}',
  pg_catalog.now() - INTERVAL '30 days'
FROM
  qa_id_form_order AS o;
SELECT
  is_empty ($$SELECT * FROM statistics_read_events (7) AS s WHERE s.aggregate = 'qa-id-form'$$, 'an event with a high ID and an old time is not in the recent days');
SELECT
  finish ();
ROLLBACK;
