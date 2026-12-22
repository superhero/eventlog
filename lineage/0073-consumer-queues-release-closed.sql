-- event: function created
-- name: consumer_queues_release_closed
-- Runs before each assignment in a group, so a consumer whose connection closed gets no new
-- work, and its unfinished work in the group is recovered or dead-lettered (RFC 0026). It
-- returns the closed consumers, which the assignment excludes. Live state is read here and
-- recorded as events, so a replay does not read it (ADR B02).
-- The statistics snapshot is kept for the whole transaction, so it is cleared first: an old
-- snapshot does not list a connection that started after it. All connections are read in one
-- scan: its cost grows less with the group than one lookup for each consumer (RFC 0026).
-- The unfinished work of a closed connection is recovered or becomes a dead letter, as the
-- recovery mode and limit of its subscription say (RFC 0057). A recovery gives the work back
-- to the group, in its place. A dead letter stays, because what happened to it depends on the
-- domain (RFC 0029). Each group records its own recoveries and dead letters. A dead letter locks its group, so one for another group would take
-- that lock out of name order, and can deadlock (RFC 0036, DL1). The scan reads the online
-- consumers and the draining ones: offline, but still holding such work. A consumer can
-- unregister before its connection closes (DL3), and a closure found in another group sets
-- the consumer offline here. The projections mark a draining consumer when these events
-- happen, so the scan reads two small indexes, and does not search the queue (DL5).
-- Two groups can find one closed connection at once. The one that does not get the lock
-- skips it, and does not wait, so the two cannot deadlock. Its work in this group is
-- released at a later assignment, after the closure is committed.
CREATE FUNCTION consumer_queues_release_closed (group_name TEXT)
  RETURNS NUMERIC[]
  LANGUAGE plpgsql
  AS $$
DECLARE
  closed NUMERIC[];
  closing NUMERIC;
  appended NUMERIC;
  item RECORD;
  recovery RECORD;
BEGIN
  CALL consumer_group_lock (group_name);
  PERFORM
    pg_catalog.pg_stat_clear_snapshot();
  WITH candidates ( consumer_id) AS
  (
    SELECT
      registered.consumer_id
    FROM
      consumers AS registered
    WHERE
      registered.consumer_group_name = group_name
      AND registered.consumer_offline IS NULL
    UNION ALL
    SELECT
      registered.consumer_id
    FROM
      consumers AS registered
    WHERE
      registered.consumer_group_name = group_name
      AND registered.consumer_draining
  )
  SELECT
    COALESCE(pg_catalog.array_agg(candidate.consumer_id ORDER BY candidate.consumer_id), '{}') INTO closed
  FROM
    candidates AS candidate
    JOIN connections AS connection ON connection.connection_id = candidate.consumer_id
  WHERE
    NOT EXISTS
    (
      SELECT
      FROM
        log_administrator.connection_starts (NULL) AS activity
      WHERE
        activity.pid = connection.pg_backend_pid
        AND activity.backend_start = connection.pg_backend_start
    );
  -- The test of the record is a second statement, after the lock. Under READ COMMITTED, it then
  -- has a new snapshot, which sees a closure that another group committed before it released
  -- the lock. In one expression with the lock, the snapshot would be from before the lock.
  -- Under REPEATABLE READ or SERIALIZABLE, the snapshot is from before the lock, so it can miss
  -- a closure that another group committed. Then the primary key of connections_closed refuses
  -- the second record, and the call fails with 40001, so the caller retries in a new
  -- transaction (ADR C02). The sub-block runs only when a closure is recorded, a rare branch.
  FOREACH closing IN ARRAY closed LOOP
    IF pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('eventlog:connection-closed'), pg_catalog.hashtext(closing::TEXT)) THEN
      IF NOT EXISTS
      (
        SELECT
        FROM
          connections_closed AS recorded
        WHERE
          recorded.connection_id = closing
      ) THEN
        appended := NULL;
        BEGIN
          CALL log_insert ('system connection', closing::TEXT, 'connection closed', '1.0', pg_catalog.jsonb_build_object('connection_id', event_id_text (closing)), appended);
        EXCEPTION
          WHEN unique_violation THEN
            RAISE EXCEPTION 'another transaction recorded the closure of connection % after the snapshot of this transaction', closing
              USING ERRCODE = 'serialization_failure', HINT = 'Run the transaction again, or use READ COMMITTED.';
        END;
      END IF;
    END IF;
  END LOOP;
  -- Most assignments find no closed connection, so they skip this query. The recovery mode
  -- and limit of each item are read only here (RFC 0057). DLQ_RECOVERY gives confirmed work
  -- back to the group until its limit. Each other mode dead-letters it. Confirmed work that
  -- has a deadline also becomes a dead letter, also before the deadline: its side effect can
  -- have started, and recovered work whose deadline passes later would expire as work that
  -- never started (RFC 0035). The closure reads no clock. A NULL limit has no limit.
  IF closed <> '{}' THEN
    FOR item IN
      SELECT
        queued.event_id,
        queued.consumer_id,
        queued.consumer_recoveries,
        queued.consumer_deadline_queued_event
      FROM
        consumer_queues AS queued
        JOIN connections_closed AS recorded ON recorded.connection_id = queued.consumer_id
      WHERE
        queued.consumer_group_name = group_name
        AND queued.consumer_id = ANY (closed)
        AND queued.consumer_confirmed_queued_event IS NOT NULL
        AND queued.consumer_finalized_queued_event IS NULL
        AND queued.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
        queued.event_id
    LOOP
      recovery := consumer_group_recovery (group_name, item.event_id);
      appended := NULL;
      CALL log_insert ('system consumer coordination', group_name, CASE WHEN recovery.recovery_mode = 'DLQ_RECOVERY' AND (recovery.recovery_limit IS NULL OR item.consumer_recoveries < recovery.recovery_limit) AND item.consumer_deadline_queued_event IS NULL THEN
          'event recovered'
        ELSE
          'event dead-lettered'
        END, '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (item.event_id), 'consumer_group_name', group_name, 'consumer_id', event_id_text (item.consumer_id)), appended);
    END LOOP;
  END IF;
  -- Unconfirmed work goes back to the group until its limit, except with NO_RECOVERY. After
  -- the limit, or with NO_RECOVERY, it is a dead letter (RFC 0057). A NULL limit, of the index
  -- builder, has no limit. Unconfirmed work did not start, so a passed deadline expires it
  -- later, as released work (RFC 0035).
  FOR item IN
    SELECT
      queued.event_id,
      queued.consumer_id,
      queued.consumer_recoveries
    FROM
      consumer_queues AS queued
      JOIN connections_closed AS recorded ON recorded.connection_id = queued.consumer_id
    WHERE
      queued.consumer_group_name = group_name
      AND queued.consumer_id IS NOT NULL
      AND queued.consumer_confirmed_queued_event IS NULL
      AND queued.consumer_dead_lettered_queued_event IS NULL
    ORDER BY
      queued.event_id
  LOOP
    recovery := consumer_group_recovery (group_name, item.event_id);
    appended := NULL;
    CALL log_insert ('system consumer coordination', group_name, CASE WHEN recovery.recovery_mode <> 'NO_RECOVERY' AND (recovery.recovery_limit IS NULL OR item.consumer_recoveries < recovery.recovery_limit) THEN
        'event recovered'
      ELSE
        'event dead-lettered'
      END, '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (item.event_id), 'consumer_group_name', group_name, 'consumer_id', event_id_text (item.consumer_id)), appended);
  END LOOP;
  RETURN closed;
END;
$$;
