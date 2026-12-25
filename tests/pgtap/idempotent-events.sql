BEGIN;
SELECT
  plan (33);
-- RFC 0057, question 4: an append of an event of an idempotent contract is skipped when its
-- root already has an event of the same aggregate and event name. The call returns the ID of
-- the event that exists, and publishes nothing.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"requested","idempotent":true,"schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"noted","schema":{"type":"object"}}'::JSONB);
SELECT
  results_eq ($$SELECT event, idempotent FROM contract WHERE aggregate = 'qa-idem' ORDER BY event$$, $$VALUES ('noted'::TEXT, FALSE), ('requested'::TEXT, TRUE)$$, 'the contract stores the idempotent property, and false is the default');
SELECT
  throws_like ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"bad","idempotent":"yes","schema":{"type":"object"}}'::JSONB)$$, '%invalid contract%', 'the idempotent property is a boolean');
INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
  VALUES ('qa-idem', 'qa-idem', '*', '*');
CREATE TEMPORARY TABLE qa_ids
(
  name TEXT NOT NULL,
  ids NUMERIC[]
);
CREATE FUNCTION pg_temp.qa_ids (wanted TEXT)
  RETURNS NUMERIC[]
  LANGUAGE sql
  AS $$
  SELECT
    q.ids
  FROM
    qa_ids AS q
  WHERE
    q.name = $1;
$$;
CREATE FUNCTION pg_temp.qa_count (wanted_root TEXT, wanted_event TEXT)
  RETURNS BIGINT
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.count(*)
  FROM
    log AS e
  WHERE
    e.aggregate = 'qa-idem'
    AND e.root = $1
    AND e.event = $2;
$$;
DO $$
DECLARE
  first_id NUMERIC;
  second_id NUMERIC;
  ids NUMERIC[];
BEGIN
  -- A single append, twice.
  CALL log_insert_with_retry ('qa-idem', 'single', 'requested', '1.0', '{"n":1}'::JSONB, first_id);
  CALL log_insert_with_retry ('qa-idem', 'single', 'requested', '1.0', '{"n":2}'::JSONB, second_id);
  INSERT INTO qa_ids
    VALUES ('single', ARRAY[first_id, second_id]);
  -- Another root.
  CALL log_insert_with_retry ('qa-idem', 'other', 'requested', '1.0', '{"n":3}'::JSONB, first_id);
  INSERT INTO qa_ids
    VALUES ('other', ARRAY[first_id]);
  -- A contract that is not idempotent.
  CALL log_insert_with_retry ('qa-idem', 'single', 'noted', '1.0', '{}'::JSONB, first_id);
  CALL log_insert_with_retry ('qa-idem', 'single', 'noted', '1.0', '{}'::JSONB, second_id);
  INSERT INTO qa_ids
    VALUES ('plain', ARRAY[first_id, second_id]);
  -- The queue form, twice.
  CALL log_insert_and_queue_with_retry ('qa-idem', 'queued', 'requested', '1.0', '{"n":4}'::JSONB, first_id);
  CALL log_insert_and_queue_with_retry ('qa-idem', 'queued', 'requested', '1.0', '{"n":5}'::JSONB, second_id);
  INSERT INTO qa_ids
    VALUES ('queue', ARRAY[first_id, second_id]);
  -- The due form after the queue form, on the same root.
  CALL log_insert_and_queue_due_with_retry ('qa-idem', 'queued', 'requested', '1.0', '{"n":6}'::JSONB, '2030-01-01 10:00+00', NULL, second_id);
  INSERT INTO qa_ids
    VALUES ('due', ARRAY[second_id]);
  -- The batch forms: two equal items in one batch, and an item whose root has the event.
  CALL log_insert_batch_with_retry ('qa-idem', ARRAY['b1', 'b1', 'single', 'b2'], 'requested', '1.0', ARRAY['{"n":7}', '{"n":8}', '{"n":9}', '{"n":10}']::JSONB[], ids);
  INSERT INTO qa_ids
    VALUES ('batch', ids);
  CALL log_insert_and_queue_batch_with_retry ('qa-idem', ARRAY['p1', 'p1', 'queued'], 'requested', '1.0', ARRAY['{"n":11}', '{"n":12}', '{"n":13}']::JSONB[], ids);
  INSERT INTO qa_ids
    VALUES ('publish batch', ids);
  CALL log_insert_and_queue_due_batch_with_retry ('qa-idem', ARRAY['d1', 'd1'], 'requested', '1.0', ARRAY['{"n":14}', '{"n":15}']::JSONB[], ARRAY['2030-01-01 10:00+00', '2030-01-01 11:00+00']::TIMESTAMPTZ[], NULL, ids);
  INSERT INTO qa_ids
    VALUES ('due batch', ids);
END;
$$;
-- The single append
SELECT
  IS ((pg_temp.qa_ids ('single'))[2],
    (pg_temp.qa_ids ('single'))[1],
    'a repeated idempotent append returns the ID of the event that exists, with no error');
SELECT
  IS (pg_temp.qa_count ('single', 'requested'),
    1::BIGINT,
    'a repeated idempotent append stores no second event');
SELECT
  IS
  (
    (
      SELECT
        e.event_body
      FROM
        log AS e
      WHERE
        e.event_id = (pg_temp.qa_ids ('single'))[1]
    ),
      '{"n":1}'::JSONB,
      'the event that exists keeps its body'
  );
SELECT
  isnt ((pg_temp.qa_ids ('other'))[1], (pg_temp.qa_ids ('single'))[1], 'another root gets its own event');
SELECT
  ok ((pg_temp.qa_ids ('plain'))[1] <> (pg_temp.qa_ids ('plain'))[2]
    AND pg_temp.qa_count ('single', 'noted') = 2,
    'an event that is not idempotent is appended each time, also on a root with an idempotent event');
-- The queue and due forms
SELECT
  IS ((pg_temp.qa_ids ('queue'))[2],
    (pg_temp.qa_ids ('queue'))[1],
    'a repeated publication returns the ID of the event that exists');
SELECT
  IS ((pg_temp.qa_ids ('due'))[1],
    (pg_temp.qa_ids ('queue'))[1],
    'the due form gives the same ID');
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.count(*)
      FROM
        log AS e
      WHERE
        e.event = 'event queued'
        AND e.event_body ->> 'event_id' = (pg_temp.qa_ids ('queue'))[1]::TEXT
    ),
      1::BIGINT,
      'a skipped publication queues nothing'
  );
SELECT
  IS (pg_temp.qa_count ('queued', 'requested'),
    1::BIGINT,
    'the queue and due forms store one event');
-- The batch forms
SELECT
  ok ((pg_temp.qa_ids ('batch'))[1] = (pg_temp.qa_ids ('batch'))[2]
    AND (pg_temp.qa_ids ('batch'))[3] = (pg_temp.qa_ids ('single'))[1]
    AND (pg_temp.qa_ids ('batch'))[4] <> (pg_temp.qa_ids ('batch'))[1],
    'in a batch, two equal idempotent items give the ID of the first, and an item whose root has the event gives that ID');
SELECT
  IS (pg_catalog.cardinality(pg_temp.qa_ids ('batch')),
    4,
    'a batch returns one ID for each item');
SELECT
  ok ((pg_temp.qa_ids ('publish batch'))[1] = (pg_temp.qa_ids ('publish batch'))[2]
    AND (pg_temp.qa_ids ('publish batch'))[3] = (pg_temp.qa_ids ('queue'))[1]
    AND pg_temp.qa_count ('p1', 'requested') = 1,
    'the publish batch follows the same rule');
SELECT
  ok ((pg_temp.qa_ids ('due batch'))[1] = (pg_temp.qa_ids ('due batch'))[2]
    AND pg_temp.qa_count ('d1', 'requested') = 1,
    'the due batch follows the same rule');
SELECT
  IS
  (
    (
      SELECT
        pg_catalog.count(*)
      FROM
        log AS e
      WHERE
        e.event = 'event queued'
        AND e.event_body ->> 'event_id' = (pg_temp.qa_ids ('publish batch'))[1]::TEXT
    ),
      1::BIGINT,
      'a skipped item of a publish batch is not queued again'
  );
-- Another version of the same event counts: the check compares the aggregate and the event.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"requested","change":"major","idempotent":true,"schema":{"type":"object"}}'::JSONB);
DO $$
DECLARE
  appended NUMERIC;
BEGIN
  CALL log_insert_with_retry ('qa-idem', 'single', 'requested', '2.0', '{}'::JSONB, appended);
  INSERT INTO qa_ids
    VALUES ('version', ARRAY[appended]);
END;
$$;
SELECT
  IS ((pg_temp.qa_ids ('version'))[1],
    (pg_temp.qa_ids ('single'))[1],
    'an append of another version returns the event that the root has');
-- A plain insert is a live append too. Without the event, the root gets it.
SELECT
  lives_ok ($$INSERT INTO log (aggregate, root, event, version, event_body) VALUES ('qa-idem', 'insert', 'requested', '1.0', '{}')$$, 'a first insert stores the event');
SELECT
  IS (pg_temp.qa_count ('insert', 'requested'),
    1::BIGINT,
    'the root has the event');
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('qa-idem', 'insert', 'requested', '1.0', '{}');
SELECT
  IS (pg_temp.qa_count ('insert', 'requested'),
    1::BIGINT,
    'a second insert is skipped');
-- A replay gives the stored connection. Onto a state that records the event, it fails, and does
-- not skip (ADR B02).
SELECT
  throws_ok ($$INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id) SELECT e.event_id, e.aggregate, e.root, e.event, e.version, e.event_body, e.connection_id FROM log AS e WHERE e.event_id = (pg_temp.qa_ids ('single'))[1]$$, '23505', NULL, 'a replay of an idempotent event onto a state that records it fails');
-- The property belongs to the aggregate and the event name, in all versions. A new version
-- without it takes the value of the registered versions, and a different value is refused.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"requested","change":"minor","schema":{"type":"object"}}'::JSONB);
SELECT
  results_eq ($$SELECT c.idempotent, (e.event_body ->> 'idempotent')::BOOLEAN FROM contract AS c JOIN log AS e ON e.aggregate = 'system contract' AND e.root = 'qa-idem.requested.2.1' WHERE c.aggregate = 'qa-idem' AND c.event = 'requested' AND c.version = '2.1'$$, $$VALUES (TRUE, TRUE)$$, 'a new version without the property takes it from the registered versions, and its body stores it');
SELECT
  throws_ok ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"requested","change":"major","idempotent":false,"schema":{"type":"object"}}'::JSONB)$$, '22023', NULL, 'a new version of an idempotent contract cannot be not idempotent');
SELECT
  throws_ok ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"noted","change":"minor","idempotent":true,"schema":{"type":"object"}}'::JSONB)$$, '22023', NULL, 'a new version of a contract that is not idempotent cannot be idempotent');
SELECT
  lives_ok ($$CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"requested","change":"minor","idempotent":true,"schema":{"type":"object"}}'::JSONB)$$, 'a new version can repeat the value of the registered versions');
-- After the removal of all versions, a registration sets the property again.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"once","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa-idem","event":"once","version":"1.0"}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"once","change":"major","idempotent":true,"schema":{"type":"object"}}'::JSONB);
SELECT
  results_eq ($$SELECT version, idempotent FROM contract WHERE aggregate = 'qa-idem' AND event = 'once'$$, $$VALUES ('2.0'::TEXT, TRUE)$$, 'after the removal of all versions, a registration sets the property again');
-- A stale session cache can keep the flag of a removed contract. A skip then needs the contract
-- row, so the foreign key rejects the event, and the append does not succeed as a skip. The
-- test puts the stale entries in the caches, as another session would keep them.
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"gone","idempotent":true,"schema":{"type":"object"}}'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('qa-idem', 'gone', 'gone', '1.0', '{}');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-idem","event":"gone","change":"major","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system contract', NULL, 'contract removed', '1.0', '{"aggregate":"qa-idem","event":"gone","version":"2.0"}'::JSONB);
DO $$
const key = ['qa-idem', 'gone', '2.0'].join('\u001f');
globalThis.provisionalValidators?.delete(key);
(globalThis.cachedSchemaValidators ??= new Map()).set(key, () => null);
(globalThis.cachedIdempotentContracts ??= new Map()).set(key, true);
$$
LANGUAGE plv8;
SELECT
  throws_ok ($$INSERT INTO log (aggregate, root, event, version, event_body) VALUES ('qa-idem', 'gone', 'gone', '2.0', '{}')$$, '23503', NULL, 'with a stale cache, an append of a removed idempotent contract fails on the foreign key, and is not skipped');
DO $$
const key = ['qa-idem', 'gone', '2.0'].join('\u001f');
globalThis.cachedSchemaValidators.delete(key);
globalThis.cachedIdempotentContracts.delete(key);
$$
LANGUAGE plv8;
-- A schedule of an idempotent event: the root already has the event, with another version
-- and body. The run is skipped, records the skip, names the event that exists, and the
-- schedule still goes on to its next run.
CALL log_insert ('system consumer coordination', 'qa-idem-schedule', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-idem-schedule', 'aggregate', 'qa-idem', 'root', 'single', 'event', 'requested', 'version', '2.1', 'body', '{"n":99}'::JSONB, 'due_at', pg_catalog.to_char(pg_catalog.timezone('UTC', pg_catalog.now() - INTERVAL '90 minutes'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'interval_seconds', 3600));
DO $$
DECLARE
  first_id NUMERIC;
  second_id NUMERIC;
BEGIN
  CALL schedules_run ('qa-idem-schedule', pg_catalog.now(), first_id);
  CALL schedules_run ('qa-idem-schedule', pg_catalog.now(), second_id);
  INSERT INTO qa_ids
    VALUES ('schedule', ARRAY[first_id, second_id]);
END;
$$;
SELECT
  ok ((pg_temp.qa_ids ('schedule'))[1] = (pg_temp.qa_ids ('single'))[1]
    AND (pg_temp.qa_ids ('schedule'))[2] = (pg_temp.qa_ids ('single'))[1]
    AND pg_temp.qa_count ('single', 'requested') = 1,
    'each run of a schedule of an idempotent event gives the event that the root has, and stores no second event');
SELECT
  results_eq ($$SELECT e.event_body ->> 'event_id', (e.event_body ->> 'skipped')::BOOLEAN FROM log AS e WHERE e.event = 'schedule run' AND e.event_body ->> 'schedule_event_id' = (SELECT s.schedule_event_id::TEXT FROM schedules AS s WHERE s.schedule_name = 'qa-idem-schedule') ORDER BY e.event_id$$, $$SELECT (pg_temp.qa_ids ('single'))[1]::TEXT, TRUE FROM pg_catalog.generate_series(1, 2)$$, 'schedule run records each skip');
SELECT
  IS
  (
    (
      SELECT
        s.schedule_next_due_at
      FROM
        schedules AS s
      WHERE
        s.schedule_name = 'qa-idem-schedule'
    ), pg_catalog.date_trunc('microseconds', pg_catalog.now() - INTERVAL '90 minutes') + INTERVAL '2 hours', 'a skipped run moves the schedule on to its next run'
  );
-- A schedule of an idempotent event on a new root: run 1 appends the event, and run 2 is
-- skipped and gives the event of run 1. A schedule of a normal event appends in each run, and
-- never records a skip.
CALL log_insert ('system consumer coordination', 'qa-idem-schedule-new', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-idem-schedule-new', 'aggregate', 'qa-idem', 'root', 'scheduled', 'event', 'requested', 'version', '2.1', 'body', '{"n":100}'::JSONB, 'due_at', pg_catalog.to_char(pg_catalog.timezone('UTC', pg_catalog.now() - INTERVAL '90 minutes'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'interval_seconds', 3600));
CALL log_insert ('system consumer coordination', 'qa-idem-schedule-plain', 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-idem-schedule-plain', 'aggregate', 'qa-idem', 'root', 'scheduled', 'event', 'noted', 'version', '1.0', 'body', '{}'::JSONB, 'due_at', pg_catalog.to_char(pg_catalog.timezone('UTC', pg_catalog.now() - INTERVAL '90 minutes'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'interval_seconds', 3600));
DO $$
DECLARE
  first_id NUMERIC;
  second_id NUMERIC;
BEGIN
  CALL schedules_run ('qa-idem-schedule-new', pg_catalog.now(), first_id);
  CALL schedules_run ('qa-idem-schedule-new', pg_catalog.now(), second_id);
  INSERT INTO qa_ids
    VALUES ('schedule new', ARRAY[first_id, second_id]);
  CALL schedules_run ('qa-idem-schedule-plain', pg_catalog.now(), first_id);
  CALL schedules_run ('qa-idem-schedule-plain', pg_catalog.now(), second_id);
  INSERT INTO qa_ids
    VALUES ('schedule plain', ARRAY[first_id, second_id]);
END;
$$;
SELECT
  ok ((pg_temp.qa_ids ('schedule new'))[1] IS NOT NULL
    AND (pg_temp.qa_ids ('schedule new'))[2] = (pg_temp.qa_ids ('schedule new'))[1]
    AND pg_temp.qa_count ('scheduled', 'requested') = 1,
    'run 1 of a schedule of an idempotent event on a new root appends the event, and run 2 gives that event');
SELECT
  results_eq ($$SELECT (e.event_body ->> 'event_id')::NUMERIC, e.event_body -> 'skipped' FROM log AS e WHERE e.event = 'schedule run' AND e.event_body ->> 'schedule_event_id' = (SELECT s.schedule_event_id::TEXT FROM schedules AS s WHERE s.schedule_name = 'qa-idem-schedule-new') ORDER BY e.event_id$$, $$VALUES ((pg_temp.qa_ids ('schedule new'))[1], NULL::JSONB), ((pg_temp.qa_ids ('schedule new'))[1], 'true'::JSONB)$$, 'schedule run of an append has no skipped key, and the next run records the skip with the ID of the append');
SELECT
  ok
  (
    (pg_temp.qa_ids ('schedule plain'))[1] <> (pg_temp.qa_ids ('schedule plain'))[2]
    AND pg_temp.qa_count ('scheduled', 'noted') = 2
    AND NOT EXISTS
    (
      SELECT
      FROM
        log AS e
      WHERE
        e.event = 'schedule run'
        AND e.event_body ->> 'schedule_event_id' =
        (
          SELECT
            s.schedule_event_id::TEXT
          FROM
            schedules AS s
          WHERE
            s.schedule_name = 'qa-idem-schedule-plain'
        )
          AND e.event_body ? 'skipped'
    ),
        'a schedule of a normal event appends in each run, and never records a skip'
  );
SELECT
  finish ();
ROLLBACK;
