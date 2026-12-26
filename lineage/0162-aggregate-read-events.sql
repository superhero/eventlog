-- event: function created
-- name: aggregate_read_events
-- granted_to: reader_aggregate
-- The events of one root of an aggregate, oldest first: the timeline of the root (RFC 0051).
-- event_read reads one event by its ID, so a list of events is its own capability
-- (ADR C04). The event IDs of the root come from the projection aggregates, in the order of
-- its primary key, and each event comes from the log by its ID (RFC 0055). Thus the read
-- costs the same for a root with a short life and for a root with a long life. The recorded
-- time comes from the event. An event is a dead letter when one of its consumer groups
-- has it as a dead letter, handled or not. The root is the exact instance ID, and the
-- aggregate is normalized. The body of a "connection registered" event comes without its
-- token (ADR E03).
-- Custom plans only: a generic plan locks the partition of each aggregate. A custom plan knows
-- the size of the root, and could then scan the log for a large root. The lateral read with
-- LIMIT 1 keeps one read of the key for each event (RFC 0074).
CREATE FUNCTION aggregate_read_events (aggregate TEXT, root TEXT, row_limit INTEGER DEFAULT 1000)
  RETURNS TABLE
  (
    event_id NUMERIC,
    event TEXT,
    version TEXT,
    event_body JSONB,
    recorded TIMESTAMPTZ,
    dead_lettered BOOLEAN
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET plan_cache_mode = force_custom_plan
  AS $$
DECLARE
  aggregate_key TEXT := normalize_lowercased_text (aggregate_read_events.aggregate);
BEGIN
  -- The profiles of the logins are private: each login reads only its own (RFC 0051).
  IF aggregate_key = 'system login' THEN
    RAISE EXCEPTION 'aggregate % holds the private profiles of the logins', aggregate
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF row_limit IS NULL OR row_limit < 1 OR row_limit > build_setting ('limits.read_rows') THEN
    RAISE EXCEPTION 'row limit % is not between 1 and %', row_limit, build_setting ('limits.read_rows')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  SELECT
    l.event_id,
    l.event,
    l.version,
    event_body_redacted (l.aggregate, l.event_body),
    l.recorded_at,
    EXISTS
    (
      SELECT
      FROM
        consumer_queues AS q
      WHERE
        q.event_id = l.event_id
        AND q.consumer_dead_lettered_queued_event IS NOT NULL
    )
  FROM
    aggregates AS a
    CROSS JOIN LATERAL
    (
      SELECT
        e.event_id,
        e.aggregate,
        e.event,
        e.version,
        e.event_body,
        e.recorded_at
      FROM
        log AS e
      WHERE
        e.event_id = a.event_id
      LIMIT 1
    ) AS l
  WHERE
    a.aggregate = aggregate_key
    AND a.root = aggregate_read_events.root
  ORDER BY
    a.event_id
  LIMIT row_limit;
END;
$$;
