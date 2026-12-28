BEGIN;
SELECT
  plan (53);
-- Work can become due at a time, and expire at a deadline (RFC 0035). The times are stored
-- in the events in UTC, so a replay reads the same times.
SELECT
  lives_ok ($$CALL contract_validate ('system consumer coordination', 'event queued', '1.0', '{"event_id":"1000000000000","aggregate":"qa-due","consumer_group_names":["qa-due"],"due_at":"2026-11-29T10:00:00.000000Z","deadline_at":"2026-11-29T10:05:00Z"}'::JSONB)$$, 'event queued takes an optional due time and deadline');
SELECT
  throws_like ($$CALL contract_validate ('system consumer coordination', 'event queued', '1.0', '{"event_id":"1000000000000","aggregate":"qa-due","consumer_group_names":["qa-due"],"due_at":"2026-11-29T10:00:00+01:00"}'::JSONB)$$, '%invalid contract%', 'a due time is in UTC');
SELECT
  throws_like ($$CALL contract_validate ('system consumer coordination', 'event queued', '1.0', '{"event_id":"1000000000000","aggregate":"qa-due","consumer_group_names":["qa-due"],"due":"2026-11-29T10:00:00Z"}'::JSONB)$$, '%invalid contract%', 'event queued takes no other property');
SELECT
  lives_ok ($$CALL contract_validate ('system consumer coordination', 'event expired', '1.0', '{"event_id":"1000000000000","consumer_group_name":"qa-due"}'::JSONB)$$, 'event expired takes the event and its group');
SELECT
  throws_like ($$CALL contract_validate ('system consumer coordination', 'event expired', '1.0', '{"event_id":"1000000000000"}'::JSONB)$$, '%invalid contract%', 'event expired needs the group');
SELECT
  lives_ok ($$CALL contract_validate ('system consumer coordination', 'schedule registered', '1.0', '{"schedule_name":"qa-daily","aggregate":"qa-due","root":"1","event":"created","version":"1.0","body":{},"due_at":"2026-11-29T10:00:00Z","interval_seconds":86400,"deadline_seconds":60}'::JSONB)$$, 'schedule registered takes the event to publish, its first due time, the interval and an optional deadline');
SELECT
  throws_like ($$CALL contract_validate ('system consumer coordination', 'schedule registered', '1.0', '{"schedule_name":"qa-daily","aggregate":"qa-due","root":"1","event":"created","version":"1.0","body":{},"due_at":"2026-11-29T10:00:00Z"}'::JSONB)$$, '%invalid contract%', 'schedule registered needs the interval');
SELECT
  lives_ok ($$CALL contract_validate ('system consumer coordination', 'schedule removed', '1.0', '{"schedule_name":"qa-daily"}'::JSONB)$$, 'schedule removed takes the schedule name');
SELECT
  lives_ok ($$CALL contract_validate ('system consumer coordination', 'schedule run', '1.0', '{"schedule_event_id":"1000000000000","event_id":"1000000000001","due_at":"2026-11-29T10:00:00Z"}'::JSONB)$$, 'schedule run takes the schedule, the published event and its due time');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa-due', 'event expired', '1.0', '{"event_id":"1000000000000","consumer_group_name":"qa-due"}'::JSONB, NULL)$$, '42501', NULL, 'only the system appends event expired');
SELECT
  throws_ok ($$CALL log_insert_with_retry ('system consumer coordination', 'qa', 'schedule run', '1.0', '{"schedule_event_id":"1000000000000","event_id":"1000000000001","due_at":"2026-11-29T10:00:00Z"}'::JSONB, NULL)$$, '42501', NULL, 'only the system appends schedule run');
-- Due work. Stand-in connections are the consumers (ADR B05).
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
  pg_catalog.unnest(ARRAY['1000000000193', '1000000000194', '1000000000195', '1000000000196', '1000000000197'])
  WITH ORDINALITY AS t (id, n)
    INNER JOIN a ON a.n = t.n;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-due","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-due', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-due","aggregate":"qa-due","event":"created","version":"1.0"}'::JSONB);
CREATE TEMPORARY TABLE qa_due
(
  label TEXT,
  event_id NUMERIC,
  PRIMARY KEY (label)
);
-- Publishes one event as `label`, due at `due_at` with `deadline_at`, or at once when due_at is null.
CREATE PROCEDURE pg_temp.qa_publish (label TEXT, due_at TIMESTAMPTZ, deadline_at TIMESTAMPTZ DEFAULT NULL)
LANGUAGE plpgsql
AS $$
DECLARE
  published NUMERIC;
  skipped BOOLEAN;
BEGIN
  IF due_at IS NULL THEN
    CALL log_insert_and_queue ('qa-due', '1', 'created', '1.0', '{}'::JSONB, published);
  ELSE
    CALL log_insert_and_queue_due ('qa-due', '1', 'created', '1.0', '{}'::JSONB, due_at, deadline_at, published, NULL, skipped);
  END IF;
  INSERT INTO qa_due (label, event_id)
    VALUES (label, published);
END;
$$;
CREATE FUNCTION pg_temp.qa_event (label TEXT)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    d.event_id
  FROM
    qa_due AS d
  WHERE
    d.label = qa_event.label;
$$;
CREATE FUNCTION pg_temp.qa_owner (label TEXT)
  RETURNS NUMERIC
  LANGUAGE sql
  AS $$
  SELECT
    q.consumer_id
  FROM
    consumer_queues AS q
  WHERE
    q.event_id = pg_temp.qa_event (label)
    AND q.consumer_group_name = 'qa-due';
$$;
CALL consumers_register ('qa-due', '1000000000193');
-- The session time zone does not change the stored body (ADR C02).
SET LOCAL timezone = 'Asia/Tokyo';
CALL pg_temp.qa_publish ('past', pg_catalog.now() - INTERVAL '1 minute');
SELECT
  results_eq ($$SELECT pg_temp.qa_owner ('past')$$, ARRAY[NULL]::NUMERIC[], 'due work is never assigned when it is published, even after its time and with a free consumer');
SELECT
  results_eq ($$SELECT event_body ->> 'due_at', event_body ? 'consumer_ids', event_body ? 'deadline_at' FROM log WHERE event = 'event queued' AND (event_body ->> 'event_id')::NUMERIC = pg_temp.qa_event ('past')$$, $$VALUES (pg_catalog.to_char(pg_catalog.timezone('UTC', pg_catalog.now() - INTERVAL '1 minute'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), FALSE, FALSE)$$, 'event queued stores the due time in UTC, and lists no consumer');
RESET timezone;
SELECT
  results_eq ($$SELECT consumer_due_queued_event, consumer_deadline_queued_event FROM consumer_queues WHERE event_id = pg_temp.qa_event ('past')$$, $$VALUES (pg_catalog.now() - INTERVAL '1 minute', NULL::TIMESTAMPTZ)$$, 'the queue row has the due time from event queued');
CALL pg_temp.qa_publish ('now', NULL);
SELECT
  results_eq ($$SELECT pg_temp.qa_owner ('now')$$, ARRAY['1000000000193'::NUMERIC], 'a publication without a due time is assigned at once, ahead of older due work');
CALL pg_temp.qa_publish ('later', pg_catalog.now() + INTERVAL '1 hour', pg_catalog.now() + INTERVAL '2 hours');
SELECT
  results_eq ($$SELECT event_id, consumer_due_queued_event, consumer_deadline_queued_event FROM consumer_queue_read_unassigned (group_filter => 'qa-due')$$, $$VALUES (pg_temp.qa_event ('past'), pg_catalog.now() - INTERVAL '1 minute', NULL::TIMESTAMPTZ), (pg_temp.qa_event ('later'), pg_catalog.now() + INTERVAL '1 hour', pg_catalog.now() + INTERVAL '2 hours')$$, 'the unassigned list shows waiting due work with its due time and deadline, also work that is not due yet');
CALL consumers_register ('qa-due', '1000000000194');
SELECT
  results_eq ($$SELECT pg_temp.qa_owner ('past'), pg_temp.qa_owner ('later')$$, $$VALUES ('1000000000194'::NUMERIC, NULL::NUMERIC)$$, 'a registration assigns due work whose time has passed, and not work that is not due');
CALL consumer_queues_step ('qa-due', pg_catalog.clock_timestamp());
SELECT
  results_eq ($$SELECT pg_temp.qa_owner ('past'), pg_temp.qa_owner ('later')$$, $$VALUES ('1000000000194'::NUMERIC, NULL::NUMERIC)$$, 'the step does not assign work that is not due');
CALL consumers_register ('qa-due', '1000000000195');
CALL consumer_queues_step ('qa-due', pg_catalog.now() + INTERVAL '90 minutes');
SELECT
  results_eq ($$SELECT pg_temp.qa_owner ('later')$$, ARRAY['1000000000195'::NUMERIC], 'the step assigns work once the clock passes its due time');
-- Every consumer is busy, so the next due work is not assigned before its deadline.
CALL pg_temp.qa_publish ('expiring', pg_catalog.now() - INTERVAL '1 minute', pg_catalog.now() + INTERVAL '1 minute');
CALL consumer_queues_step ('qa-due', pg_catalog.clock_timestamp());
SELECT
  results_eq ($$SELECT consumer_id IS NULL, consumer_expired_queued_event IS NULL FROM consumer_queues WHERE event_id = pg_temp.qa_event ('expiring')$$, $$VALUES (TRUE, TRUE)$$, 'work before its deadline does not expire');
CALL consumer_queues_step ('qa-due', pg_catalog.now() + INTERVAL '2 minutes');
SELECT
  results_eq ($$SELECT event_body FROM log WHERE event = 'event expired' AND (event_body ->> 'event_id')::NUMERIC = pg_temp.qa_event ('expiring')$$, $$SELECT pg_catalog.jsonb_build_object('event_id', event_id_text (pg_temp.qa_event ('expiring')), 'consumer_group_name', 'qa-due')$$, 'the step appends event expired for unassigned work past its deadline');
SELECT
  results_eq ($$SELECT consumer_expired_queued_event = (SELECT recorded_at FROM log WHERE event = 'event expired' AND (event_body ->> 'event_id')::NUMERIC = pg_temp.qa_event ('expiring')) FROM consumer_queues WHERE event_id = pg_temp.qa_event ('expiring')$$, ARRAY[TRUE], 'the expiry time comes from the event expired');
SELECT
  results_eq ($$SELECT event_id, aggregate, consumer_group_name, consumer_due_queued_event, consumer_deadline_queued_event FROM consumer_queue_read_expired (NULL, 'qa-due')$$, $$VALUES (pg_temp.qa_event ('expiring'), 'qa-due', 'qa-due', pg_catalog.now() - INTERVAL '1 minute', pg_catalog.now() + INTERVAL '1 minute')$$, 'the expired list shows the work with its due time and deadline');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM consumer_queue_read_expired (' QA-Due ') UNION ALL SELECT COUNT(*)::INTEGER FROM consumer_queue_read_expired (NULL, ' QA-Due ') UNION ALL SELECT COUNT(*)::INTEGER FROM consumer_queue_read_expired ('qa-due', 'qa-due') UNION ALL SELECT COUNT(*)::INTEGER FROM consumer_queue_read_expired ('qa-other')$$, $$VALUES (1), (1), (1), (0)$$, 'the expired list filters by a normalized aggregate and group');
SELECT
  is_empty ($$SELECT 1 FROM consumer_queue_read_unassigned () WHERE event_id = pg_temp.qa_event ('expiring')$$, 'expired work leaves the unassigned list');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', 'qa-due', 'event expired', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (pg_temp.qa_event ('expiring')), 'consumer_group_name', 'qa-due'))$$, '55000', NULL, 'work expires only once');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', 'qa-due', 'event expired', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (pg_temp.qa_event ('past')), 'consumer_group_name', 'qa-due'))$$, '55000', NULL, 'assigned work does not expire');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', (pg_temp.qa_event ('expiring'))::TEXT, 'event assigned', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (pg_temp.qa_event ('expiring')), 'consumer_group_names', '["qa-due"]'::JSONB, 'consumer_ids', '["1000000000193"]'::JSONB))$$, '55000', NULL, 'expired work is never assigned');
-- Work past its deadline is not assigned by the live path, even without a due time. The row
-- is queued directly, since the entry point always sets a due time with a deadline.
DO $$
DECLARE
  late NUMERIC;
  appended NUMERIC;
BEGIN
  CALL log_insert ('qa-due', '1', 'created', '1.0', '{}'::JSONB, late);
  INSERT INTO qa_due (label, event_id)
    VALUES ('late', late);
  CALL log_insert ('system consumer coordination', late::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (late), 'aggregate', 'qa-due', 'consumer_group_names', '["qa-due-late"]'::JSONB, 'deadline_at', pg_catalog.to_char(pg_catalog.timezone('UTC', pg_catalog.now() - INTERVAL '1 minute'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')), appended);
END;
$$;
CALL consumers_register ('qa-due-late', '1000000000197');
SELECT
  results_eq ($$SELECT consumer_id, consumer_expired_queued_event FROM consumer_queues WHERE consumer_group_name = 'qa-due-late'$$, $$VALUES (NULL::NUMERIC, NULL::TIMESTAMPTZ)$$, 'a registration does not assign work past its deadline');
CALL consumer_queues_step ('qa-due-late', pg_catalog.clock_timestamp());
SELECT
  results_eq ($$SELECT consumer_id IS NULL, consumer_expired_queued_event IS NOT NULL FROM consumer_queues WHERE consumer_group_name = 'qa-due-late'$$, $$VALUES (TRUE, TRUE)$$, 'the step then expires it');
-- In a paced group, the step takes the work that became assignable first: older due work
-- before newer work without a due time (RFC 0062).
CALL log_insert ('system consumer coordination', 'qa-due-paced', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-due-paced","aggregate":"qa-due","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-due-paced', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-due-paced","events":1,"seconds":60}'::JSONB);
CALL consumers_register ('qa-due-paced', '1000000000196');
CALL consumers_register ('qa-due-paced', '1000000000197');
CALL pg_temp.qa_publish ('fill', NULL);
CALL pg_temp.qa_publish ('older due', pg_catalog.now() - INTERVAL '1 minute');
CALL pg_temp.qa_publish ('newer', NULL);
CALL consumer_queues_step ('qa-due-paced', pg_catalog.clock_timestamp() + INTERVAL '61 seconds');
SELECT
  results_eq ($$SELECT q.consumer_id IS NOT NULL FROM qa_due AS d JOIN consumer_queues AS q USING (event_id) WHERE q.consumer_group_name = 'qa-due-paced' AND d.label IN ('older due', 'newer') ORDER BY q.event_id$$, $$VALUES (TRUE), (FALSE)$$, 'the step assigns the older due work before newer work without a due time, within the pace');
-- Many due rows whose time has passed, in a due-time order that differs from the event order,
-- between waiting rows that were published after each due time: one step takes the due rows,
-- earliest due time first, and the waiting rows wait (RFC 0062). The step reads the due rows
-- once, as a batch, and must move through it in the order of the due times.
CALL log_insert ('system consumer coordination', 'qa-due-many', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-due-many","aggregate":"qa-due","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-due-many', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-due-many","events":1,"seconds":60}'::JSONB);
CALL consumers_register ('qa-due-many', '1000000000193');
CALL pg_temp.qa_publish ('many fill', NULL);
CALL pg_temp.qa_publish ('many 1', pg_catalog.now() - INTERVAL '1 minute');
CALL pg_temp.qa_publish ('many 2', NULL);
CALL pg_temp.qa_publish ('many 3', pg_catalog.now() - INTERVAL '3 minutes');
CALL pg_temp.qa_publish ('many 4', pg_catalog.now() - INTERVAL '2 minutes');
CALL pg_temp.qa_publish ('many 5', NULL);
CALL pg_temp.qa_publish ('many 6', pg_catalog.now() - INTERVAL '4 minutes');
CALL consumers_register ('qa-due-many', '1000000000194');
CALL consumers_register ('qa-due-many', '1000000000195');
CALL consumers_register ('qa-due-many', '1000000000196');
CALL consumers_register ('qa-due-many', '1000000000197');
CALL log_insert ('system consumer coordination', 'qa-due-many', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-due-many","events":5,"seconds":60}'::JSONB);
CALL consumer_queues_step ('qa-due-many', pg_catalog.clock_timestamp());
SELECT
  results_eq ($$SELECT d.label, q.consumer_id IS NOT NULL FROM qa_due AS d JOIN consumer_queues AS q USING (event_id) WHERE q.consumer_group_name = 'qa-due-many' AND d.label LIKE 'many _' ORDER BY q.event_id$$, $$VALUES ('many 1', TRUE), ('many 2', FALSE), ('many 3', TRUE), ('many 4', TRUE), ('many 5', FALSE), ('many 6', TRUE)$$, 'with many due rows, one step assigns the due rows in the order of their due times, before newer waiting rows');
-- The merge of due work and work without a due time (RFC 0062). A waiting row counts with
-- the time of its event. With room for 3, the step takes A (due 2 minutes ago), then W
-- (published now), then C (due in 5 minutes), and B (due in 10 minutes) waits.
CALL log_insert ('system consumer coordination', 'qa-due-merge', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-due-merge","aggregate":"qa-due","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-due-merge', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-due-merge","events":1,"seconds":60}'::JSONB);
CALL consumers_register ('qa-due-merge', '1000000000193');
CALL pg_temp.qa_publish ('merge fill', NULL);
CALL pg_temp.qa_publish ('merge A', pg_catalog.now() - INTERVAL '2 minutes');
CALL pg_temp.qa_publish ('merge W', NULL);
CALL pg_temp.qa_publish ('merge B', pg_catalog.now() + INTERVAL '10 minutes');
CALL pg_temp.qa_publish ('merge C', pg_catalog.now() + INTERVAL '5 minutes');
CALL consumers_register ('qa-due-merge', '1000000000194');
CALL consumers_register ('qa-due-merge', '1000000000195');
CALL consumers_register ('qa-due-merge', '1000000000196');
CALL log_insert ('system consumer coordination', 'qa-due-merge', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-due-merge","events":3,"seconds":60}'::JSONB);
CALL consumer_queues_step ('qa-due-merge', pg_catalog.clock_timestamp() + INTERVAL '30 minutes');
SELECT
  results_eq ($$SELECT d.label, q.consumer_id IS NOT NULL FROM qa_due AS d JOIN consumer_queues AS q USING (event_id) WHERE q.consumer_group_name = 'qa-due-merge' AND d.label LIKE 'merge _' ORDER BY d.label$$, $$VALUES ('merge A', TRUE), ('merge B', FALSE), ('merge C', TRUE), ('merge W', TRUE)$$, 'the step takes the work that became assignable first: due work at its due time, waiting work at the time of its event');
-- A confirmation frees its consumer, which gets the oldest due work whose time has passed, one
-- event at a time (RFC 0035, design C1). It gets no work past its deadline, no work that is not
-- due yet, and no work when the window of the pace is full.
CALL log_insert ('system consumer coordination', 'qa-due-free', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-due-free","aggregate":"qa-due","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-due-free', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-due-free","events":3,"seconds":60}'::JSONB);
CALL consumers_register ('qa-due-free', '1000000000193');
CALL pg_temp.qa_publish ('free fill', NULL);
CALL pg_temp.qa_publish ('free late', pg_catalog.now() - INTERVAL '9 minutes', pg_catalog.now() - INTERVAL '8 minutes');
CALL pg_temp.qa_publish ('free 2', pg_catalog.now() - INTERVAL '2 minutes');
CALL pg_temp.qa_publish ('free 1', pg_catalog.now() - INTERVAL '3 minutes');
CALL pg_temp.qa_publish ('free 3', pg_catalog.now() - INTERVAL '1 minute');
CALL pg_temp.qa_publish ('free future', pg_catalog.now() + INTERVAL '1 hour');
CREATE FUNCTION pg_temp.qa_free ()
  RETURNS TEXT
  LANGUAGE sql
  AS $$
  SELECT
    pg_catalog.string_agg(d.label, ', ' ORDER BY d.label)
  FROM
    qa_due AS d
    JOIN consumer_queues AS q USING (event_id)
  WHERE
    q.consumer_group_name = 'qa-due-free'
    AND q.consumer_id IS NOT NULL;
$$;
CALL consumers_confirm ('qa-due-free', '1000000000193', pg_temp.qa_event ('free fill'));
SELECT
  results_eq ($$SELECT pg_temp.qa_free ()$$, ARRAY['free 1, free fill'], 'a confirmation gives the free consumer the oldest due work, and no work past its deadline');
CALL consumers_confirm ('qa-due-free', '1000000000193', pg_temp.qa_event ('free 1'));
SELECT
  results_eq ($$SELECT pg_temp.qa_free ()$$, ARRAY['free 1, free 2, free fill'], 'the next confirmation gives the next due work');
CALL consumers_confirm ('qa-due-free', '1000000000193', pg_temp.qa_event ('free 2'));
SELECT
  results_eq ($$SELECT pg_temp.qa_free ()$$, ARRAY['free 1, free 2, free fill'], 'a confirmation assigns no due work when the window of the pace is full');
CALL consumer_queues_step ('qa-due-free', pg_catalog.clock_timestamp() + INTERVAL '61 seconds');
SELECT
  results_eq ($$SELECT pg_temp.qa_free ()$$, ARRAY['free 1, free 2, free 3, free fill'], 'the step assigns the due work that the full window held back');
-- Two rows with the same due time: the lower event ID goes first.
CALL log_insert ('system consumer coordination', 'qa-due-tie', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-due-tie","aggregate":"qa-due","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-due-tie', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-due-tie","events":1,"seconds":60}'::JSONB);
CALL consumers_register ('qa-due-tie', '1000000000193');
CALL pg_temp.qa_publish ('tie fill', NULL);
CALL pg_temp.qa_publish ('tie 1', pg_catalog.now() - INTERVAL '1 minute');
CALL pg_temp.qa_publish ('tie 2', pg_catalog.now() - INTERVAL '1 minute');
CALL consumers_register ('qa-due-tie', '1000000000194');
CALL consumer_queues_step ('qa-due-tie', pg_catalog.clock_timestamp() + INTERVAL '61 seconds');
SELECT
  results_eq ($$SELECT d.label, q.consumer_id IS NOT NULL FROM qa_due AS d JOIN consumer_queues AS q USING (event_id) WHERE q.consumer_group_name = 'qa-due-tie' AND d.label LIKE 'tie _' ORDER BY q.event_id$$, $$VALUES ('tie 1', TRUE), ('tie 2', FALSE)$$, 'two rows with the same due time are assigned in the order of their event IDs');
SELECT
  throws_ok ($$CALL log_insert_and_queue_due ('qa-due', '1', 'created', '1.0', '{}'::JSONB, NULL, NULL)$$, '22023', NULL, 'due work needs a due time');
SELECT
  throws_ok ($$CALL log_insert_and_queue_due ('qa-due', '1', 'created', '1.0', '{}'::JSONB, 'infinity', NULL)$$, '22023', NULL, 'a due time is finite');
SELECT
  throws_ok ($$CALL log_insert_and_queue_due ('qa-due', '1', 'created', '1.0', '{}'::JSONB, pg_catalog.now(), pg_catalog.now())$$, '22023', NULL, 'a deadline is after the due time');
SELECT
  throws_ok ($$CALL log_insert ('system consumer coordination', (pg_temp.qa_event ('now'))::TEXT, 'event queued', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (pg_temp.qa_event ('now')), 'aggregate', 'qa-due', 'consumer_group_names', '["qa-due-x"]'::JSONB, 'consumer_ids', '["1000000000193"]'::JSONB, 'due_at', '2026-11-29T10:00:00Z'))$$, '22023', NULL, 'event queued with a due time lists no consumer');
SELECT
  throws_ok ($$CALL log_insert_and_queue_due_with_retry ('system consumer coordination', 'qa', 'event queued', '1.0', '{}'::JSONB, pg_catalog.now(), NULL, NULL)$$, '42501', NULL, 'a system aggregate cannot be published with a due time');
SELECT
  ok (has_function_privilege('publisher_log', 'log_insert_and_queue_due_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB,TIMESTAMPTZ,TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'log_insert_and_queue_due_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB,TIMESTAMPTZ,TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('reader_consumer_queue', 'log_insert_and_queue_due_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB,TIMESTAMPTZ,TIMESTAMPTZ)', 'EXECUTE'),
    'publishers publish due work through the entry point');
SELECT
  ok (has_function_privilege('reader_consumer_queue', 'consumer_queue_read_expired(TEXT,TEXT,INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queue_read_expired(TEXT,TEXT,INTEGER)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumer_queue_read_expired(TEXT,TEXT,INTEGER)', 'EXECUTE'),
    'queue readers read the expired list');
SELECT
  ok (NOT has_function_privilege('publisher_log', 'log_insert_and_queue_due(TEXT,TEXT,TEXT,TEXT,JSONB,TIMESTAMPTZ,TIMESTAMPTZ,NUMERIC,TEXT[],BOOLEAN)', 'EXECUTE')
    AND NOT has_function_privilege('publisher_log', 'consumer_queues_step(TEXT,TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'consumer_queues_step(TEXT,TIMESTAMPTZ)', 'EXECUTE')
    AND NOT has_function_privilege('writer_log', 'on_event_expired(log)', 'EXECUTE'),
    'the helper, the step and the projection are private');
-- The refill of the due batch (RFC 0036, OL5). The step reads 100 due rows at a time, and
-- reads the next batch after the last row of the previous one when a full batch is used up.
-- A refill needs more choices than the batch, and the harness has 5 consumers. So the
-- assignment is created again with a batch of 2, from its own definition. The transaction
-- rolls back, so the product function does not change. The test fails if the text is not
-- found exactly once.
DO $$
DECLARE
  source TEXT := pg_catalog.pg_get_functiondef('consumer_queues_assign_waiting(TEXT[],NUMERIC,TIMESTAMPTZ)'::REGPROCEDURE);
  needle TEXT := 'due_batch_size CONSTANT INTEGER := 100;';
BEGIN
  IF (pg_catalog.length(source) - pg_catalog.length(pg_catalog.replace(source, needle, ''))) / pg_catalog.length(needle) <> 1 THEN
    RAISE EXCEPTION 'the assignment does not declare % once, so the refill test cannot set the batch size', needle;
  END IF;
  EXECUTE pg_catalog.replace(source, needle, 'due_batch_size CONSTANT INTEGER := 2;');
END;
$$;
SELECT
  ok (pg_catalog.strpos(pg_catalog.pg_get_functiondef('consumer_queues_assign_waiting(TEXT[],NUMERIC,TIMESTAMPTZ)'::REGPROCEDURE), 'due_batch_size CONSTANT INTEGER := 2;') > 0,
    'the refill test runs the assignment with a due batch of 2');
-- c1 holds the first work, so the window of 1 is full, and the other rows wait. c1 then
-- confirms it, so all 5 consumers are free. The labels follow the event order. Row 3 waits
-- without a due time, and counts with the time of its event. Rows 1 and 2 were due before
-- it, rows 4 to 7 become due after it and before the clock of the step, and row 8 is not due.
-- The step makes 5 choices: rows 1 and 2 from the first batch, row 3 from the waiting part
-- after the batch is used up, and rows 4 and 5 from the second batch (RFC 0062). So the merge
-- of both parts is checked after a refill.
CALL log_insert ('system consumer coordination', 'qa-due-refill', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-due-refill","aggregate":"qa-due","event":"created","version":"1.0"}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-due-refill', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-due-refill","events":1,"seconds":60}'::JSONB);
CALL consumers_register ('qa-due-refill', '1000000000193');
CALL pg_temp.qa_publish ('refill fill', NULL);
CALL pg_temp.qa_publish ('refill 1', pg_catalog.now() - INTERVAL '6 minutes');
CALL pg_temp.qa_publish ('refill 2', pg_catalog.now() - INTERVAL '5 minutes');
CALL pg_temp.qa_publish ('refill 3', NULL);
CALL pg_temp.qa_publish ('refill 4', pg_catalog.now() + INTERVAL '1 minute');
CALL pg_temp.qa_publish ('refill 5', pg_catalog.now() + INTERVAL '2 minutes');
CALL pg_temp.qa_publish ('refill 6', pg_catalog.now() + INTERVAL '3 minutes');
CALL pg_temp.qa_publish ('refill 7', pg_catalog.now() + INTERVAL '4 minutes');
CALL pg_temp.qa_publish ('refill 8', pg_catalog.now() + INTERVAL '2 hours');
DO $$
DECLARE
  appended NUMERIC;
BEGIN
  CALL consumers_confirm ('qa-due-refill', '1000000000193', pg_temp.qa_event ('refill fill'), appended);
END;
$$;
CALL consumers_register ('qa-due-refill', '1000000000194');
CALL consumers_register ('qa-due-refill', '1000000000195');
CALL consumers_register ('qa-due-refill', '1000000000196');
CALL consumers_register ('qa-due-refill', '1000000000197');
CALL log_insert ('system consumer coordination', 'qa-due-refill', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-due-refill","events":5,"seconds":60}'::JSONB);
SELECT
  is_empty ($$SELECT 1 FROM qa_due AS d JOIN consumer_queues AS q USING (event_id) WHERE q.consumer_group_name = 'qa-due-refill' AND d.label LIKE 'refill _' AND q.consumer_id IS NOT NULL$$, 'before the step, no refill row is assigned');
-- The consumers are chosen in a fixed order: those without a confirmation by ID, then c1. So
-- the consumer of each row shows the order of the choices.
CALL consumer_queues_step ('qa-due-refill', pg_catalog.clock_timestamp() + INTERVAL '10 minutes');
SELECT
  results_eq ($$SELECT d.label, q.consumer_id FROM qa_due AS d JOIN consumer_queues AS q USING (event_id) WHERE q.consumer_group_name = 'qa-due-refill' AND d.label LIKE 'refill _' ORDER BY q.event_id$$, $$VALUES ('refill 1', '1000000000194'::NUMERIC), ('refill 2', '1000000000195'::NUMERIC), ('refill 3', '1000000000196'::NUMERIC), ('refill 4', '1000000000197'::NUMERIC), ('refill 5', '1000000000193'::NUMERIC), ('refill 6', NULL::NUMERIC), ('refill 7', NULL::NUMERIC), ('refill 8', NULL::NUMERIC)$$, 'when a full due batch is used up, the step reads the next batch after its last row, and merges it with the waiting work');
SELECT
  results_eq ($$SELECT COUNT(*)::INTEGER FROM log AS e JOIN qa_due AS d ON d.event_id = (e.event_body ->> 'event_id')::NUMERIC WHERE e.event = 'event assigned' AND d.label LIKE 'refill _'$$, ARRAY[5], 'the step records one event assigned for each of the 5 choices');
-- A free consumer waits, so only the step can assign the work that becomes due.
CALL log_insert ('system consumer coordination', 'qa-due-idle', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-due-idle","aggregate":"qa-due","event":"created","version":"1.0"}'::JSONB);
CALL consumers_register ('qa-due-idle', '1000000000196');
CALL pg_temp.qa_publish ('idle', pg_catalog.now() - INTERVAL '1 minute');
SELECT
  results_eq ($$SELECT q.consumer_id FROM consumer_queues AS q WHERE q.consumer_group_name = 'qa-due-idle'$$, ARRAY[NULL]::NUMERIC[], 'due work waits while no transition frees a consumer');
CALL consumer_queues_step ('qa-due-idle', pg_catalog.clock_timestamp());
SELECT
  results_eq ($$SELECT q.consumer_id FROM consumer_queues AS q WHERE q.consumer_group_name = 'qa-due-idle'$$, ARRAY['1000000000196'::NUMERIC], 'the step assigns due work whose time has passed');
-- The connection of the consumer closes while it holds the due work. The closure releases the work,
-- and the same pass gives it to a free consumer (RFC 0035, design C1).
CALL consumers_register ('qa-due-idle', '1000000000197');
UPDATE
  connections AS c
SET
  pg_backend_start = c.pg_backend_start - INTERVAL '1 day'
WHERE
  c.connection_id = '1000000000196';
DO $$
BEGIN
  PERFORM
    consumer_queues_assign_waiting (ARRAY['qa-due-idle']);
END;
$$;
SELECT
  results_eq ($$SELECT q.consumer_id FROM consumer_queues AS q WHERE q.consumer_group_name = 'qa-due-idle'$$, ARRAY['1000000000197'::NUMERIC], 'due work that a closure releases goes to a free consumer in the same pass');
SELECT
  finish ();
ROLLBACK;
