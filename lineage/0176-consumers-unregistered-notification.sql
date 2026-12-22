-- event: function created
-- name: consumers_unregistered_notification
-- The notification to a consumer that another connection unregisters, for example an
-- administrator through consumers_unregister_other_with_retry (RFC 0051). Without it, the
-- consumer keeps its LISTEN and gets no work. The payload is a JSON object, and the work
-- notifications are JSON arrays, so a consumer can tell the two apart (SOP 0010). It is null
-- when the consumer unregisters itself, because the consumer then knows. NOTIFY takes fewer
-- than 8000 bytes, so a group name that does not fit is null.
CREATE FUNCTION consumers_unregistered_notification (consumer_group_name TEXT, consumer_id NUMERIC, event_id NUMERIC, actor_id NUMERIC)
  RETURNS JSONB
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    CASE WHEN actor_id IS NULL
      OR actor_id = consumer_id THEN
      NULL
    WHEN pg_catalog.octet_length(notice.value::TEXT) < 8000 THEN
      notice.value
    ELSE
      notice.value || pg_catalog.jsonb_build_object('consumer_group_name', NULL)
    END
  FROM
  (
    SELECT
      pg_catalog.jsonb_build_object('event', 'consumer unregistered', 'event_id', event_id_text (event_id), 'consumer_group_name', consumer_group_name, 'consumer_id', event_id_text (consumer_id), 'connection_id', event_id_text (actor_id)) AS value
  ) AS notice
$$;
