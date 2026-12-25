-- event: function created
-- name: consumer_queue_read_ongoing
-- granted_to: reader_consumer_queue
-- Work that is confirmed and not finalized, oldest assignment first. The consumer
-- accepted it, so nothing reassigns it. A dead letter is in its own list (RFC 0029).
-- Whether it is late depends on the consumer, so the list only shows it. Each filter is
-- optional. Only the given filters are in the query, and sorting, also incremental
-- sorting, is off during the call, so an index gives the order (RFC 0033).
CREATE FUNCTION consumer_queue_read_ongoing (aggregate_filter TEXT DEFAULT NULL, group_filter TEXT DEFAULT NULL, consumer_filter NUMERIC DEFAULT NULL, row_limit INTEGER DEFAULT 100)
  RETURNS TABLE
  (
    event_id NUMERIC,
    aggregate TEXT,
    consumer_group_name TEXT,
    consumer_id NUMERIC,
    consumer_assigned_queued_event TIMESTAMPTZ,
    consumer_confirmed_queued_event TIMESTAMPTZ,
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
  state_predicate CONSTANT TEXT := 'q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL';
  query_parts RECORD;
BEGIN
  -- RETURN QUERY EXECUTE sets the output columns, which plpgsql_check cannot see.
  -- @plpgsql_check_options: extra_warnings = off
  IF row_limit IS NULL OR row_limit < 1 OR row_limit > build_setting ('limits.read_rows') THEN
    RAISE EXCEPTION 'row limit % is not between 1 and %', row_limit, build_setting ('limits.read_rows')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The filters, order and source are the same in each list (RFC 0036 DL8).
  query_parts := consumer_queue_list_filters (aggregate_filter IS NOT NULL, group_filter IS NOT NULL, consumer_filter IS NOT NULL, state_predicate, 'q.consumer_assigned_queued_event, q.event_id');
  RETURN QUERY EXECUTE 'SELECT q.event_id, q.aggregate, q.consumer_group_name, q.consumer_id, q.consumer_assigned_queued_event, q.consumer_confirmed_queued_event, q.consumer_due_queued_event, q.consumer_deadline_queued_event FROM ' || query_parts.source || ' WHERE ' || state_predicate || query_parts.filters || ' ORDER BY ' || query_parts.ordering || ' LIMIT $4'
    USING normalize_lowercased_text (aggregate_filter), normalize_lowercased_text (group_filter), consumer_filter, row_limit;
END;
$$;
