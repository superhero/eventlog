-- event: function created
-- name: on_time_work_event
-- One trigger for the six rare events of pacing, due work and schedules (RFC 0035). Each
-- trigger on log tests its WHEN clause on every append. Six triggers cost about
-- 5 % of a lifecycle cycle, so the six events share one (RFC 0035, measurement). A handled
-- dead letter is rare too, so it shares the trigger (RFC 0029), and so does a recovery, which
-- only the closure of a connection appends (RFC 0057). The two events of the limits of a group
-- are rare in the same way (RFC 0069).
CREATE FUNCTION on_time_work_event ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.event = 'consumer group paced' THEN
    PERFORM
      on_consumer_group_paced (NEW);
  ELSIF NEW.event = 'consumer group unpaced' THEN
    PERFORM
      on_consumer_group_unpaced (NEW);
  ELSIF NEW.event = 'event expired' THEN
    PERFORM
      on_event_expired (NEW);
  ELSIF NEW.event = 'schedule registered' THEN
    PERFORM
      on_schedule_registered (NEW);
  ELSIF NEW.event = 'schedule removed' THEN
    PERFORM
      on_schedule_removed (NEW);
  ELSIF NEW.event = 'schedule run' THEN
    PERFORM
      on_schedule_run (NEW);
  ELSIF NEW.event = 'dead letter handled' THEN
    PERFORM
      on_dead_letter_handled (NEW);
  ELSIF NEW.event = 'event recovered' THEN
    PERFORM
      on_event_recovered (NEW);
  ELSIF NEW.event = 'consumer group limited' THEN
    PERFORM
      on_consumer_group_limited (NEW);
  ELSIF NEW.event = 'consumer group unlimited' THEN
    PERFORM
      on_consumer_group_unlimited (NEW);
  END IF;
  RETURN NULL;
END;
$$;
