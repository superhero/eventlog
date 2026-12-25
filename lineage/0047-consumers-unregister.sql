-- event: procedure created
-- name: consumers_unregister
-- A consumer that stops hands back the work that it did not confirm. Each row is released,
-- and keeps its place in the publication order. Then the group's free consumers get the
-- waiting work (RFC 0023). The decisions are events, so a replay does not make them again
-- (ADR B02). Confirmed work stays. The events reference actor_id, the connection that
-- unregisters: the consumer itself, or an administrator (RFC 0051). A consumer that another
-- connection unregisters gets a notification on its channel, which PostgreSQL delivers on
-- commit (ADR E03). A replay does not call this procedure, so it sends nothing (ADR B02).
-- Another connection can unregister only an online consumer. The check comes after the group
-- lock, which a self unregistration also takes, so the two cannot both append "consumer
-- unregistered" (RFC 0051). The check must read the state after the lock, so this path needs
-- READ COMMITTED. Under REPEATABLE READ or SERIALIZABLE, the snapshot can be older than a
-- self unregistration that committed while this call waited for the lock. Thus another
-- isolation level fails with SQLSTATE 25000 before the lock, as a contract registration does
-- (RFC 0044).
CREATE PROCEDURE consumers_unregister (consumer_group_name TEXT, consumer_id NUMERIC, INOUT event_id NUMERIC DEFAULT NULL, actor_id NUMERIC DEFAULT NULL)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  group_name TEXT := normalize_lowercased_text (consumer_group_name);
  unconfirmed NUMERIC;
  appended NUMERIC;
  notice JSONB;
BEGIN
  IF actor_id IS NOT NULL AND actor_id IS DISTINCT FROM consumers_unregister.consumer_id THEN
    IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'unregistering another consumer needs READ COMMITTED, not %', pg_catalog.upper(pg_catalog.current_setting('transaction_isolation'))
        USING ERRCODE = 'invalid_transaction_state', HINT = 'Unregister the consumer in a READ COMMITTED transaction, so the check under the group lock reads the latest state.';
    END IF;
    CALL consumer_group_lock (group_name);
    IF NOT EXISTS
    (
      SELECT
      FROM
        consumers AS registered
      WHERE
        registered.consumer_group_name = group_name
        AND registered.consumer_id = consumers_unregister.consumer_id
        AND registered.consumer_offline IS NULL
    ) THEN
      RAISE EXCEPTION 'consumer % is not online in group %', consumers_unregister.consumer_id, group_name
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END IF;
  CALL log_insert ('system consumer coordination', group_name, 'consumer unregistered', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'consumer_id', event_id_text (consumers_unregister.consumer_id)), event_id, COALESCE(actor_id, consumers_unregister.consumer_id));
  FOR unconfirmed IN
    SELECT
      q.event_id
    FROM
      consumer_queues AS q
    WHERE
      q.consumer_group_name = group_name
      AND q.consumer_id = consumers_unregister.consumer_id
      AND q.consumer_confirmed_queued_event IS NULL
      AND q.consumer_dead_lettered_queued_event IS NULL
    ORDER BY
      q.event_id
  LOOP
    appended := NULL;
    CALL log_insert ('system consumer coordination', group_name, 'event released', '1.0', pg_catalog.jsonb_build_object('event_id', event_id_text (unconfirmed), 'consumer_group_name', group_name, 'consumer_id', event_id_text (consumers_unregister.consumer_id)), appended, COALESCE(actor_id, consumers_unregister.consumer_id));
  END LOOP;
  PERFORM
    consumer_queues_assign_waiting (ARRAY[group_name]);
  notice := consumers_unregistered_notification (group_name, consumers_unregister.consumer_id, event_id, actor_id);
  IF notice IS NOT NULL THEN
    PERFORM
      pg_catalog.pg_notify(n.channel, notice::TEXT)
    FROM
      connections AS n
    WHERE
      n.connection_id = consumers_unregister.consumer_id;
  END IF;
END;
$$;
