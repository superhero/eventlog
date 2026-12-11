BEGIN;
SELECT
  plan (19);
-- A test has one connection, so each consumer is a stand-in connection (ADR B05).
-- qa stand-in connections: each points at a server process, so it stays open (RFC 0026).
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
  pg_catalog.unnest(ARRAY['00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
-- These cases test the ranking alone. A QA-only trigger selects a consumer for each queue
-- row inserted here, as the publish procedure does before it appends `event queued`.
CREATE FUNCTION qa_select_on_insert ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  NEW.consumer_id := consumer_queues_select_consumer (NEW.consumer_group_name);
  NEW.consumer_assigned_queued_event := CASE WHEN NEW.consumer_id IS NOT NULL THEN
    clock_timestamp()
  END;
  RETURN NEW;
END;
$$;
CREATE TRIGGER qa_select_on_insert
  BEFORE INSERT ON consumer_queues
  FOR EACH ROW
  EXECUTE FUNCTION qa_select_on_insert ();
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-assignment'::TEXT, 'event', 'created'::TEXT, 'schema', '{"type":"object"}'::JSONB));
INSERT INTO log (aggregate, root, event, version, event_body)
SELECT
  'qa-assignment',
  n::TEXT,
  'created',
  '1.0',
  jsonb_build_object('case_id', n)
FROM
  generate_series(1, 16) AS n;
CREATE TEMP TABLE qa_assignment_events AS
SELECT
  (event_body ->> 'case_id')::INTEGER AS case_id,
  event_id
FROM
  log
WHERE
  aggregate = 'qa-assignment';
CALL log_insert ('system consumer coordination', 'qa-other', 'consumer registered', '1.0', '{"consumer_group_name":"qa-other","consumer_id":"00000000-0000-0000-0000-000000000001"}'::JSONB, NULL, '00000000-0000-0000-0000-000000000001');
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-none',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 1;
SELECT
  results_eq ($$SELECT consumer_id IS NULL FROM consumer_queues WHERE consumer_group_name = 'qa-none' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 1)$$, ARRAY[TRUE], 'no consumers in the target group leaves the event queued');
SELECT
  results_eq ($$SELECT consumer_assigned_queued_event IS NULL AND consumer_confirmed_queued_event IS NULL AND consumer_finalized_queued_event IS NULL FROM consumer_queues WHERE consumer_group_name = 'qa-none' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 1)$$, ARRAY[TRUE], 'unassigned events have no lifecycle timestamps');
CALL log_insert ('system consumer coordination', 'qa-offline', 'consumer registered', '1.0', '{"consumer_group_name":"qa-offline","consumer_id":"00000000-0000-0000-0000-000000000000"}'::JSONB, NULL, '00000000-0000-0000-0000-000000000000');
CALL log_insert ('system consumer coordination', 'qa-offline', 'consumer unregistered', '1.0', '{"consumer_group_name":"qa-offline","consumer_id":"00000000-0000-0000-0000-000000000000"}'::JSONB, NULL, '00000000-0000-0000-0000-000000000000');
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-offline',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 1;
SELECT
  results_eq ($$SELECT consumer_id IS NULL FROM consumer_queues WHERE consumer_group_name = 'qa-offline' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 1)$$, ARRAY[TRUE], 'offline-only groups leave the event queued');
CALL log_insert ('system consumer coordination', 'qa-assignment', 'consumer registered', '1.0', '{"consumer_group_name":"qa-assignment","consumer_id":"00000000-0000-0000-0000-000000000001"}'::JSONB, NULL, '00000000-0000-0000-0000-000000000001');
CALL log_insert ('system consumer coordination', 'qa-assignment', 'consumer registered', '1.0', '{"consumer_group_name":"qa-assignment","consumer_id":"00000000-0000-0000-0000-000000000002"}'::JSONB, NULL, '00000000-0000-0000-0000-000000000002');
CALL log_insert ('system consumer coordination', 'qa-assignment', 'consumer registered', '1.0', '{"consumer_group_name":"qa-assignment","consumer_id":"00000000-0000-0000-0000-000000000000"}'::JSONB, NULL, '00000000-0000-0000-0000-000000000000');
CALL log_insert ('system consumer coordination', 'qa-assignment', 'consumer unregistered', '1.0', '{"consumer_group_name":"qa-assignment","consumer_id":"00000000-0000-0000-0000-000000000000"}'::JSONB, NULL, '00000000-0000-0000-0000-000000000000');
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 1;
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 1)$$, ARRAY['00000000-0000-0000-0000-000000000001']::UUID[], 'unused consumers tie deterministically by UUID');
SELECT
  results_eq ($$SELECT consumer_assigned_queued_event >= (SELECT MAX(consumer_online) FROM consumers WHERE consumer_group_name = 'qa-assignment') AND consumer_assigned_queued_event <= clock_timestamp() FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 1)$$, ARRAY[TRUE], 'assignment uses the current wall clock');
SELECT
  results_eq ($$SELECT consumer_confirmed_queued_event IS NULL AND consumer_finalized_queued_event IS NULL FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 1)$$, ARRAY[TRUE], 'assignment does not confirm or finalize the event');
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 2;
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 2)$$, ARRAY['00000000-0000-0000-0000-000000000002']::UUID[], 'a free consumer gets the event');
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 3;
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 3)$$, ARRAY[NULL]::UUID[], 'busy consumers are not eligible, so the event waits');
DELETE FROM consumer_queues
WHERE consumer_group_name = 'qa-assignment';
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 1;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000001',
  consumer_assigned_queued_event = '2020-01-01 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = '2020-01-02 UTC'::TIMESTAMPTZ
WHERE
  consumer_group_name = 'qa-assignment'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 1
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 2;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000002',
  consumer_assigned_queued_event = '2020-01-03 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = '2020-01-04 UTC'::TIMESTAMPTZ
WHERE
  consumer_group_name = 'qa-assignment'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 2
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 3;
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 3)$$, ARRAY['00000000-0000-0000-0000-000000000001']::UUID[], 'the oldest last confirmation is preferred');
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 4;
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 4)$$, ARRAY['00000000-0000-0000-0000-000000000002']::UUID[], 'a consumer with unconfirmed work is not eligible, despite an older confirmation');
DELETE FROM consumer_queues
WHERE consumer_group_name = 'qa-assignment';
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 1;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000001',
  consumer_assigned_queued_event = '2020-01-01 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = '2020-01-02 UTC'::TIMESTAMPTZ
WHERE
  consumer_group_name = 'qa-assignment'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 1
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 2;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000001',
  consumer_assigned_queued_event = '2020-01-10 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = '2020-01-11 UTC'::TIMESTAMPTZ
WHERE
  consumer_group_name = 'qa-assignment'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 2
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 3;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000002',
  consumer_assigned_queued_event = '2020-01-04 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = '2020-01-05 UTC'::TIMESTAMPTZ
WHERE
  consumer_group_name = 'qa-assignment'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 3
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 4;
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 4)$$, ARRAY['00000000-0000-0000-0000-000000000002']::UUID[], 'ranking uses the latest confirmation across all queue history');
DELETE FROM consumer_queues
WHERE consumer_group_name = 'qa-assignment';
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 1;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000001',
  consumer_assigned_queued_event = '2020-01-05 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = '2020-01-05 UTC'::TIMESTAMPTZ
WHERE
  consumer_group_name = 'qa-assignment'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 1
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 2;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000002',
  consumer_assigned_queued_event = '2020-01-01 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = '2020-01-02 UTC'::TIMESTAMPTZ
WHERE
  consumer_group_name = 'qa-assignment'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 2
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 3;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000002',
  consumer_assigned_queued_event = '2020-01-10 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = NULL
WHERE
  consumer_group_name = 'qa-assignment'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 3
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 4;
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 4)$$, ARRAY['00000000-0000-0000-0000-000000000001']::UUID[], 'assignment equal to confirmation is not pending');
SELECT
  results_eq ($$SELECT COUNT(*) FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND consumer_id = '00000000-0000-0000-0000-000000000000'$$, ARRAY[0]::BIGINT[], 'offline consumers never receive new assignments');
DELETE FROM consumer_queues
WHERE consumer_group_name = 'qa-assignment';
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-other',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 1;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000001',
  consumer_assigned_queued_event = '2098-01-01 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = '2099-01-01 UTC'::TIMESTAMPTZ
WHERE
  consumer_group_name = 'qa-other'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 1
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 1;
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 1)$$, ARRAY['00000000-0000-0000-0000-000000000001']::UUID[], 'the same consumer UUID in another group has independent history');
CALL log_insert ('system consumer coordination', 'qa-assignment', 'consumer unregistered', '1.0', '{"consumer_group_name":"qa-assignment","consumer_id":"00000000-0000-0000-0000-000000000002"}'::JSONB, NULL, '00000000-0000-0000-0000-000000000002');
DELETE FROM consumer_queues
WHERE consumer_group_name = 'qa-assignment';
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 1;
UPDATE
  consumer_queues
SET
  consumer_id = '00000000-0000-0000-0000-000000000001',
  consumer_assigned_queued_event = '2020-01-10 UTC'::TIMESTAMPTZ,
  consumer_confirmed_queued_event = NULL
WHERE
  consumer_group_name = 'qa-assignment'
  AND event_id =
  (
    SELECT
      event_id
    FROM
      qa_assignment_events
    WHERE
      case_id = 1
  );
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 2;
SELECT
  results_eq ($$SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 2)$$, ARRAY[NULL]::UUID[], 'the only online consumer is not eligible while busy');
CALL log_insert ('system consumer coordination', 'qa-assignment', 'consumer unregistered', '1.0', '{"consumer_group_name":"qa-assignment","consumer_id":"00000000-0000-0000-0000-000000000001"}'::JSONB, NULL, '00000000-0000-0000-0000-000000000001');
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id = 3;
SELECT
  results_eq ($$SELECT consumer_id IS NULL AND consumer_assigned_queued_event IS NULL FROM consumer_queues WHERE consumer_group_name = 'qa-assignment' AND event_id = (SELECT event_id FROM qa_assignment_events WHERE case_id = 3)$$, ARRAY[TRUE], 'no eligible consumers still queues the event');
DELETE FROM consumer_queues
WHERE consumer_group_name = 'qa-assignment';
UPDATE
  consumers
SET
  consumer_offline = NULL
WHERE
  consumer_group_name = 'qa-assignment'
  AND consumer_id IN ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002');
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate)
SELECT
  'qa-assignment',
  event_id,
  'qa-assignment'
FROM
  qa_assignment_events
WHERE
  case_id IN (10, 11)
ORDER BY
  case_id;
SELECT
  results_eq ($$SELECT COUNT(DISTINCT consumer_id) FROM consumer_queues WHERE consumer_group_name = 'qa-assignment'$$, ARRAY[2]::BIGINT[], 'multi-row inserts see assignments made by preceding rows');
SELECT
  ok (NOT has_function_privilege('writer_log', 'consumer_queues_select_consumer(TEXT,UUID[])', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumer_queues_select_consumer(TEXT,UUID[])', 'EXECUTE'),
    'the selection function is private');
SELECT
  ok (to_regprocedure ('consumer_queues_notify_consumer()') IS NULL, 'publisher sends notifications without a queue notification function');
SELECT
  finish ();
ROLLBACK;
