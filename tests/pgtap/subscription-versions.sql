BEGIN;
SELECT
  plan (34);
-- Subscriptions match aggregates and events with ltree patterns, and their routes are
-- resolved at registration (RFC 0038). Versions are matched as paths too (RFC 0039).
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-version-filter'::TEXT, 'event', 'created'::TEXT, 'schema', '{"type":"object"}'::JSONB));
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-version-filter'::TEXT, 'event', 'created'::TEXT, 'change', 'major'::TEXT, 'schema', '{"type":"object"}'::JSONB));
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-version-filter'::TEXT, 'event', 'created later'::TEXT, 'schema', '{"type":"object"}'::JSONB));
CREATE FUNCTION pg_temp.qa_groups (aggregate TEXT, event TEXT, version TEXT)
  RETURNS TEXT[]
  LANGUAGE sql
  AS $$
  SELECT
    COALESCE(pg_catalog.array_agg(g.consumer_group_name ORDER BY g.consumer_group_name), '{}')
  FROM
    list_consumer_groups_of_event ($1, $2, $3) AS g;
$$;
SELECT
  lives_ok ($$INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
VALUES (' BILLING ', ' QA-VERSION-FILTER ', ' Created ', '1.0')$$, 'a subscription with surrounding spaces and upper case is accepted');
SELECT
  results_eq ($$SELECT consumer_group_name, aggregate_pattern, event_pattern FROM consumer_groups WHERE consumer_group_name = 'billing'$$, $$VALUES ('billing', 'qa-version-filter', 'created')$$, 'the group and both patterns are normalized');
SELECT
  throws_ok ($$INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
VALUES ('billing', 'qa-version-filter', 'created', '1.0')$$, '23505', NULL, 'a duplicate subscription is rejected');
SELECT
  throws_ok ($$INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern)
VALUES ('missing', 'qa-version-filter', 'created')$$, '23502', NULL, 'the version is required');
SELECT
  throws_ok ($$INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
VALUES ('version', 'qa-version-filter', 'created', '2.[')$$, NULL, NULL, 'an invalid version pattern is rejected');
SELECT
  throws_ok ($$INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
VALUES ('blank', 'qa-version-filter', E' \t ', '1.0')$$, '23514', NULL, 'a blank pattern is rejected');
SELECT
  throws_ok ($$INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
VALUES ('invalid', 'qa-version-filter', 'created[', '1.0')$$, NULL, NULL, 'an invalid pattern is rejected');
SELECT
  throws_ok ($$INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
VALUES ('one-label', 'qa-version-filter', 'created', '2')$$, '23514', NULL, 'a version pattern of one label matches no version, so it is rejected');
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  VALUES ('billing', 'qa-version-filter', 'created', '2.0'),
  ('shipping', 'qa-version-filter', 'created', '2.0'),
  ('below', 'qa-version-filter', 'created.*', '1.0'),
  ('one-word', 'qa-version-filter', 'created.*{1}', '1.0'),
  ('either', 'qa-version-filter', 'created|deleted', '1.0'),
  ('prefix', 'qa-version*', 'created', '1.0'),
  ('spaced', 'qa-version-filter', 'created  later', '1.0'),
  ('billing', 'qa-version-filter', 'created|later', '1.0'),
  ('operators', 'qa-version-filter', ' Created | Deleted ', '1.0');
SELECT
  IS
  (
    (
      SELECT
        event_pattern
      FROM
        consumer_groups
      WHERE
        consumer_group_name = 'operators'
    ), 'created|deleted', 'spaces next to an operator are dropped, not made dots'
  );
SELECT
  throws_ok ($$UPDATE consumer_groups SET event_pattern = 'deleted' WHERE consumer_group_name = 'operators'$$, '55000', 'subscriptions cannot be updated', 'a subscription cannot be updated, because its routes would not follow');
DELETE FROM consumer_groups
WHERE consumer_group_name = 'operators';
SELECT
  IS (pg_temp.qa_groups ('qa-version-filter', 'created', '1.0'),
    ARRAY['below', 'billing', 'either', 'prefix'],
    'version 1 of created: exact, below, alternatives and an aggregate prefix, and billing once');
SELECT
  IS (pg_temp.qa_groups ('qa-version-filter', 'created', '2.0'),
    ARRAY['billing', 'shipping'],
    'the version must be equal');
SELECT
  IS (pg_temp.qa_groups ('qa-version-filter', 'created later', '1.0'),
    ARRAY['below', 'one-word', 'spaced'],
    'created later: the name is a path, and spaces in a pattern are dots');
SELECT
  IS
  (
    (
      SELECT
        event_pattern
      FROM
        consumer_groups
      WHERE
        consumer_group_name = 'spaced'
    ), 'created.later', 'a pattern is stored in its canonical text'
  );
-- A subscription before its contract gets its route when the contract is registered.
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  VALUES ('future', 'qa-future', 'future.*', '1.0');
SELECT
  IS (pg_temp.qa_groups ('qa-future', 'future event', '1.0'),
    '{}'::TEXT[],
    'no route before the contract');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-future'::TEXT, 'event', 'future event'::TEXT, 'schema', '{"type":"object"}'::JSONB));
SELECT
  IS (pg_temp.qa_groups ('qa-future', 'future event', '1.0'),
    ARRAY['future'],
    'the contract registration adds the route');
CALL log_insert ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa-future","event":"future event","version":"1.0"}'::JSONB);
SELECT
  is_empty ($$SELECT FROM consumer_group_routes WHERE aggregate = 'qa-future'$$, 'a removed contract takes its routes');
-- System aggregates are never published, so they get no routes.
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  VALUES ('everything', '*', '*', '1.0');
SELECT
  ok
  (
    (
      SELECT
        pg_catalog.bool_and(NOT aggregate_is_system (aggregate))
        AND COUNT(*) > 0
      FROM
        consumer_group_routes
      WHERE
        consumer_group_name = 'everything'
    ), 'a pattern for every aggregate routes no system aggregate'
  );
SELECT
  ok (NOT has_function_privilege('writer_log', 'list_consumer_groups_of_event(TEXT,TEXT,TEXT)', 'EXECUTE'),
    'the lookup is internal');
-- Through the events.
SELECT
  lives_ok ($$CALL log_insert_with_retry('system consumer coordination', 'audit', 'consumer group subscription registered', '1.0',
'{"consumer_group_name":" AUDIT ","aggregate":" QA-VERSION-FILTER ","event":" Created.* ","version":"2.0"}'::JSONB, NULL)$$, 'a registration accepts patterns with spaces and upper case');
SELECT
  IS (pg_temp.qa_groups ('qa-version-filter', 'created', '2.0'),
    ARRAY['audit', 'billing', 'shipping'],
    'the registered subscription is routed');
SELECT
  lives_ok ($$CALL log_insert_with_retry('system consumer coordination', 'audit', 'consumer group subscription removed', '1.0',
'{"consumer_group_name":"audit","aggregate":"qa-version-filter","event":"*","version":"2.0"}'::JSONB, NULL)$$, 'a removal with another pattern succeeds');
SELECT
  IS (pg_temp.qa_groups ('qa-version-filter', 'created', '2.0'),
    ARRAY['audit', 'billing', 'shipping'],
    'and removes nothing');
SELECT
  lives_ok ($$CALL log_insert_with_retry('system consumer coordination', 'audit', 'consumer group subscription removed', '1.0',
'{"consumer_group_name":" audit ","aggregate":"qa-version-filter","event":" CREATED.* ","version":"2.0"}'::JSONB, NULL)$$, 'a removal with the same pattern in another spelling succeeds');
SELECT
  IS (pg_temp.qa_groups ('qa-version-filter', 'created', '2.0'),
    ARRAY['billing', 'shipping'],
    'and removes the subscription with its routes');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', 'invalid', 'consumer group subscription registered', '1.0',
'{"consumer_group_name":"invalid","aggregate":"qa-version-filter","event":"created[","version":"2.0"}'::JSONB)$$, NULL, NULL, 'a registration with an invalid pattern is rejected');
SELECT
  is_empty ($$SELECT FROM log WHERE aggregate = 'system consumer coordination' AND event_body ->> 'consumer_group_name' = 'invalid'$$, 'a failed registration rolls back its coordination event');
SELECT
  throws_like ($$CALL log_insert ('system consumer coordination', 'missing', 'consumer group subscription registered', '1.0',
'{"consumer_group_name":"missing","aggregate":"qa-version-filter","event":"created"}'::JSONB)$$, '%invalid contract%', 'a registration needs the version');
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  VALUES ('major-two', 'qa-version-filter', 'created', '2.*');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-version-filter'::TEXT, 'event', 'created'::TEXT, 'change', 'minor'::TEXT, 'schema', '{"type":"object"}'::JSONB));
SELECT
  IS (pg_temp.qa_groups ('qa-version-filter', 'created', '2.1'),
    ARRAY['major-two'],
    'a version pattern routes a later minor version, and an exact version does not');
SELECT
  IS (pg_temp.qa_groups ('qa-version-filter', 'created', '1.0'),
    ARRAY['below', 'billing', 'either', 'everything', 'prefix'],
    'a version pattern of another major version does not match');
DELETE FROM consumer_groups
WHERE consumer_group_name = 'major-two';
SELECT
  lives_ok ($$CALL log_insert_and_queue_with_retry('qa-version-filter', '1', 'created', '2.0', '{}'::JSONB, NULL)$$, 'publish version 2 of created');
SELECT
  results_eq ($$SELECT queue.consumer_group_name FROM consumer_queues AS queue
INNER JOIN log AS e ON e.event_id = queue.event_id
WHERE e.aggregate = 'qa-version-filter' AND e.version = '2.0' ORDER BY queue.consumer_group_name$$, ARRAY['billing', 'shipping']::TEXT[], 'the publication queues the routed groups');
SELECT
  lives_ok ($$CALL log_insert_with_retry('system consumer coordination', 'billing', 'consumer group subscription removed', '1.0',
'{"consumer_group_name":"billing","aggregate":"qa-version-filter","event":"created","version":"2.0"}'::JSONB, NULL)$$, 'remove the subscription of billing to version 2');
SELECT
  results_eq ($$SELECT queue.consumer_group_name FROM consumer_queues AS queue
INNER JOIN log AS e ON e.event_id = queue.event_id
WHERE e.aggregate = 'qa-version-filter' AND e.version = '2.0' ORDER BY queue.consumer_group_name$$, ARRAY['billing', 'shipping']::TEXT[], 'a removal keeps the queued work');
SELECT
  finish ();
ROLLBACK;
