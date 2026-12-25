-- event: function created
-- name: consumer_queue_read_dead_letters
-- granted_to: reader_consumer_queue
-- Confirmed work whose connection closed before it was finalized, oldest dead letter
-- first (RFC 0029). What happened to it depends on the domain, so the list only shows it.
-- Each filter is optional. Only the given filters are in the query, and sorting is off
-- during the call, so an index gives the order (RFC 0033).
-- A handled dead letter leaves the list. The handled filter shows only the handled ones. The
-- open dead letters stay few, so each filter has its own index without handled rows. The
-- handled ones only grow, so one index, by group, serves them: the group's service reads its
-- own history (RFC 0029).
-- The root, the event and its time come from the log, because the root stays only there. The list
-- sorts by one column, in either direction, with the event ID as the second key (RFC 0053).
-- An index gives the order of the dead-lettered time in both directions. Each other column
-- turns sorting on, and sorts the rows in memory.
CREATE FUNCTION consumer_queue_read_dead_letters (aggregate_filter TEXT DEFAULT NULL, group_filter TEXT DEFAULT NULL, consumer_filter NUMERIC DEFAULT NULL, row_limit INTEGER DEFAULT 100, handled_filter BOOLEAN DEFAULT FALSE, sort_column TEXT DEFAULT 'dead lettered', descending BOOLEAN DEFAULT FALSE)
  RETURNS TABLE
  (
    event_id NUMERIC,
    aggregate TEXT,
    root TEXT,
    event TEXT,
    recorded TIMESTAMPTZ,
    consumer_group_name TEXT,
    consumer_id NUMERIC,
    consumer_assigned_queued_event TIMESTAMPTZ,
    consumer_confirmed_queued_event TIMESTAMPTZ,
    consumer_dead_lettered_queued_event TIMESTAMPTZ,
    consumer_handled_queued_event TIMESTAMPTZ,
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
  state_predicate TEXT := 'q.consumer_dead_lettered_queued_event IS NOT NULL AND q.consumer_handled_queued_event IS NULL';
  direction TEXT := '';
  sort_key TEXT;
  source TEXT := 'consumer_queues AS q';
  filters TEXT := '';
  ordering TEXT;
  query_parts RECORD;
BEGIN
  -- RETURN QUERY EXECUTE sets the output columns, which plpgsql_check cannot see.
  -- @plpgsql_check_options: extra_warnings = off
  IF row_limit IS NULL OR row_limit < 1 OR row_limit > build_setting ('limits.read_rows') THEN
    RAISE EXCEPTION 'row limit % is not between 1 and %', row_limit, build_setting ('limits.read_rows')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF handled_filter IS NULL THEN
    RAISE EXCEPTION 'handled filter must be true or false'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF descending IS NULL THEN
    RAISE EXCEPTION 'descending must be true or false'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Constant text for each column, never the caller's value.
  sort_key := CASE sort_column
    WHEN 'dead lettered' THEN
      'q.consumer_dead_lettered_queued_event'
    WHEN 'aggregate' THEN
      'q.aggregate'
    WHEN 'root' THEN
      'e.root'
    WHEN 'event' THEN
      'e.event'
    WHEN 'consumer group' THEN
      'q.consumer_group_name'
  END;
  IF sort_key IS NULL THEN
    RAISE EXCEPTION 'sort column % is not dead lettered, aggregate, root, event or consumer group', sort_column
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF descending THEN
    direction := ' DESC';
  END IF;
  -- Only a handled dead letter has a handled time.
  IF handled_filter THEN
    state_predicate := 'q.consumer_handled_queued_event IS NOT NULL';
  END IF;
  IF sort_column = 'dead lettered' THEN
    -- The filters, order and source are the same in each list (RFC 0036 DL8). A filter
    -- column that the helper puts first in the order has one value, so it gets the same
    -- direction, and the index is read backward for a descending order.
    query_parts := consumer_queue_list_filters (aggregate_filter IS NOT NULL, group_filter IS NOT NULL, consumer_filter IS NOT NULL, state_predicate, 'q.consumer_dead_lettered_queued_event' || direction || ', q.event_id' || direction);
    source := query_parts.source;
    filters := query_parts.filters;
    ordering := query_parts.ordering;
    IF descending THEN
      ordering := pg_catalog.regexp_replace(ordering, '(q\.\w+)(,|$)', '\1 DESC\2', 'g');
    END IF;
  ELSE
    -- The rows are sorted in memory. The open dead letters stay few (RFC 0053).
    PERFORM
      pg_catalog.set_config('enable_sort', 'on', TRUE);
    PERFORM
      pg_catalog.set_config('enable_incremental_sort', 'on', TRUE);
    IF aggregate_filter IS NOT NULL THEN
      filters := filters || ' AND q.aggregate = $1';
    END IF;
    IF group_filter IS NOT NULL THEN
      filters := filters || ' AND q.consumer_group_name = $2';
    END IF;
    IF consumer_filter IS NOT NULL THEN
      filters := filters || ' AND q.consumer_id = $3';
    END IF;
    ordering := sort_key || direction || ', q.event_id' || direction;
  END IF;
  RETURN QUERY EXECUTE 'SELECT q.event_id, q.aggregate, e.root, e.event, e.recorded_at, q.consumer_group_name, q.consumer_id, q.consumer_assigned_queued_event, q.consumer_confirmed_queued_event, q.consumer_dead_lettered_queued_event, q.consumer_handled_queued_event, q.consumer_due_queued_event, q.consumer_deadline_queued_event FROM ' || source || ' INNER JOIN log AS e ON e.event_id = q.event_id WHERE ' || state_predicate || filters || ' ORDER BY ' || ordering || ' LIMIT $4'
    USING normalize_lowercased_text (aggregate_filter), normalize_lowercased_text (group_filter), consumer_filter, row_limit;
END;
$$;
