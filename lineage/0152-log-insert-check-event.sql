-- event: procedure created
-- name: log_insert_check_event
-- The checks of an append that depend only on the aggregate, the event and the roles of the
-- caller. The batch append calls it, and runs it once for each batch (RFC 0052).
-- log_insert_with_retry has the same body inline, and a pgTAP test keeps the two equal. The
-- guards compare names only, so they can come before the layers that they guard (RFC 0031).
CREATE PROCEDURE log_insert_check_event (aggregate TEXT, event TEXT)
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT pg_catalog.pg_has_role(SESSION_USER, 'writer_log', 'MEMBER') AND NOT aggregate_is_system (aggregate) THEN
    RAISE EXCEPTION 'only writers can append to aggregate %', aggregate
      USING ERRCODE = 'insufficient_privilege', HINT = 'Publishers can append only to system aggregates.';
  END IF;
  -- The word "system" starts only the four system aggregates that a client appends to (RFC 0044).
  -- "system login" has its own entry point, login_profiles_save_with_retry, so it is refused here.
  IF aggregate_is_system (aggregate) AND aggregate NOT IN ('system contract', 'system consumer coordination', 'system derived behavior', 'system connection') THEN
    RAISE EXCEPTION 'aggregate % is reserved for the system', aggregate
      USING ERRCODE = 'insufficient_privilege', HINT = 'An aggregate that starts with the word system is a system aggregate.';
  END IF;
  -- One test of the aggregate for each append: the checks below it are for rare events.
  IF aggregate = 'system derived behavior' THEN
    IF NOT pg_catalog.pg_has_role(SESSION_USER, 'deriver_log', 'MEMBER') THEN
      RAISE EXCEPTION 'only derivers can append to aggregate %', aggregate
        USING ERRCODE = 'insufficient_privilege', HINT = 'Derived behavior runs as the owner, so it needs deriver_log.';
    END IF;
    IF event IN ('concurrent index scheduled', 'concurrent index succeeded', 'concurrent index failed') THEN
      RAISE EXCEPTION 'only the system appends %', event
        USING ERRCODE = 'insufficient_privilege', HINT = 'The index builder appends the result. Schedule a build with concurrent_indexes_schedule_with_retry, which needs indexer_log (RFC 0031).';
    END IF;
  END IF;
  IF aggregate = 'system connection' THEN
    RAISE EXCEPTION 'only the system appends %', event
      USING ERRCODE = 'insufficient_privilege', HINT = 'A connection is recorded by the first append from it.';
  END IF;
  IF aggregate = 'system consumer coordination' AND event IN ('event dead-lettered', 'event recovered') THEN
    RAISE EXCEPTION 'only the system appends %', event
      USING ERRCODE = 'insufficient_privilege', HINT = 'An assignment recovers or dead-letters the unfinished work of a closed connection.';
  END IF;
  IF aggregate = 'system consumer coordination' AND event = 'dead letter handled' THEN
    RAISE EXCEPTION 'only the handle entry point can append %', event
      USING ERRCODE = 'insufficient_privilege', HINT = 'Handle a dead letter with consumers_handle_dead_letter_with_retry, on any connection.';
  END IF;
  -- The step decides these from the clock, in the live path only (RFC 0035).
  IF aggregate = 'system consumer coordination' AND event IN ('event expired', 'schedule run') THEN
    RAISE EXCEPTION 'only the system appends %', event
      USING ERRCODE = 'insufficient_privilege', HINT = 'The step expires work after its deadline, and runs a schedule after its due time.';
  END IF;
  -- A pace limits the work of a whole group, so it is a capability of its own (ADR C04,
  -- RFC 0035). The role adds to the role that calls this procedure, and grants nothing alone.
  IF aggregate = 'system consumer coordination' AND event IN ('consumer group paced', 'consumer group unpaced') AND NOT pg_catalog.pg_has_role(SESSION_USER, 'pacer_consumer_group', 'MEMBER') THEN
    RAISE EXCEPTION 'only pacers can append %', event
      USING ERRCODE = 'insufficient_privilege', HINT = 'Pacing a group needs pacer_consumer_group.';
  END IF;
  -- A limit reduces the work of a whole group too, and has a role of its own (RFC 0069).
  IF aggregate = 'system consumer coordination' AND event IN ('consumer group limited', 'consumer group unlimited') AND NOT pg_catalog.pg_has_role(SESSION_USER, 'limiter_consumer_group', 'MEMBER') THEN
    RAISE EXCEPTION 'only limiters can append %', event
      USING ERRCODE = 'insufficient_privilege', HINT = 'Limiting a group needs limiter_consumer_group.';
  END IF;
  -- A schedule publishes its event later, as the system, so it needs both the right to
  -- publish and its own role (ADR C04, RFC 0035).
  IF aggregate = 'system consumer coordination' AND event IN ('schedule registered', 'schedule removed') THEN
    IF NOT (pg_catalog.pg_has_role(SESSION_USER, 'publisher_log', 'MEMBER') AND pg_catalog.pg_has_role(SESSION_USER, 'scheduler_log', 'MEMBER')) THEN
      RAISE EXCEPTION 'only schedulers that are publishers can append %', event
        USING ERRCODE = 'insufficient_privilege', HINT = 'A schedule publishes events, so it needs scheduler_log and publisher_log.';
    END IF;
  END IF;
  IF aggregate = 'system consumer coordination' AND event IN ('consumer unregistered', 'event released') THEN
    RAISE EXCEPTION 'only the unregister entry point can append %', event
      USING ERRCODE = 'insufficient_privilege', HINT = 'Unregister with consumers_unregister_with_retry, which also reassigns unconfirmed work.';
  END IF;
  IF aggregate = 'system consumer coordination' AND event IN ('consumer registered', 'event confirmed', 'event finalized') THEN
    RAISE EXCEPTION 'only the % entry point can append %', CASE event
      WHEN 'consumer registered' THEN
        'register'
      WHEN 'event confirmed' THEN
        'confirm'
      ELSE
        'finalize'
      END, event
      USING ERRCODE = 'insufficient_privilege', HINT = 'Use consumers_register_with_retry, consumers_confirm_with_retry or consumers_finalize_with_retry, which also assign waiting work.';
  END IF;
  IF aggregate = 'system consumer coordination' AND event IN ('event queued', 'event assigned') THEN
    RAISE EXCEPTION 'only a publication can append %', event
      USING ERRCODE = 'insufficient_privilege', HINT = 'Publish the event with the publish procedure.';
  END IF;
END;
$$;
