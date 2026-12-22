-- event: procedure created
-- name: consumer_queues_notify
-- A consumer is notified once for each event, with its groups. `choices` maps each group to
-- its consumer, and `attempts` each recovered group to its attempt number (RFC 0057).
-- PostgreSQL delivers the notifications on commit. The payloads come from
-- consumer_queues_notifications.
CREATE PROCEDURE consumer_queues_notify (event_id NUMERIC, aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, choices JSONB, attempts JSONB DEFAULT NULL)
LANGUAGE plpgsql
AS $$
DECLARE
  recipient RECORD;
BEGIN
  FOR recipient IN
    SELECT
      *
    FROM
      consumer_queues_notifications (event_id, aggregate, root, event, version, event_body, choices, attempts)
  LOOP
    PERFORM
      pg_catalog.pg_notify('consumer_' || recipient.consumer_id, recipient.payload::TEXT);
  END LOOP;
END;
$$;
