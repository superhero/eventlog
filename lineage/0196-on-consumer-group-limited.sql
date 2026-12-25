-- event: function created
-- name: on_consumer_group_limited
-- Called by on_time_work_event, which dispatches the rare events of consumer coordination.
-- The event replaces all limits of the group: a limit that it leaves out is no limit, and the
-- unconfirmed work of a consumer is then 1 (RFC 0069). It takes no work back: a consumer or a
-- group above a new limit gets no work until it is below the limit.
CREATE FUNCTION on_consumer_group_limited (recorded log)
  RETURNS VOID
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO consumer_group_limits AS limited (consumer_group_name, limit_consumer_unconfirmed, limit_consumer_ongoing, limit_consumer_unfinished, limit_group_unconfirmed, limit_group_ongoing, limit_group_unfinished)
    VALUES (normalize_lowercased_text (recorded.event_body ->> 'consumer_group_name'), COALESCE((recorded.event_body ->> 'consumer_unconfirmed')::INTEGER, 1),
      (recorded.event_body ->> 'consumer_ongoing')::INTEGER, (recorded.event_body ->> 'consumer_unfinished')::INTEGER, (recorded.event_body ->> 'group_unconfirmed')::INTEGER, (recorded.event_body ->> 'group_ongoing')::INTEGER, (recorded.event_body ->> 'group_unfinished')::INTEGER)
  ON CONFLICT (consumer_group_name)
    DO UPDATE SET
      limit_consumer_unconfirmed = EXCLUDED.limit_consumer_unconfirmed, limit_consumer_ongoing = EXCLUDED.limit_consumer_ongoing, limit_consumer_unfinished = EXCLUDED.limit_consumer_unfinished, limit_group_unconfirmed = EXCLUDED.limit_group_unconfirmed, limit_group_ongoing = EXCLUDED.limit_group_ongoing, limit_group_unfinished = EXCLUDED.limit_group_unfinished;
  RETURN;
END;
$$;
