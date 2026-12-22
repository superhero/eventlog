BEGIN;
SELECT
  plan (3);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-history","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert_and_queue ('qa-history', '1', 'created', '1.0', '{"n":0}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-history-group', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-history-group","aggregate":"qa-history","event":"created","version":"1.0"}'::JSONB);
DO $$
DECLARE
  published NUMERIC;
BEGIN
  FOR n IN 1..101 LOOP
    CALL log_insert_and_queue ('qa-history', '1', 'created', '1.0', pg_catalog.jsonb_build_object('n', n), published);
  END LOOP;
END;
$$;
SELECT
  results_eq ($$SELECT pg_catalog.min((l.event_body ->> 'n')::INTEGER), pg_catalog.count(*) FROM consumer_queues AS q INNER JOIN log AS l ON l.event_id = q.event_id WHERE q.consumer_group_name = 'qa-history-group'$$, $$VALUES (1, 101::BIGINT)$$, 'the event published before the registration is not queued for the group');
SELECT
  results_eq ($$SELECT event_id FROM consumer_queue_read_unassigned(group_filter => 'qa-history-group')$$, $$SELECT event_id FROM consumer_queues WHERE consumer_group_name = 'qa-history-group' ORDER BY event_id LIMIT 100$$, 'without a row limit, the list returns the 100 oldest of 101 events');
CALL log_insert ('system consumer coordination', 'qa-history-group', 'consumer group subscription removed', '1.0', '{"consumer_group_name":"qa-history-group","aggregate":"qa-history","event":"created","version":"1.0"}'::JSONB);
CALL log_insert_and_queue ('qa-history', '1', 'created', '1.0', '{"n":102}'::JSONB);
SELECT
  results_eq ($$SELECT pg_catalog.count(*), pg_catalog.max((l.event_body ->> 'n')::INTEGER) FROM consumer_queues AS q INNER JOIN log AS l ON l.event_id = q.event_id WHERE q.consumer_group_name = 'qa-history-group'$$, $$VALUES (101::BIGINT, 101)$$, 'after the removal of the subscription, the queued events remain, and the new event is not queued');
SELECT
  finish ();
ROLLBACK;
