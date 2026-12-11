-- event: function created
-- name: consumer_queue_list_filters
-- The filters, order and source of a list query, for the filters that are present
-- (RFC 0033). The lists share it, so a change applies to all of them (RFC 0036 DL8).
-- The state predicate and the order are constant text from the list, never caller values.
-- The text refers to the filters as $1 (aggregate), $2 (group) and $3 (consumer), and to
-- the row limit as $4.
CREATE FUNCTION consumer_queue_list_filters (aggregate_filtered BOOLEAN, group_filtered BOOLEAN, consumer_filtered BOOLEAN, state_predicate TEXT, list_order TEXT, OUT filters TEXT, OUT ordering TEXT, OUT source TEXT)
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  filters := '';
  ordering := list_order;
  source := 'consumer_queues AS q';
  -- Aggregate and group read the composite index, a group with a consumer the consumer
  -- index, an aggregate the aggregate index, and a group alone the group index.
  -- A range on the column keeps it in the order, so only the index that leads with it gives
  -- the order without a sort (RFC 0033). An equality would let the time index give it too.
  IF aggregate_filtered AND group_filtered THEN
    -- The aggregate is an equality, so the composite index gives the order by group.
    filters := ' AND q.aggregate = $1 AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2';
    ordering := 'q.consumer_group_name, ' || ordering;
    IF consumer_filtered THEN
      filters := filters || ' AND q.consumer_id = $3';
    END IF;
  ELSIF group_filtered AND consumer_filtered THEN
    filters := ' AND q.consumer_group_name = $2 AND q.consumer_id >= $3 AND q.consumer_id <= $3';
    ordering := 'q.consumer_id, ' || ordering;
  ELSIF aggregate_filtered THEN
    filters := ' AND q.aggregate >= $1 AND q.aggregate <= $1';
    ordering := 'q.aggregate, ' || ordering;
    IF consumer_filtered THEN
      filters := filters || ' AND q.consumer_id = $3';
    END IF;
  ELSIF group_filtered THEN
    filters := ' AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2';
    ordering := 'q.consumer_group_name, ' || ordering;
  ELSIF consumer_filtered THEN
    -- No index leads with the consumer, and a consumer can be in many groups. The first rows
    -- of each of its groups come from the group-and-consumer index, and one sort merges them.
    -- Every plan has that sort, so sorting off does not rule it out (RFC 0033).
    source := 'consumers AS c CROSS JOIN LATERAL (SELECT q.* FROM consumer_queues AS q WHERE q.consumer_group_name = c.consumer_group_name AND q.consumer_id = c.consumer_id AND ' || state_predicate || ' ORDER BY ' || list_order || ' LIMIT $4) AS q';
    filters := ' AND c.consumer_id = $3';
  END IF;
END;
$$;
