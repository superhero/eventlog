-- event: procedure created
-- name: consumer_queues_notify
-- A consumer is notified once for each event, with its groups. `choices` maps each group to
-- its consumer, and `attempts` each recovered group to its attempt number (RFC 0057).
-- PostgreSQL delivers the notifications on commit. The payloads come from
-- consumer_queues_notifications. The channel of each consumer comes from its connection
-- (ADR E03). The subquery reads one row by the primary key for each consumer, so the cost does
-- not grow with the number of connections.
CREATE PROCEDURE consumer_queues_notify (event_id NUMERIC, aggregate TEXT, root TEXT, event TEXT, version TEXT, event_body JSONB, choices JSONB, attempts JSONB DEFAULT NULL)
LANGUAGE plpgsql
AS $$
DECLARE
  recipient RECORD;
BEGIN
  FOR recipient IN
    SELECT
    (
        SELECT
          n.channel
        FROM
          connections AS n
        WHERE
          n.connection_id = notified.consumer_id
    ) AS channel,
      notified.payload
    FROM
      consumer_queues_notifications (event_id, aggregate, root, event, version, event_body, choices, attempts) AS notified
  LOOP
    PERFORM
      pg_catalog.pg_notify(recipient.channel, recipient.payload::TEXT);
  END LOOP;
END;
$$;
