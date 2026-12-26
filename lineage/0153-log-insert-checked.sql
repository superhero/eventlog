-- event: procedure created
-- name: log_insert_checked
-- Appends one event after the checks that depend on its root and body. The caller runs
-- log_insert_check_event first. The batch append calls it for each item (RFC 0052).
-- log_insert_with_retry has the same body inline, and a pgTAP test keeps the two equal, so
-- each item of a batch gets the checks of a single append. The schedule guard calls
-- the schedule lock of a later layer, which exists before any schedule event can be
-- appended. In the same way, an unpace calls the assignment of a later layer.
CREATE PROCEDURE log_insert_checked (aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
AS $$
DECLARE
  expected_root TEXT;
BEGIN
  -- The schedule lock comes before the event ID, so a run and a registration or removal of
  -- the schedule commit in ID order.
  IF aggregate = 'system consumer coordination' AND event IN ('schedule registered', 'schedule removed') THEN
    CALL schedule_lock (event_body ->> 'schedule_name');
  END IF;
  -- A system contract that no event uses yet can be removed, and then the system's own
  -- append fails (RFC 0032).
  IF aggregate = 'system contract' AND aggregate_is_system (normalize_lowercased_text (event_body ->> 'aggregate')) THEN
    RAISE EXCEPTION 'only the system registers or removes contracts of aggregate %', event_body ->> 'aggregate'
      USING ERRCODE = 'insufficient_privilege', HINT = 'The system appends its own events, so their contracts are part of the setup.';
  END IF;
  -- A structure or coordination event has the root of the object that it is about (RFC
  -- 0044). The system sets the root of a contract event. A body without the name is left
  -- for validation to reject.
  IF aggregate IN ('system derived behavior', 'system consumer coordination') THEN
    expected_root := CASE WHEN aggregate = 'system derived behavior' THEN
      event_body ->> 'name'
    WHEN event IN ('schedule registered', 'schedule removed') THEN
      normalize_lowercased_text (event_body ->> 'schedule_name')
    ELSE
      normalize_lowercased_text (event_body ->> 'consumer_group_name')
    END;
    IF root IS DISTINCT FROM expected_root AND expected_root IS NOT NULL THEN
      RAISE EXCEPTION 'the root of % is %, not %', event, expected_root, root
        USING ERRCODE = 'invalid_parameter_value', HINT = 'The root of a structure event is the name of its object. The root of a coordination event is the normalized name of its consumer group or schedule.';
    END IF;
    -- The system queues the work of the group "index builder", and the builder gives the
    -- definition of each item to pg_cron, which runs it as the owner. A subscription of that
    -- group would let a client run any SQL as the owner (ADR C04, RFC 0031). The system
    -- needs no subscription for it, so the name is refused for everyone. A limit could stop
    -- the builds, because the builder finalizes with no assignment pass (RFC 0069).
    IF event IN ('consumer group subscription registered', 'consumer group limited') AND expected_root = 'index builder' THEN
      RAISE EXCEPTION 'consumer group % is reserved for the system', expected_root
        USING ERRCODE = 'insufficient_privilege', HINT = 'The index builder is the only consumer of this group. Use a different name.';
    END IF;
  END IF;
  -- A subscription without a recovery mode or limit gets the build settings of the defaults in its body
  -- before the insert. Thus the projection reads only the body, and a replay gives the
  -- subscription the values of its registration (ADR B02, RFC 0058, review round 6).
  IF aggregate = 'system consumer coordination' AND event = 'consumer group subscription registered' AND pg_catalog.jsonb_typeof(event_body) = 'object' THEN
    event_body := pg_catalog.jsonb_build_object('recovery_mode', build_setting ('recovery.default_mode'), 'recovery_limit', build_setting ('recovery.default_limit')) || event_body;
  END IF;
  CALL event_body_check (aggregate, event_body);
  CALL contract_reject_supplied_version (aggregate, event, event_body);
  CALL log_insert (aggregate, root, event, version, event_body, event_id);
  -- An append of an idempotent event that its root already has is skipped, and gives the ID
  -- of the event that exists (RFC 0057, question 4).
  IF event_id IS NULL THEN
    event_id := aggregate_root_event_id (aggregate, root, event);
  END IF;
  -- The pacer steps only paced groups, so an unpaced group gets its waiting work here, as
  -- after a registration (developer). A change of the limits can free slots, so it does the
  -- same (RFC 0069). The projections only change the pace or the limits, so a replay assigns
  -- nothing (ADR B02).
  IF aggregate = 'system consumer coordination' AND event IN ('consumer group unpaced', 'consumer group limited', 'consumer group unlimited') THEN
    PERFORM
      consumer_queues_assign_waiting (ARRAY[normalize_lowercased_text (event_body ->> 'consumer_group_name')]);
  END IF;
END;
$$;
