-- event: function created
-- name: consumer_queues_pace_pause
-- The pause of the pacer after a failure of a schedule or a group (RFC 0035). The
-- pause after failure n is pacer.failure_pause_ms times 2 to the power of n, at most
-- pacer.failure_pause_max_ms: 0.2 s, 0.4 s and so on up to 10 s by default (RFC 0058). A pure
-- function, so pgTAP proves the policy without a clock (SOP 0021). Private: only the pacer calls it.
CREATE FUNCTION consumer_queues_pace_pause (failures INTEGER)
  RETURNS INTERVAL
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    LEAST (build_setting_seconds ('pacer.failure_pause_max_ms'), build_setting_seconds ('pacer.failure_pause_ms') * 2 ^ failures) * INTERVAL '1 second';
$$;
