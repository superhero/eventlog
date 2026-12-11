-- event: function created
-- name: on_consumer_group_unpaced
-- Called by on_time_work_event, which dispatches the rare events of RFC 0035.
-- The group's work is no longer limited (RFC 0035). A group that is not paced stays as it is,
-- as a removed subscription that does not exist does.
CREATE FUNCTION on_consumer_group_unpaced (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
BEGIN
  DELETE FROM consumer_group_paces AS paced
  WHERE paced.consumer_group_name = normalize_lowercased_text (recorded.event_body ->> 'consumer_group_name');
  RETURN;
END;
$$;
