-- event: function created
-- name: consumer_group_recovery
-- The recovery mode and limit of the work of a group for one event, for the closure of a
-- connection (RFC 0057). The routes of the event's contract give the group's subscriptions
-- that match it. When several match, the lowest mode and the lowest limit apply: NO_RECOVERY
-- before ACK_RECOVERY before DLQ_RECOVERY, so a side effect runs a second time only if each
-- subscription accepts it. Without a match, for example after the subscription was removed,
-- the settings recovery.default_mode and recovery.default_limit apply (RFC 0058). The group
-- "index builder" has no subscription: the system queues its work (RFC 0031). It keeps its
-- behavior from before RFC 0057, and no setting changes it: ACK_RECOVERY with no limit, which
-- is a NULL limit (review round 7). Its unconfirmed work goes back to the group at each
-- closure, and only a run of the builder can take it. The test of the name is safe: a client
-- cannot register a subscription or a consumer of the group "index builder" (ADR C04). The
-- closure reads this once for each item of a closed connection, so a publication pays
-- nothing. The decision is an event, so a replay does not read this again (ADR B02). PL/pgSQL,
-- because the settings come later in the lineage, and a SQL function checks its body when it is
-- created.
CREATE FUNCTION consumer_group_recovery (group_name TEXT, queued_event_id NUMERIC, OUT recovery_mode TEXT, OUT recovery_limit INTEGER)
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  SELECT
    CASE WHEN group_name = 'index builder' THEN
      'ACK_RECOVERY'
    ELSE
      COALESCE((ARRAY['NO_RECOVERY', 'ACK_RECOVERY', 'DLQ_RECOVERY'])[pg_catalog.min(
        CASE g.recovery_mode
        WHEN 'NO_RECOVERY' THEN
          1
        WHEN 'ACK_RECOVERY' THEN
          2
        ELSE
          3
        END)], system_setting_value ('recovery.default_mode') #>> '{}')
    END,
    CASE WHEN group_name = 'index builder' THEN
      NULL
    ELSE
      COALESCE(pg_catalog.min(g.recovery_limit), (system_setting_value ('recovery.default_limit'))::INTEGER)
    END INTO recovery_mode,
    recovery_limit
  FROM
    log AS e
    JOIN consumer_group_routes AS r ON r.aggregate = e.aggregate
      AND r.event = e.event
      AND r.version = e.version
    JOIN consumer_groups AS g ON g.consumer_group_name = r.consumer_group_name
      AND g.aggregate_pattern = r.aggregate_pattern
      AND g.event_pattern = r.event_pattern
      AND g.version_pattern = r.version_pattern
  WHERE
    e.event_id = queued_event_id
    AND r.consumer_group_name = group_name;
END;
$$;
