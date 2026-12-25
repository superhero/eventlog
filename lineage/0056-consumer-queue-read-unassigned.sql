-- event: function created
-- name: consumer_queue_read_unassigned
-- granted_to: reader_consumer_queue
-- Work that waits for a consumer, highest latency first. The latency is the time since
-- the publication, from the time of the event in the log. The event ID order is the order
-- of the publications, so the oldest event comes first and the index gives the order. Each
-- filter is optional. Only the given filters are in the query, and sorting, also
-- incremental sorting, is off during the call, so an index gives the order (RFC 0033).
-- Work that is not due yet is listed with its due time and deadline.
-- Expired work waits no more, so it is not listed (RFC 0035).
CREATE FUNCTION consumer_queue_read_unassigned (aggregate_filter TEXT DEFAULT NULL, group_filter TEXT DEFAULT NULL, row_limit INTEGER DEFAULT 100)
  RETURNS TABLE
  (
    event_id NUMERIC,
    aggregate TEXT,
    consumer_group_name TEXT,
    latency INTERVAL,
    consumer_due_queued_event TIMESTAMPTZ,
    consumer_deadline_queued_event TIMESTAMPTZ
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET enable_sort = OFF
  SET enable_incremental_sort = OFF
  AS $$
DECLARE
  state_predicate CONSTANT TEXT := 'q.consumer_id IS NULL AND q.consumer_expired_queued_event IS NULL';
  query_parts RECORD;
BEGIN
  -- RETURN QUERY EXECUTE sets the output columns, which plpgsql_check cannot see.
  -- @plpgsql_check_options: extra_warnings = off
  IF row_limit IS NULL OR row_limit < 1 OR row_limit > build_setting ('limits.read_rows') THEN
    RAISE EXCEPTION 'row limit % is not between 1 and %', row_limit, build_setting ('limits.read_rows')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The filters, order and source are the same in each list (RFC 0036 DL8). This list
  -- has no consumer filter.
  query_parts := consumer_queue_list_filters (aggregate_filter IS NOT NULL, group_filter IS NOT NULL, FALSE, state_predicate, 'q.event_id');
  RETURN QUERY EXECUTE 'SELECT q.event_id, q.aggregate, q.consumer_group_name, pg_catalog.now() - (SELECT l.recorded_at FROM log AS l WHERE l.event_id = q.event_id), q.consumer_due_queued_event, q.consumer_deadline_queued_event FROM ' || query_parts.source || ' WHERE ' || state_predicate || query_parts.filters || ' ORDER BY ' || query_parts.ordering || ' LIMIT $3'
    USING normalize_lowercased_text (aggregate_filter), normalize_lowercased_text (group_filter), row_limit;
END;
$$;
