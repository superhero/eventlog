-- event: function created
-- name: consumer_group_pattern_normalize
-- The canonical text of a subscription pattern (lquery). Spaces separate words, as in the
-- names, so each run of spaces between two words becomes a dot. Spaces next to an operator,
-- as in `created | updated`, are dropped. A blank pattern stays empty, so its constraint
-- names the problem (RFC 0038).
CREATE FUNCTION consumer_group_pattern_normalize (pattern TEXT)
  RETURNS TEXT
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    CASE WHEN trimmed = '' THEN
      ''
    ELSE
      pg_catalog.regexp_replace(pg_catalog.regexp_replace(trimmed, '\s*([^a-z0-9_\s-])\s*', '\1', 'g'), '\s+', '.', 'g')::lquery::TEXT
    END
  FROM
  (
    SELECT
      pg_catalog.lower(pg_catalog.btrim(pattern, E' \t\r\n')) AS trimmed
  ) AS p
$$;
