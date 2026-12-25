-- RFC 0036, M6: a consumer can get one event in so many groups that the list alone does not
-- fit in a notification. The publication must still succeed (developer: the groups are then
-- null, and the consumer fetches them).
BEGIN;
SELECT
  plan (6);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-wide","event":"created","schema":{"type":"object"}}'::JSONB);
DO $$
DECLARE
  group_name TEXT;
  appended NUMERIC;
  me NUMERIC;
  channel TEXT;
BEGIN
  -- The test's own connection is the consumer, so it can read its own groups.
  CALL connections_identify (me, channel);
  -- 120 groups of 70 characters: the list alone is about 8,800 bytes.
  FOR n IN 1..120 LOOP
    group_name := 'qa-wide-' || pg_catalog.lpad(n::TEXT, 3, '0') || pg_catalog.repeat('g', 59);
    CALL log_insert ('system consumer coordination', group_name, 'consumer group subscription registered', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'aggregate', 'qa-wide', 'event', 'created', 'version', '1.0'), appended);
    CALL log_insert ('system consumer coordination', group_name, 'consumer registered', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'consumer_id', event_id_text (me)), appended, me);
  END LOOP;
END;
$$;
SELECT
  lives_ok ($$CALL log_insert_and_queue ('qa-wide', '1', 'created', '1.0', '{}'::JSONB)$$, 'a publication succeeds when the consumer''s groups do not fit in a notification');
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.jsonb_array_length(consumer_queue_read_groups (e.event_id))
      FROM
        log AS e
      WHERE
        e.aggregate = 'qa-wide'
    ), 120, 'the consumer reads its 120 groups for the event'
  );
SELECT
  ok (has_function_privilege('writer_log', 'consumer_queue_read_groups(NUMERIC)', 'EXECUTE')
    AND has_function_privilege('publisher_log', 'consumer_queue_read_groups(NUMERIC)', 'EXECUTE')
    AND NOT has_function_privilege('public', 'consumer_queue_read_groups(NUMERIC)', 'EXECUTE'),
    'writers and publishers can read their groups, PUBLIC cannot');
-- A wide consumer and a narrow consumer of one event: only the wide one gets null groups,
-- and both get the full form, because the narrow list fits.
CREATE TEMPORARY TABLE qa_payloads AS
SELECT
  n.consumer_id,
  n.payload
FROM
  consumer_queues_notifications
  (
    '1000000040961', 'qa-wide', '1', 'created', '1.0', '{"k":1}'::JSONB,
    (
      SELECT
        pg_catalog.jsonb_object_agg('qa-wide-' || pg_catalog.lpad(g::TEXT, 3, '0') || pg_catalog.repeat('g', 59), '1000000000208')
      FROM pg_catalog.generate_series(1, 120) AS g
    ) || '{"qa-narrow":"1000000000225"}'::JSONB
  ) AS n;
SELECT
  ok
  (
    (
      SELECT
        p.payload -> 7 = 'null'::JSONB
        AND pg_catalog.octet_length(p.payload::TEXT) < 8000
      FROM
        qa_payloads AS p
      WHERE
        p.consumer_id = '1000000000208'
    ), 'a consumer whose groups do not fit gets them as null, within the limit'
  );
SELECT
  IS
  (
    (
      SELECT
        p.payload
      FROM
        qa_payloads AS p
      WHERE
        p.consumer_id = '1000000000225'
    ), '["1000000040961", "qa-wide", "1", "created", "1.0", {"k": 1}, false, ["qa-narrow"], 1]'::JSONB, 'a narrow consumer keeps the full form and its groups, and a first assignment is attempt 1'
  );
-- RFC 0057: a recovered group gives its attempt number. A consumer gets the highest of its
-- groups, and a group without one is attempt 1.
SELECT
  results_eq ($$SELECT n.consumer_id, n.payload -> 8 FROM consumer_queues_notifications ('1000000040962', 'qa-wide', '1', 'created', '1.0', '{}'::JSONB, '{"g1":"1000000000225","g2":"1000000000225","g3":"1000000000226"}'::JSONB, '{"g1":2,"g2":4}'::JSONB) AS n ORDER BY 1$$, $$VALUES ('1000000000225'::NUMERIC, '4'::JSONB), ('1000000000226'::NUMERIC, '1'::JSONB)$$, 'the notification gives the highest attempt number of the consumer''s groups');
SELECT
  finish ();
ROLLBACK;
