-- event: function created
-- name: aggregate_read_roots
-- granted_to: reader_aggregate
-- The roots of one aggregate, a page at a time, in root order, for an administrator (RFC 0051,
-- RFC 0055). The roots come from the projection aggregates. A loose index scan of its primary
-- key finds each root of the page with one descent of the index, from the root before it, so
-- a page costs the same at each place in the list. after_root is the last root of the
-- previous page, or NULL for the first page. With descending, the roots are in descending
-- order, and after_root is the root before the page in that order. Created is the time of the
-- first event of the root, and updated the time of its last event, from their log rows. The
-- last event comes from the log row of the last event ID.
-- Custom plans only: a generic plan locks the partition of each aggregate (RFC 0074).
CREATE FUNCTION aggregate_read_roots (aggregate TEXT, after_root TEXT DEFAULT NULL, descending BOOLEAN DEFAULT FALSE, row_limit INTEGER DEFAULT 25)
  RETURNS TABLE
  (
    root TEXT,
    last_event TEXT,
    created TIMESTAMPTZ,
    updated TIMESTAMPTZ
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET plan_cache_mode = force_custom_plan
  AS $$
DECLARE
  aggregate_key TEXT := normalize_lowercased_text (aggregate_read_roots.aggregate);
  first_root TEXT;
BEGIN
  -- The profiles of the logins are private: each login reads only its own (RFC 0051).
  IF aggregate_key = 'system login' THEN
    RAISE EXCEPTION 'aggregate % holds the private profiles of the logins', aggregate
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF descending IS NULL THEN
    RAISE EXCEPTION 'descending must be true or false'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF row_limit IS NULL OR row_limit < 1 OR row_limit > build_setting ('limits.read_rows') THEN
    RAISE EXCEPTION 'row limit % is not between 1 and %', row_limit, build_setting ('limits.read_rows')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The first root of the page. Each case has its own statement, so each plan starts its
  -- descent of the index at the first root of the page.
  IF descending AND after_root IS NULL THEN
    SELECT
      a.root INTO first_root
    FROM
      aggregates AS a
    WHERE
      a.aggregate = aggregate_key
    ORDER BY
      a.root DESC
    LIMIT 1;
  ELSIF descending THEN
    SELECT
      a.root INTO first_root
    FROM
      aggregates AS a
    WHERE
      a.aggregate = aggregate_key
      AND a.root < after_root
    ORDER BY
      a.root DESC
    LIMIT 1;
  ELSIF after_root IS NULL THEN
    SELECT
      a.root INTO first_root
    FROM
      aggregates AS a
    WHERE
      a.aggregate = aggregate_key
    ORDER BY
      a.root
    LIMIT 1;
  ELSE
    SELECT
      a.root INTO first_root
    FROM
      aggregates AS a
    WHERE
      a.aggregate = aggregate_key
      AND a.root > after_root
    ORDER BY
      a.root
    LIMIT 1;
  END IF;
  IF first_root IS NULL THEN
    RETURN;
  END IF;
  -- Each step finds the next root after the root of the step before, in the order of the
  -- page. A CASE runs only the subquery of its branch. After the last root of the aggregate,
  -- the step gives NULL, and the recursion ends.
  RETURN QUERY WITH RECURSIVE page ( page_root, n) AS
  (
    SELECT
      first_root,
      1
    UNION ALL
    SELECT
      CASE WHEN descending THEN
      (
        SELECT
          a.root
        FROM
          aggregates AS a
        WHERE
          a.aggregate = aggregate_key
          AND a.root < p.page_root
        ORDER BY
          a.root DESC
        LIMIT 1
      )
    ELSE
    (
        SELECT
          a.root
        FROM
          aggregates AS a
        WHERE
          a.aggregate = aggregate_key
          AND a.root > p.page_root
        ORDER BY
          a.root
        LIMIT 1
    )
      END,
      p.n + 1
    FROM
      page AS p
    WHERE
      p.page_root IS NOT NULL
      AND p.n < row_limit
  )
  SELECT
    p.page_root,
    l.event,
    (
      SELECT
        f.recorded_at
      FROM
        log AS f
      WHERE
        f.event_id = first_event.event_id
    ), l.recorded_at
  FROM
    page AS p
    CROSS JOIN LATERAL
    (
      SELECT
        a.event_id
      FROM
        aggregates AS a
      WHERE
        a.aggregate = aggregate_key
        AND a.root = p.page_root
      ORDER BY
        a.event_id
      LIMIT 1
    ) AS first_event
    CROSS JOIN LATERAL
    (
      SELECT
        a.event_id
      FROM
        aggregates AS a
      WHERE
        a.aggregate = aggregate_key
        AND a.root = p.page_root
      ORDER BY
        a.event_id DESC
      LIMIT 1
    ) AS final_event
    INNER JOIN log AS l ON l.event_id = final_event.event_id
  WHERE
    p.page_root IS NOT NULL
  ORDER BY
    p.n;
END;
$$;
