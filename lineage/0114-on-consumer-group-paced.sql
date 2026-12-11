-- event: function created
-- name: on_consumer_group_paced
-- Called by on_time_work_event, which dispatches the rare events of RFC 0035.
-- A pace replaces the group's earlier pace (RFC 0035). The newest times that fit the new pace
-- are kept, so a change of pace does not free the window at once. A group that was not paced
-- starts with no times, so its first event goes at once.
CREATE FUNCTION on_consumer_group_paced (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO consumer_group_paces AS paced (consumer_group_name, pace_events, pace_seconds)
    VALUES (normalize_lowercased_text (recorded.event_body ->> 'consumer_group_name'),
      (recorded.event_body ->> 'events')::INTEGER, (recorded.event_body ->> 'seconds')::INTEGER)
  ON CONFLICT (consumer_group_name)
    DO UPDATE SET
      pace_events = EXCLUDED.pace_events, pace_seconds = EXCLUDED.pace_seconds, pace_assigned = paced.pace_assigned[GREATEST (1, pg_catalog.cardinality(paced.pace_assigned) - EXCLUDED.pace_events + 1) :];
  RETURN;
END;
$$;
