-- event: function created
-- name: on_consumer_group_unlimited
-- Called by on_time_work_event, which dispatches the rare events of consumer coordination.
-- Removes the limits of the group (RFC 0069). Each consumer keeps its limit of one unconfirmed
-- event. A group without limits stays as it is, as in on_consumer_group_unpaced.
CREATE FUNCTION on_consumer_group_unlimited (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
BEGIN
  DELETE FROM consumer_group_limits AS limited
  WHERE limited.consumer_group_name = normalize_lowercased_text (recorded.event_body ->> 'consumer_group_name');
  RETURN;
END;
$$;
