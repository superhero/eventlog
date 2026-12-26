BEGIN;
SELECT
  plan (11);
-- The peak of each pace, from the log (RFC 0069, "Admin read of the paces"). The events have
-- chosen times, so the test reads no clock. They name a stand-in connection, so each append
-- keeps its event ID and its time (ADR B05).
INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)
  VALUES ('1000000000196', 0, 'epoch'::TIMESTAMPTZ + INTERVAL '3 seconds', 'qa_pace_login', 'qa_channel_1000000000196');
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-peak","event":"created","schema":{"type":"object"}}'::JSONB);
CREATE TEMPORARY TABLE qa_work
(
  name TEXT NOT NULL,
  event_id NUMERIC NOT NULL,
  PRIMARY KEY (NAME)
);
-- A time of the current UTC day, or of an earlier day, in microseconds from its start.
CREATE FUNCTION pg_temp.qa_moment (us BIGINT, day INTEGER DEFAULT 0)
  RETURNS TIMESTAMPTZ
  LANGUAGE sql
  AS $$
  SELECT
    (pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') + pg_catalog.make_interval(days => $2)) AT TIME ZONE 'UTC' + INTERVAL '1 microsecond' * $1;
$$;
CREATE FUNCTION pg_temp.qa_coordinate (event TEXT, name TEXT, body JSONB, moment TIMESTAMPTZ)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id, recorded_at)
  SELECT
    pg_catalog.nextval('log_event_id'),
    'system consumer coordination',
    w.event_id::TEXT,
    $1,
    '1.0',
    pg_catalog.jsonb_build_object('event_id', w.event_id::TEXT) || $3,
    '1000000000196',
    $4
  FROM
    qa_work AS w
  WHERE
    w.name = $2;
$$;
-- Publishes one event to the groups. A consumer or null for each group, or SQL NULL for work that
-- waits in each group.
CREATE FUNCTION pg_temp.qa_queue (name TEXT, GROUPS JSONB, consumers JSONB, moment TIMESTAMPTZ)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO qa_work
    VALUES (name, pg_catalog.nextval('log_event_id'));
  INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id, recorded_at)
  SELECT
    w.event_id,
    'qa-peak',
    w.name,
    'created',
    '1.0',
    '{}'::JSONB,
    '1000000000196',
    moment
  FROM
    qa_work AS w
  WHERE
    w.name = qa_queue.name;
  PERFORM
    pg_temp.qa_coordinate ('event queued', name, pg_catalog.jsonb_strip_nulls (pg_catalog.jsonb_build_object('aggregate', 'qa-peak', 'consumer_group_names', GROUPS)) || CASE WHEN consumers IS NULL THEN
        '{}'::JSONB
      ELSE
        pg_catalog.jsonb_build_object('consumer_ids', consumers)
      END, moment);
END;
$$;
CREATE FUNCTION pg_temp.qa_assign (name TEXT, group_name TEXT, moment TIMESTAMPTZ)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  SELECT
    pg_temp.qa_coordinate ('event assigned', $1, pg_catalog.jsonb_build_object('consumer_group_names', pg_catalog.jsonb_build_array($2), 'consumer_ids', '["1000000000196"]'::JSONB), $3);
$$;
-- The end of an assignment: "event released" or "event recovered".
CREATE FUNCTION pg_temp.qa_end (event TEXT, name TEXT, group_name TEXT, moment TIMESTAMPTZ)
  RETURNS VOID
  LANGUAGE sql
  AS $$
  SELECT
    pg_temp.qa_coordinate ($1, $2, pg_catalog.jsonb_build_object('consumer_group_name', $3, 'consumer_id', '1000000000196'), $4);
$$;
CREATE FUNCTION pg_temp.qa_peak (group_name TEXT, days INTEGER DEFAULT 1)
  RETURNS BIGINT
  LANGUAGE sql
  AS $$
  SELECT
    s.peak_events
  FROM
    statistics_read_paces ($2) AS s
WHERE
  s.consumer_group_name = $1;
$$;
CALL log_insert ('system consumer coordination', 'qa-peak-idle', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-peak-idle","events":3,"seconds":1}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-peak-burst', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-peak-burst","events":100,"seconds":1}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-peak-edge', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-peak-edge","events":3,"seconds":1}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-peak-near', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-peak-near","events":3,"seconds":1}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-peak-minute', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-peak-minute","events":5,"seconds":60}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-peak-released', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-peak-released","events":5,"seconds":60}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-peak-recovered', 'consumer group paced', '1.0', '{"consumer_group_name":"qa-peak-recovered","events":5,"seconds":60}'::JSONB);
-- Two events of the day before. The peak of today is not affected.
SELECT
  pg_temp.qa_queue ('old-' || n, '["qa-peak-idle"]'::JSONB, '["1000000000196"]'::JSONB, pg_temp.qa_moment (n, -1))
FROM
  pg_catalog.generate_series(1, 2) AS n;
SELECT
  IS (pg_temp.qa_peak ('qa-peak-idle'), 0::BIGINT, 'a group with no assignment in the days has a peak of 0');
SELECT
  IS (pg_temp.qa_peak ('qa-peak-idle', 2), 2::BIGINT, 'the days before today count when the caller asks for them');
-- 60 events that "event queued" assigns at 990 ms, and 41 that wait and that "event assigned"
-- assigns at 1,010 ms.
SELECT
  pg_temp.qa_queue ('burst-' || n, '["qa-peak-burst"]'::JSONB, CASE WHEN n <= 60 THEN
      '["1000000000196"]'::JSONB
    END, pg_temp.qa_moment (990000))
FROM
  pg_catalog.generate_series(1, 101) AS n;
SELECT
  IS (pg_temp.qa_peak ('qa-peak-burst'), 60::BIGINT, 'work that waits is no assignment');
SELECT
  pg_temp.qa_assign ('burst-' || n, 'qa-peak-burst', pg_temp.qa_moment (1010000))
FROM
  pg_catalog.generate_series(61, 101) AS n;
SELECT
  IS (pg_temp.qa_peak ('qa-peak-burst'), 101::BIGINT, '60 assignments at 990 ms and 41 at 1,010 ms are a peak of 101');
SELECT
  results_eq ($$SELECT * FROM statistics_read_paces (1) AS s WHERE s.consumer_group_name IN ('qa-peak-burst', 'qa-peak-idle')$$, $$VALUES ('qa-peak-burst', 100, 1, 101::BIGINT), ('qa-peak-idle', 3, 1, 0::BIGINT)$$, 'each paced group has one row with its pace, in the order of the names');
-- The window does not include its end. One event has two groups with different paces, and a third
-- group where it waits.
SELECT
  pg_temp.qa_queue ('edge-' || at_us, '["qa-peak-edge", "qa-peak-minute", "qa-peak-near"]'::JSONB, '["1000000000196", "1000000000196", null]'::JSONB, pg_temp.qa_moment (at_us))
FROM
  pg_catalog.unnest(ARRAY[0, 1000000, 2000000]) AS at_us;
SELECT
  IS (pg_temp.qa_peak ('qa-peak-edge'), 1::BIGINT, 'assignments exactly one second apart are not in one window of one second');
SELECT
  IS (pg_temp.qa_peak ('qa-peak-minute'), 3::BIGINT, 'each group counts in the window of its own pace');
SELECT
  IS (pg_temp.qa_peak ('qa-peak-near'), 0::BIGINT, 'a group with no consumer in the event gets no assignment');
SELECT
  pg_temp.qa_queue ('near-' || at_us, '["qa-peak-near"]'::JSONB, '["1000000000196"]'::JSONB, pg_temp.qa_moment (at_us))
FROM
  pg_catalog.unnest(ARRAY[5000000, 5999999]) AS at_us;
SELECT
  IS (pg_temp.qa_peak ('qa-peak-near'), 2::BIGINT, 'assignments one microsecond less than one second apart are in one window');
-- The queue row keeps only the last assignment, so only the log shows the first one.
SELECT
  pg_temp.qa_queue ('released', '["qa-peak-released"]'::JSONB, '["1000000000196"]'::JSONB, pg_temp.qa_moment (1000000));
SELECT
  pg_temp.qa_end ('event released', 'released', 'qa-peak-released', pg_temp.qa_moment (2000000));
SELECT
  pg_temp.qa_assign ('released', 'qa-peak-released', pg_temp.qa_moment (3000000));
SELECT
  IS (pg_temp.qa_peak ('qa-peak-released'), 2::BIGINT, 'a released and reassigned queued event counts two times');
SELECT
  pg_temp.qa_queue ('recovered', '["qa-peak-recovered"]'::JSONB, '["1000000000196"]'::JSONB, pg_temp.qa_moment (1000000));
SELECT
  pg_temp.qa_end ('event recovered', 'recovered', 'qa-peak-recovered', pg_temp.qa_moment (2000000));
SELECT
  IS (pg_temp.qa_peak ('qa-peak-recovered'), 1::BIGINT, 'a recovered assignment counts, also when no consumer has the work now');
SELECT
  finish ();
ROLLBACK;
