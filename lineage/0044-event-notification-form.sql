-- event: function created
-- name: event_notification_form
-- NOTIFY requires fewer than 8000 bytes. The form is chosen from the longest list of groups
-- that a recipient gets, and the highest attempt number, so every recipient of the event gets
-- the same form. The caller appends each recipient's own groups and attempt number. The
-- order is: event ID, aggregate, root, event, version, body, and whether the body is left
-- out (RFC 0044). The groups and the attempt number come after them (RFC 0057).
CREATE FUNCTION event_notification_form (event_id NUMERIC, aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, widest_groups JSONB, highest_attempt INTEGER)
  RETURNS JSONB
  LANGUAGE plpgsql
  STABLE
  AS $$
DECLARE
  notification JSONB := pg_catalog.jsonb_build_array(event_id_text (event_id), aggregate, root, event, version, event_body, FALSE);
  tail JSONB := pg_catalog.jsonb_build_array(widest_groups, highest_attempt);
BEGIN
  IF pg_catalog.octet_length((notification || tail)::TEXT) >= 8000 THEN
    notification := pg_catalog.jsonb_build_array(event_id_text (event_id), aggregate, root, event, version, NULL, TRUE);
    IF pg_catalog.octet_length((notification || tail)::TEXT) >= 8000 THEN
      notification := pg_catalog.jsonb_build_array(event_id_text (event_id), NULL, NULL, NULL, version, NULL, TRUE);
    END IF;
  END IF;
  RETURN notification;
END;
$$;
