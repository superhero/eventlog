-- event: procedure created
-- name: consumers_confirm
-- A confirmation frees the consumer, so it gets the next waiting work of the group (RFC
-- 0023).
-- A confirmation makes the work ongoing. When a limit of the ongoing work is full, the call fails
-- with SQLSTATE 53400, and stores nothing (RFC 0069, question 5). The work stays assigned to the
-- consumer, which confirms it again later. The call does not wait for a slot: it holds the
-- group lock, and the finalization that frees the slot needs that lock.
-- The limit is read under the group lock, with an update for the reason that
-- consumer_queues_assign_waiting gives. The decision is made only here, never in the projection, so a replay
-- does not make it again (ADR B02). Work that this consumer cannot confirm gets the error of the projection.
CREATE PROCEDURE consumers_confirm (consumer_group_name TEXT, consumer_id NUMERIC, confirmed_event_id NUMERIC, INOUT event_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  group_name TEXT := normalize_lowercased_text (consumer_group_name);
  limits RECORD;
  -- The ongoing work of the group, at most its limit, or null when the group has no such limit.
  ongoing BIGINT;
  refused BOOLEAN;
BEGIN
  CALL consumer_group_lock (group_name);
  SELECT
    limited.limit_consumer_ongoing,
    limited.limit_group_ongoing INTO limits
  FROM
    consumer_group_limits AS limited
  WHERE
    limited.consumer_group_name = group_name;
  IF COALESCE(limits.limit_consumer_ongoing, limits.limit_group_ongoing) IS NOT NULL THEN
    UPDATE
      consumer_group_limits AS limited
    SET
      limit_consumer_unconfirmed = limited.limit_consumer_unconfirmed
    WHERE
      limited.consumer_group_name = group_name;
    -- A consumer never holds more than its group, so its own work is counted only when the group
    -- holds at least the limit of the consumer, or has no count.
    IF limits.limit_group_ongoing IS NOT NULL THEN
      SELECT
        counted.ongoing INTO ongoing
      FROM
        consumer_queues_held (group_name, NULL, limits.limit_group_ongoing) AS counted;
    END IF;
    refused := COALESCE(ongoing >= limits.limit_group_ongoing, FALSE);
    IF NOT refused AND limits.limit_consumer_ongoing <= COALESCE(ongoing, limits.limit_consumer_ongoing) THEN
      SELECT
        COUNT(*) >= limits.limit_consumer_ongoing INTO refused
      FROM
        consumer_queues_unfinished (group_name, ARRAY[consumers_confirm.consumer_id], TRUE);
    END IF;
    IF refused THEN
      IF EXISTS
      (
        SELECT
        FROM
          consumer_queues_unfinished (group_name, ARRAY[consumers_confirm.consumer_id], FALSE) AS held
        WHERE
          held.event_id = confirmed_event_id
      ) THEN
        RAISE EXCEPTION 'the ongoing work in group % is at its limit, so event % cannot be confirmed now', group_name, confirmed_event_id
          USING ERRCODE = 'configuration_limit_exceeded', HINT = 'Finalize ongoing work, or wait until another consumer does. Then confirm the event again.';
      END IF;
    END IF;
  END IF;
  CALL log_insert ('system consumer coordination', group_name, 'event confirmed', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (confirmed_event_id), 'consumer_group_name', consumer_group_name, 'consumer_id', event_id_text (consumers_confirm.consumer_id)), event_id, consumers_confirm.consumer_id);
  PERFORM
    consumer_queues_assign_waiting (ARRAY[group_name]);
END;
$$;
