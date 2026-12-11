BEGIN;
SELECT
  plan (16);
-- Each event has the root of the instance that it is about (RFC 0044). System events get the
-- root of the object that they are about.
CALL log_insert_with_retry ('system contract', 'qa-ignored', 'contract registered', '1.0', '{"aggregate":" QA-Roots ","event":"Created","schema":{"type":"object"}}'::JSONB, NULL);
SELECT
  results_eq ($$SELECT root FROM log WHERE aggregate = 'system contract' AND event_body ->> 'aggregate' = 'qa-roots'$$, ARRAY['qa-roots.created.1.0'], 'the system sets the root of a contract registration from its allocated version');
SELECT
  lives_ok ($$CALL log_insert_with_retry ('qa-roots', '123', 'created', '1.0', '{}'::JSONB, NULL)$$, 'a domain event is appended with its root');
SELECT
  results_eq ($$SELECT e.root FROM log AS e WHERE e.aggregate = 'qa-roots' AND e.event = 'created'$$, ARRAY['123'], 'the log stores the root as given');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('qa-roots', '', 'created', '1.0', '{}'::JSONB, NULL)$$, '23514', NULL, 'an empty root is rejected');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('qa-roots', NULL, 'created', '1.0', '{}'::JSONB, NULL)$$, '23502', NULL, 'a domain event needs a root');
SELECT
  results_eq ($$SELECT r.root FROM log AS e, event_read (e.event_id) AS r WHERE e.aggregate = 'qa-roots'$$, ARRAY['123'], 'a reader gets the root with the event');
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.bool_and(e.root = e.event_body ->> 'name')
      FROM
        log AS e
      WHERE
        e.aggregate = 'system derived behavior'
    ), 'the root of each structure event is the name of its object'
  );
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.bool_and(e.root = e.event_id::TEXT)
      FROM
        log AS e
      WHERE
        e.aggregate = 'system connection'
        AND e.event = 'connection registered'
    ),
      'the root of a connection registered event is its own ID, the connection ID'
  );
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-other', 'consumer group subscription registered', '1.0', '{"consumer_group_name":" QA-Roots ","aggregate":"qa-roots","event":"created","version":"1.0"}'::JSONB, NULL)$$, '22023', 'the root of consumer group subscription registered is qa-roots, not qa-other', 'a coordination event with the root of another group is rejected');
SELECT
  lives_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-roots', 'consumer group subscription registered', '1.0', '{"consumer_group_name":" QA-Roots ","aggregate":"qa-roots","event":"created","version":"1.0"}'::JSONB, NULL)$$, 'a coordination event has the normalized group name as its root');
SELECT
  lives_ok ($$CALL log_insert_and_queue_with_retry ('qa-roots', '124', 'created', '1.0', '{}'::JSONB, NULL)$$, 'a publication to a subscribed group is queued');
SELECT
  results_eq ($$SELECT q.root = q.event_body ->> 'event_id', q.event_body ->> 'event_id' = p.event_id::TEXT FROM log AS q JOIN log AS p ON p.aggregate = 'qa-roots' AND p.root = '124' WHERE q.aggregate = 'system consumer coordination' AND q.event = 'event queued' AND q.event_body ->> 'aggregate' = 'qa-roots'$$, $$VALUES (TRUE, TRUE)$$, 'the root of event queued is the ID of the queued event');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-other', 'schedule registered', '1.0', '{"schedule_name":" QA-Roots-Daily ","aggregate":"qa-roots","root":"125","event":"created","version":"1.0","body":{},"due_at":"2026-11-29T10:00:00Z","interval_seconds":86400}'::JSONB, NULL)$$, '22023', 'the root of schedule registered is qa-roots-daily, not qa-other', 'a schedule registration with another root is rejected');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-other', 'schedule removed', '1.0', '{"schedule_name":" QA-Roots-Daily "}'::JSONB, NULL)$$, '22023', 'the root of schedule removed is qa-roots-daily, not qa-other', 'a schedule removal with another root is rejected');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system derived behavior', 'qa_other', 'table created', '1.0', '{"name":"qa_roots","definition":"CREATE TABLE qa_roots (n INTEGER)"}'::JSONB, NULL)$$, '22023', 'the root of table created is qa_roots, not qa_other', 'a structure event with the root of another object is rejected');
CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-roots","event":"removable","schema":{}}'::JSONB, NULL);
CALL log_insert_with_retry ('system contract', 'qa-ignored', 'contract removed', '1.0', '{"aggregate":" QA-Roots ","event":"Removable","version":"1.0"}'::JSONB, NULL);
SELECT
  results_eq ($$SELECT root FROM log WHERE aggregate = 'system contract' AND event = 'contract removed' AND event_body ->> 'event' = 'Removable'$$, ARRAY['qa-roots.removable.1.0'], 'the system sets the root of a contract removal from its body, normalized');
SELECT
  finish ();
ROLLBACK;
