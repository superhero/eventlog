-- event: function created
-- name: consumer_queues_pace_pause
-- The pause of the pacer after a failure of a schedule or a group (RFC 0035): 0.2 s after the
-- first failure, doubled after each next one, at most 10 s. A pure function, so pgTAP proves
-- the policy without a clock (SOP 0021). Private: only the pacer calls it.
CREATE FUNCTION consumer_queues_pace_pause (failures INTEGER)
  RETURNS INTERVAL
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    LEAST (10, 0.1 * 2 ^ failures) * INTERVAL '1 second';
$$;
