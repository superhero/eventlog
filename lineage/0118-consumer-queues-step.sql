-- event: procedure created
-- name: consumer_queues_step
-- One step of the pacer for one group (RFC 0035). Under the group lock, it first expires the
-- unassigned work whose deadline has passed, oldest deadline first, and then assigns the work
-- that the group's pace allows at the clock: work without a due time, and due work whose time
-- has passed, in the order in which it became assignable (RFC 0062). The system job calls it
-- with clock_timestamp(), and a test with a later clock. The decisions are events, so a
-- replay does not make them again (ADR B02).
-- Private: only the owner's job runs it.
CREATE PROCEDURE consumer_queues_step (group_name TEXT, clock TIMESTAMPTZ)
LANGUAGE plpgsql
AS $$
DECLARE
  stepped TEXT := normalize_lowercased_text (group_name);
  expiring NUMERIC;
  appended NUMERIC;
BEGIN
  IF clock IS NULL THEN
    RAISE EXCEPTION 'the step needs a clock'
      USING ERRCODE = 'null_value_not_allowed', HINT = 'Pass clock_timestamp().';
  END IF;
  CALL consumer_group_lock (stepped);
  FOR expiring IN
    SELECT
      q.event_id
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name = stepped
      AND q.consumer_id IS NULL
      AND q.consumer_deadline_queued_event IS NOT NULL
      AND q.consumer_deadline_queued_event <= clock
      AND q.consumer_expired_queued_event IS NULL
    ORDER BY
      q.consumer_deadline_queued_event,
      q.event_id
  LOOP
    appended := NULL;
    CALL log_insert ('system consumer coordination', stepped, 'event expired', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (expiring), 'consumer_group_name', stepped), appended);
  END LOOP;
  PERFORM
    consumer_queues_assign_waiting (ARRAY[stepped], NULL, clock);
END;
$$;
