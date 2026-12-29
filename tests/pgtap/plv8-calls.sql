BEGIN;
SELECT
  plan (4);
-- Each plv8 call keeps memory in the session until the session ends (RFC 0072). The number of
-- calls gives the growth and is the same in each run, so this test counts calls, not memory.
SET LOCAL track_functions = 'pl';
CREATE TEMPORARY TABLE qa_calls
(
  operation TEXT NOT NULL,
  calls BIGINT NOT NULL,
  PRIMARY KEY (operation)
);
CREATE FUNCTION pg_temp.qa_plv8_calls ()
  RETURNS BIGINT
  LANGUAGE sql
  AS $$
  SELECT
    COALESCE(pg_catalog.sum(f.calls), 0)::BIGINT
  FROM
    pg_catalog.pg_stat_xact_user_functions AS f
    INNER JOIN pg_catalog.pg_proc AS p ON p.oid = f.funcid
    INNER JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
  WHERE
    l.lanname = 'plv8';
$$;
CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-plv8-calls","event":"created","schema":{"type":"object"}}'::JSONB);
CALL log_insert ('system consumer coordination', 'qa-plv8-calls', 'consumer group subscription registered', '1.0', '{"consumer_group_name":"qa-plv8-calls","aggregate":"qa-plv8-calls","event":"created","version":"1.0"}'::JSONB);
CALL consumers_register_with_retry ('qa-plv8-calls', NULL);
DO $$
DECLARE
  BEFORE BIGINT;
  published NUMERIC;
  WORK NUMERIC;
BEGIN
  -- The first events load the validators, so only the later ones count.
  FOR n IN 1..4 LOOP
    CALL log_insert_and_queue_with_retry ('qa-plv8-calls', n::TEXT, 'created', '1.0', '{}'::JSONB, published);
  END LOOP;
  FOR n IN 1..4 LOOP
    SELECT
      q.event_id INTO STRICT WORK
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name = 'qa-plv8-calls'
      AND q.consumer_id = connections_current ()
      AND q.consumer_confirmed_queued_event IS NULL;
    BEFORE := pg_temp.qa_plv8_calls ();
    CALL consumers_confirm_with_retry ('qa-plv8-calls', WORK, published);
    -- Work waits at the first three confirmations, and none at the last.
    IF n >= 3 THEN
      INSERT INTO qa_calls
        VALUES (
          CASE n
          WHEN 3 THEN
            'confirm, work waits'
          ELSE
            'confirm, no work'
          END, pg_temp.qa_plv8_calls () - BEFORE);
    END IF;
    BEFORE := pg_temp.qa_plv8_calls ();
    CALL consumers_finalize_with_retry ('qa-plv8-calls', WORK, published);
    IF n = 3 THEN
      INSERT INTO qa_calls
        VALUES ('finalize', pg_temp.qa_plv8_calls () - BEFORE);
    END IF;
  END LOOP;
  BEFORE := pg_temp.qa_plv8_calls ();
  CALL log_insert_with_retry ('qa-plv8-calls', 'append', 'created', '1.0', '{}'::JSONB, published);
  INSERT INTO qa_calls
    VALUES ('append', pg_temp.qa_plv8_calls () - BEFORE);
END;
$$;
SELECT
  IS (calls, 2::BIGINT, 'an append has 2 plv8 calls')
FROM
  qa_calls
WHERE
  operation = 'append';
SELECT
  IS (calls, 4::BIGINT, 'a confirmation that gives the next work has 4 plv8 calls')
FROM
  qa_calls
WHERE
  operation = 'confirm, work waits';
SELECT
  IS (calls, 2::BIGINT, 'a confirmation with no waiting work has 2 plv8 calls')
FROM
  qa_calls
WHERE
  operation = 'confirm, no work';
SELECT
  IS (calls, 2::BIGINT, 'a finalization has 2 plv8 calls')
FROM
  qa_calls
WHERE
  operation = 'finalize';
SELECT
  finish ();
ROLLBACK;
