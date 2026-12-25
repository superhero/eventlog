-- event: function created
-- name: consumer_queues_notifications
-- The notification for each consumer of an event: one form for the event, and each
-- consumer's own groups and attempt number (ADR E03, SOP 0010). NOTIFY takes fewer than 8000
-- bytes. A consumer whose groups do not fit even in the smallest form gets them as null, and
-- reads them with consumer_queue_read_groups. A consumer always has a group, so null means
-- "fetch" (RFC 0036, M6). The form comes from the widest list that fits, so one wide consumer
-- does not shorten the notification of the others.
-- `attempts` maps a group to its attempt number when the work was recovered before. A group
-- that it does not list has attempt 1, so a publication passes null and reads nothing. A
-- consumer gets the highest attempt of its groups (RFC 0057).
CREATE FUNCTION consumer_queues_notifications (event_id NUMERIC, aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, choices JSONB, attempts JSONB DEFAULT NULL)
  RETURNS TABLE
  (
    consumer_id NUMERIC,
    payload JSONB
  )
  LANGUAGE plpgsql
  STABLE
  AS $$
DECLARE
  highest_attempt INTEGER := 1;
  smallest JSONB;
  widest_groups JSONB;
  notification JSONB;
BEGIN
  IF attempts IS NOT NULL THEN
    SELECT
      GREATEST (1, pg_catalog.max(listed.value::INTEGER)) INTO highest_attempt
    FROM
      pg_catalog.jsonb_each_text(attempts) AS listed;
  END IF;
  smallest := pg_catalog.jsonb_build_array(event_id_text (event_id), NULL, NULL, NULL, version, NULL, TRUE);
  SELECT
    recipients.value INTO widest_groups
  FROM
  (
    SELECT
      pg_catalog.jsonb_agg(chosen.key ORDER BY chosen.key) AS value
    FROM
      pg_catalog.jsonb_each_text(choices) AS chosen
    GROUP BY
      chosen.value
  ) AS recipients
  WHERE
    pg_catalog.octet_length((smallest || pg_catalog.jsonb_build_array(recipients.value, highest_attempt))::TEXT) < 8000
  ORDER BY
    pg_catalog.octet_length(recipients.value::TEXT) DESC
  LIMIT 1;
  notification := event_notification_form (event_id, aggregate, root, event, version, event_body, widest_groups, highest_attempt);
  RETURN QUERY
  SELECT
    recipient.consumer_id::NUMERIC,
    notification || pg_catalog.jsonb_build_array(
      CASE WHEN pg_catalog.octet_length((notification || pg_catalog.jsonb_build_array(recipient.groups, recipient.attempt))::TEXT) < 8000 THEN
        recipient.groups
      END, recipient.attempt)
  FROM
  (
    SELECT
      chosen.value AS consumer_id,
      pg_catalog.jsonb_agg(chosen.key ORDER BY chosen.key) AS groups,
      COALESCE(pg_catalog.max((attempts ->> chosen.key)::INTEGER), 1) AS attempt
    FROM
      pg_catalog.jsonb_each_text(choices) AS chosen
    GROUP BY
      chosen.value
  ) AS recipient;
END;
$$;
