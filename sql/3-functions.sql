-- The owner creates and owns each object of the system (RFC 0049).
SET ROLE owner_log;

-- Trims surrounding whitespace, collapses repeated spaces and lowercases. Contract keys use it
-- before their lock and version lookup.
CREATE FUNCTION normalize_lowercased_text (value TEXT)
  RETURNS TEXT
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.regexp_replace(value, '^\s+|\s+$', '', 'g'), ' {2,}', ' ', 'g'))
$$;

-- Each version ever allocated to a contract key, read from the log (RFC 0044). The root of a
-- contract event is aggregate.event.version, and a removal does not remove the registration,
-- so a removed version stays allocated and is never given out again. Then a validator cached
-- in another session cannot accept events for a different contract. Names have no dot: each
-- root comes from a contract row, whose checks allow only letters, digits, "_", "-" and
-- spaces, because a removal of a contract that does not exist is rejected. So the key ends at
-- the second dot. In the C collation the roots of one key are one range of the
-- partial index log_contract_root. Major and minor are integers, so 10 is greater than 9.
-- The caller passes normalized names.
CREATE FUNCTION contract_allocated_versions (aggregate TEXT, event TEXT)
  RETURNS TABLE
  (
    major INTEGER,
    minor INTEGER
  )
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    pg_catalog.split_part(pg_catalog.substr(registered.root, pg_catalog.length($1 || '.' || $2 || '.') + 1), '.', 1)::INTEGER,
    pg_catalog.split_part(pg_catalog.substr(registered.root, pg_catalog.length($1 || '.' || $2 || '.') + 1), '.', 2)::INTEGER
  FROM
    log AS registered
  WHERE
    registered.aggregate = 'system contract'
    AND registered.root COLLATE "C" >= $1 || '.' || $2 || '.'
    AND registered.root COLLATE "C" < $1 || '.' || $2 || '/'
$$;

-- Two registrations of one contract key must not get the same version. The lock is held
-- until commit, and the caller appends the registration in the same transaction. The first
-- version is 1.0. A major change gets the next unused major number. A minor change gets the
-- next unused minor number of the highest registered major version, or of the highest
-- allocated one when none is registered (ADR D05). Without a valid change, the result is NULL.
CREATE FUNCTION contract_next_version (aggregate TEXT, event TEXT, change TEXT)
  RETURNS TEXT
  LANGUAGE sql
  VOLATILE
  AS $$
  SELECT
    pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext($1), pg_catalog.hashtext($2));
    WITH allocated AS
    (
      SELECT
        versions.major,
        versions.minor
      FROM
        contract_allocated_versions ($1, $2) AS versions
    )
    SELECT
      CASE WHEN pg_catalog.count(*) = 0 THEN
        '1.0'
      WHEN $3 = 'major' THEN
        (pg_catalog.max(allocated.major) + 1) || '.0'
      WHEN $3 = 'minor' THEN
      (
        SELECT
          line.major || '.' || (pg_catalog.max(line.minor) + 1)
        FROM
          allocated AS line
        WHERE
          line.major = COALESCE
          (
            (
              SELECT
              pg_catalog.max(pg_catalog.split_part(registered.version, '.', 1)::INTEGER)
              FROM contract AS registered
              WHERE
              registered.aggregate = $1
              AND registered.event = $2
            ), pg_catalog.max(allocated.major)
          )
        GROUP BY
          line.major
      )
      END
    FROM
      allocated;
$$;

-- The name of the validator function of a contract. The parts keep only letters and digits,
-- so each underscore marks a boundary, and two keys can share a name only when they differ in
-- punctuation or after 63 characters. Registration rejects such a name while the other
-- exists (ADR D03). NULL if the version is not major.minor, so no other validator is found.
CREATE FUNCTION contract_validator_name (aggregate TEXT, event TEXT, version TEXT)
  RETURNS TEXT
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    CASE WHEN major_minor_version_is_valid ($3) THEN
      pg_catalog.left (pg_catalog.concat_ws('_', 'v' || pg_catalog.split_part($3, '.', 1), pg_catalog.split_part($3, '.', 2), pg_catalog.regexp_replace($2, '[^a-zA-Z0-9]', '', 'g'), pg_catalog.regexp_replace($1, '[^a-zA-Z0-9]', '', 'g')), 63)
    END;
$$;

-- The name of the partition of an aggregate in the projection aggregates, in the schema
-- aggregate_partitions (RFC 0055). The first 35 characters of the aggregate, with "_" in
-- place of each run of other characters than letters and digits, then "_" and the first 8
-- hexadecimal digits of the MD5 hash of the aggregate. Thus a replay gives the same name. The
-- name has at most 44 characters, so the names that PostgreSQL makes from it are not cut, for
-- example <name>_aggregate_not_null, and stay unique in the schema. Two aggregates get the
-- same name only if their hashes also start the same. The registration rejects such a name
-- while the other partition exists.
CREATE FUNCTION aggregate_partition_name (aggregate TEXT)
  RETURNS TEXT
  LANGUAGE sql
  IMMUTABLE
  AS $$
  SELECT
    pg_catalog.left (pg_catalog.regexp_replace($1, '[^a-z0-9]+', '_', 'g'), 35) || '_' || pg_catalog.left (pg_catalog.md5($1), 8);
$$;

-- How many objects in the schema have the name that a structure event gives, of the kind that
-- its event gives. The structure projection counts before and after the definition
-- runs. A count, not a yes or no: trigger names are unique only on one table.
CREATE FUNCTION derived_behavior_object_count (object_kind TEXT, object_name TEXT)
  RETURNS BIGINT
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    CASE object_kind
    WHEN 'table' THEN
    (
      SELECT
        pg_catalog.count(*)
      FROM
        pg_catalog.pg_class AS c
      WHERE
        c.relname = object_name
        AND c.relnamespace = pg_catalog.current_schema()::REGNAMESPACE
        AND c.relkind IN ('r', 'p')
    )
    WHEN 'index' THEN
    (
      SELECT
        pg_catalog.count(*)
      FROM
        pg_catalog.pg_class AS c
      WHERE
        c.relname = object_name
        AND c.relnamespace = pg_catalog.current_schema()::REGNAMESPACE
        AND c.relkind IN ('i', 'I')
    )
    WHEN 'job' THEN
    (
      SELECT
        pg_catalog.count(*)
      FROM
        cron.job AS j
      WHERE
        j.jobname = object_name
    )
    WHEN 'trigger' THEN
    (
      SELECT
        pg_catalog.count(*)
      FROM
        pg_catalog.pg_trigger AS t
        JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
      WHERE
        t.tgname = object_name
        AND NOT t.tgisinternal
        AND c.relnamespace = pg_catalog.current_schema()::REGNAMESPACE
    )
  ELSE
  (
      SELECT
        pg_catalog.count(*)
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.proname = object_name
        AND p.pronamespace = pg_catalog.current_schema()::REGNAMESPACE
        AND p.prokind = CASE object_kind
        WHEN 'function' THEN
          'f'
        WHEN 'procedure' THEN
          'p'
        ELSE
          p.prokind
        END
  )
    END;
$$;

-- The definitions of the routines with this name, without their grants. A replacement must
-- change them: a definition that only grants, or that changes nothing, leaves them equal.
CREATE FUNCTION derived_behavior_routine_definitions (object_name TEXT)
  RETURNS TEXT[]
  LANGUAGE sql
  STABLE
  AS $$
  SELECT
    pg_catalog.array_agg(ROW (p.prokind, p.prolang, p.prosrc, p.probin, p.proconfig, p.procost, p.prorows, p.provolatile, p.prosecdef, p.proleakproof, p.proisstrict, p.proretset, p.proparallel, p.prorettype, p.proargtypes, p.proallargtypes, p.proargmodes, p.proargnames, p.proargdefaults)::TEXT ORDER BY p.oid)
  FROM
    pg_catalog.pg_proc AS p
  WHERE
    p.proname = object_name
    AND p.pronamespace = pg_catalog.current_schema()::REGNAMESPACE;
$$;

-- The one text form of an event ID: no trailing zero (RFC 0056). Each ID that is a value of a
-- body or a payload goes through it, so it is a JSON string, never a number. A root or a JSON
-- key uses ::TEXT of a stored ID, which the key keeps in the one text form.
CREATE FUNCTION event_id_text (event_id NUMERIC)
  RETURNS TEXT
  LANGUAGE sql
  IMMUTABLE STRICT
  AS $$
  SELECT
    pg_catalog.trim_scale ($1)::TEXT;
$$;

-- The first event with this name in the root of an aggregate, in any version, or NULL (RFC
-- 0057, question 4). The append of an idempotent event reads it under the lock of the
-- aggregate, so it skips the event when the root already has one. The projection aggregates
-- gives the events of the root in event ID order, and the event table gives their names by
-- the primary key. No other index is needed: a root has few events (RFC 0057, "Design").
-- The name is read by a scalar subquery, not a join. A generic plan, which the plan cache
-- can keep after five calls, does not know the aggregate. With a join, it can then read the
-- log with no index condition when one root of any aggregate has many events (RFC 0057,
-- "Plan of the idempotent probe").
-- Custom plans only: a generic plan locks the partition of each aggregate, and the append then
-- fails when the lock table is full (RFC 0074).
CREATE FUNCTION aggregate_root_event_id (aggregate TEXT, root TEXT, event TEXT)
  RETURNS NUMERIC
  LANGUAGE sql
  STABLE
  SET plan_cache_mode = force_custom_plan
  AS $$
  SELECT
    a.event_id
  FROM
    aggregates AS a
  WHERE
    a.aggregate = $1
    AND a.root = $2
    AND
    (
      SELECT
        l.event
      FROM
        log AS l
      WHERE
        l.event_id = a.event_id
    ) = $3
  ORDER BY
    a.event_id
  LIMIT 1;
$$;
