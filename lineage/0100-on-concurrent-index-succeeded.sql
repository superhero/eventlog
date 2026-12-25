-- event: function created
-- name: on_concurrent_index_succeeded
-- Live, the builder made the change before this event, so this does nothing. A replay does
-- not wait for a build, so this makes the change without CONCURRENTLY, which is safe
-- because no other writer uses the new database (RFC 0031). It reads the catalog first:
-- CREATE INDEX IF NOT EXISTS would lock out writers before it checks (F2).
CREATE FUNCTION on_concurrent_index_succeeded ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  scheduled JSONB;
  present BOOLEAN;
BEGIN
  SELECT
    stored.event_body INTO scheduled
  FROM
    log AS stored
  WHERE
    stored.event_id = (NEW.event_body ->> 'scheduled_event_id')::NUMERIC
    AND stored.aggregate = 'system derived behavior'
    AND stored.event = 'concurrent index scheduled'
    AND stored.event_body ->> 'name' = NEW.event_body ->> 'name';
  IF scheduled IS NULL THEN
    RAISE EXCEPTION 'concurrent index % was not scheduled by event %', NEW.event_body ->> 'name', NEW.event_body ->> 'scheduled_event_id'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  present := derived_behavior_object_count ('index', scheduled ->> 'name') > 0;
  IF (scheduled ->> 'action' = 'create') <> present THEN
    EXECUTE pg_catalog.regexp_replace(scheduled ->> 'definition', ' CONCURRENTLY ', ' ');
  END IF;
  RETURN NULL;
END;
$$;
