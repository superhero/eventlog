-- The owner creates and owns each object of the system (RFC 0049).
SET ROLE owner_log;

-- Only contract needs it: an event whose aggregate or event is not normalized matches no contract, so the
-- foreign key rejects it. Normalization happens before the contract and its validator are persisted.
CREATE FUNCTION contract_normalize ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  NEW.aggregate := normalize_lowercased_text (NEW.aggregate);
  NEW.event := normalize_lowercased_text (NEW.event);
  RETURN NEW;
END;
$$;

-- Before the insert, so the primary key, the stored row and the validator name all use the
-- normalized names.
CREATE TRIGGER contract_normalize
  BEFORE INSERT ON contract
  FOR EACH ROW
  EXECUTE FUNCTION contract_normalize ();

-- Contracts are immutable (ADR D02). A contract leaves only through the projection of a
-- `contract removed` event, which runs nested inside the append's trigger.
CREATE FUNCTION contract_append_only ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'contract %/%/% cannot be changed', OLD.aggregate, OLD.event, OLD.version
      USING ERRCODE = 'restrict_violation', HINT = 'Register a new version instead.';
  END IF;
  IF pg_catalog.pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'contract %/%/% cannot be deleted directly', OLD.aggregate, OLD.event, OLD.version
      USING ERRCODE = 'restrict_violation', HINT = 'Append a contract removed event to the aggregate contract.';
  END IF;
  RETURN OLD;
END;
$$;

-- Before the update or delete, so a rejected change leaves the row as it was. The delete by
-- on_contract_removed runs at trigger depth 2, so this trigger lets it through.
CREATE TRIGGER contract_append_only
  BEFORE UPDATE OR DELETE ON contract
  FOR EACH ROW
  EXECUTE FUNCTION contract_append_only ();

-- A contract and its validator must commit or roll back together to prevent incomplete registrations.
CREATE FUNCTION contract_validator_create ()
  RETURNS TRIGGER
  LANGUAGE plv8
  SECURITY DEFINER AS $$
const [{ name }] = plv8.execute("SELECT\n  contract_validator_name ($1, $2, $3) AS name;", [NEW.aggregate, NEW.event, NEW.version]);

const [{ present }] = plv8.execute
(
  `SELECT
  EXISTS
  (
    SELECT
      1
    FROM
      pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE
      n.nspname = 'contract_validator_functions'
      AND p.proname = $1
  ) AS present;`,
  [name]
);

// Sanitization and truncation can give different contract keys the same name. Existing validators must remain unchanged.
if (present)
{
  plv8.elog(ERROR, `validator function already exists: ${name}`);
}

const functionName = 'contract_validator_functions.' + plv8.quote_ident(name);
let body;

// Format selection belongs to registration so event writes can call a prepared validator directly.
if (NEW.format === 'avro')
{
  // Contract registration must fail before an unusable contract can accept events.
  try
  {
    if (!globalThis.avro)
    {
      plv8.execute("CALL contract_load_avro ();");
    }
    avro.compileSchema(NEW.schema);
  }
  catch (error)
  {
    plv8.elog(ERROR, `invalid schema ${NEW.aggregate}/${NEW.event}/${NEW.version} (format ${NEW.format}): ${error.message}`);
  }

  // Avro type objects contain runtime references, so persisted functions rebuild them once per backend.
  // The session Map then holds the callable directly, avoiding format dispatch and compilation on warm writes.
  const schemaLiteral = JSON.stringify(JSON.stringify(NEW.schema));
  // The caches use the whole contract key, as contract_validate does (RFC 0036, M4).
  const key = JSON.stringify([NEW.aggregate, NEW.event, NEW.version].join('\u001f'));
  body = `let validate = globalThis.preparedAvroValidators?.get(${key});
if (!validate) {
  if (!globalThis.avro) {
    plv8.execute('CALL contract_load_avro();');
  }
  validate = avro.compileSchema(JSON.parse(${schemaLiteral}));
  (globalThis.preparedAvroValidators ??= new Map()).set(${key}, validate);
}
globalThis.cachedSchemaValidators?.set(${key}, validate);
return validate(event_body);`;
}
else
{
  // Loading the compiler bundle is expensive, so it is loaded once for each session.
  if (!globalThis.ajvCompiler)
  {
    plv8.execute("CALL contract_load_ajv ();");
  }

  let standaloneValidator;
  // A schema is usable only if Ajv can produce standalone validation code for it.
  try
  {
    const compiler = ajvCompiler();
    const validate = compiler.compile(NEW.schema);
    // The insert needs an immediate result. A Promise would let invalid events pass before validation finishes.
    if (validate.$async)
    {
      throw new Error('asynchronous schemas are not supported');
    }
    standaloneValidator = ajvStandaloneCode(compiler, validate);
  }
  catch (error)
  {
    plv8.elog(ERROR, `invalid schema ${NEW.aggregate}/${NEW.event}/${NEW.version} (format ${NEW.format}): ${error.message}`);
  }

  // Persisted code avoids repeating Ajv compilation in every writer session.
  // With the session cache, a validation call is about 1.2 times faster than resolving the
  // function on every call (make bench-micro, RFC 0016).
  // Ajv emits CommonJS exports, but plv8 provides no Node module environment.
  body = `const module = { exports: {} };\n`
         + `${standaloneValidator}\n`
         + `return module.exports(event_body) ? null : module.exports.errors;`;
}

plv8.execute
(
  `CREATE FUNCTION ${functionName} (event_body pg_catalog.JSONB)
  RETURNS pg_catalog.JSONB
  LANGUAGE plv8
  IMMUTABLE AS ${plv8.quote_literal(body)};`
);

// PostgreSQL grants PUBLIC execution by default. Internal validators belong behind the controlled write path.
plv8.execute(`REVOKE ALL ON FUNCTION ${functionName} (pg_catalog.JSONB) FROM PUBLIC;`);

// If this transaction rolls back, its version is allocated again under the same name.
// Validation in this session bypasses its cache for the name until the transaction ends.
const [{ xid }] = plv8.execute("SELECT\n  pg_catalog.pg_current_xact_id ()::TEXT AS xid;");
(globalThis.provisionalValidators ??= new Map()).set([NEW.aggregate, NEW.event, NEW.version].join('\u001f'), xid);

return null;
$$;

-- After the insert, so the validator is compiled from the normalized row. If the compilation
-- fails, the registration rolls back with it.
CREATE TRIGGER contract_validator_create
  AFTER INSERT ON contract
  FOR EACH ROW
  EXECUTE FUNCTION contract_validator_create ();

CREATE FUNCTION contract_validator_delete ()
  RETURNS TRIGGER
  LANGUAGE plv8
  SECURITY DEFINER AS $$
const [{ name }] = plv8.execute("SELECT\n  contract_validator_name ($1, $2, $3) AS name;", [OLD.aggregate, OLD.event, OLD.version]);
const functionName = 'contract_validator_functions.' + plv8.quote_ident(name);

plv8.execute(`DROP FUNCTION IF EXISTS ${functionName} (pg_catalog.JSONB);`);

const key = [OLD.aggregate, OLD.event, OLD.version].join('\u001f');
globalThis.cachedSchemaValidators?.delete(key);
globalThis.preparedAvroValidators?.delete(key);
globalThis.cachedIdempotentContracts?.delete(key);

return null;
$$;

-- After the delete, so the validator is dropped only when the row is gone. A rollback
-- restores both.
CREATE TRIGGER contract_validator_delete
  AFTER DELETE ON contract
  FOR EACH ROW
  EXECUTE FUNCTION contract_validator_delete ();

-- The partition of the aggregate of a contract in the projection aggregates (RFC 0055). The
-- first contract of an aggregate creates it. A later contract finds it. The partition stays
-- when the last contract of the aggregate is removed, because the log keeps the events. The
-- table is created first and then attached: CREATE TABLE ... PARTITION OF stops the appends of
-- all aggregates until the registration commits, and ATTACH PARTITION does not (RFC 0055). The
-- partition commits or rolls back with the contract. SECURITY DEFINER, so the owner owns the
-- partition, also when another role inserts the contract. A new table gives PUBLIC no rights,
-- and the revoke makes it explicit (ADR C01).
CREATE FUNCTION contract_aggregate_partition_create ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  AS $$
DECLARE
  partition_name TEXT := aggregate_partition_name (NEW.aggregate);
  bound TEXT;
BEGIN
  -- An append through log_insert holds the lock of the aggregate "system contract", so two
  -- contract events do not run at the same time there. This lock guards the paths that do not
  -- take that lock, such as the setup and a replay: only one transaction creates the partition.
  PERFORM
    pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('aggregate partition'), pg_catalog.hashtext(NEW.aggregate));
  SELECT
    pg_catalog.pg_get_expr(c.relpartbound, c.oid) INTO bound
  FROM
    pg_catalog.pg_class AS c
  WHERE
    c.relnamespace = 'aggregate_partitions'::REGNAMESPACE
    AND c.relname = partition_name;
  IF FOUND THEN
    -- Two aggregates can get the same name only if their hashes start the same. Then the
    -- partition of the other aggregate must stay unchanged.
    IF bound IS DISTINCT FROM pg_catalog.format('FOR VALUES IN (%L)', NEW.aggregate) THEN
      RAISE EXCEPTION 'partition % of aggregate % already holds another aggregate', partition_name, NEW.aggregate
        USING ERRCODE = 'duplicate_table', HINT = 'Two aggregate names give the same partition name. Use another aggregate name.';
    END IF;
    RETURN NULL;
  END IF;
  EXECUTE pg_catalog.format('CREATE TABLE aggregate_partitions.%I (aggregate TEXT NOT NULL, root TEXT NOT NULL, event_id NUMERIC NOT NULL)', partition_name);
  EXECUTE pg_catalog.format('REVOKE ALL ON TABLE aggregate_partitions.%I FROM PUBLIC', partition_name);
  EXECUTE pg_catalog.format('ALTER TABLE aggregates ATTACH PARTITION aggregate_partitions.%I FOR VALUES IN (%L)', partition_name, NEW.aggregate);
  RETURN NULL;
END;
$$;

-- After the insert, so the partition gets the normalized name of the aggregate. If the
-- partition fails, the registration rolls back with it.
CREATE TRIGGER contract_aggregate_partition_create
  AFTER INSERT ON contract
  FOR EACH ROW
  EXECUTE FUNCTION contract_aggregate_partition_create ();

-- The trigger contract_validate is created at the end of sql/9-init.sql, after the
-- bootstrap contract events (ADR B04).
-- A replay must project the same contract, so the body carries the allocated version (ADR B02).
-- Callers never choose it: the entry points reject a supplied version. A replay supplies the
-- stored version, which is accepted only if its major version has no equal or higher minor
-- version allocated yet, so a
-- replay onto a state that already records it fails. The trigger name sorts before
-- contract_validate, so PostgreSQL allocates before it validates. A body that is not an
-- object, or has no string keys, is left for validation to reject.
CREATE FUNCTION contract_allocate_version ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  aggregate_key TEXT;
  event_key TEXT;
  next_version TEXT;
  registered_idempotent BOOLEAN;
BEGIN
  IF pg_catalog.jsonb_typeof(NEW.event_body) <> 'object' THEN
    RETURN NEW;
  END IF;
  IF pg_catalog.jsonb_typeof(NEW.event_body -> 'aggregate') = 'string' AND pg_catalog.jsonb_typeof(NEW.event_body -> 'event') = 'string' THEN
    aggregate_key := normalize_lowercased_text (NEW.event_body ->> 'aggregate');
    event_key := normalize_lowercased_text (NEW.event_body ->> 'event');
    IF NEW.event_body ? 'version' THEN
      IF pg_catalog.jsonb_typeof(NEW.event_body -> 'version') <> 'string' OR NOT major_minor_version_is_valid (NEW.event_body ->> 'version') THEN
        RAISE EXCEPTION 'contract version % is not major.minor', NEW.event_body ->> 'version'
          USING ERRCODE = 'invalid_parameter_value', HINT = 'Replay the version exactly as it was stored.';
      END IF;
      next_version := NEW.event_body ->> 'version';
      PERFORM
        pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(aggregate_key), pg_catalog.hashtext(event_key));
      IF EXISTS
      (
        SELECT
        FROM
          contract_allocated_versions (aggregate_key, event_key) AS allocated
        WHERE
          allocated.major = pg_catalog.split_part(next_version, '.', 1)::INTEGER
          AND allocated.minor >= pg_catalog.split_part(next_version, '.', 2)::INTEGER
      ) THEN
        RAISE EXCEPTION 'contract version % of %/% is already allocated', next_version, aggregate_key, event_key
          USING ERRCODE = 'unique_violation', HINT = 'A replay must start from a state that does not record this registration.';
      END IF;
    ELSE
      -- The advisory lock does not renew an older snapshot. Under REPEATABLE READ or
      -- SERIALIZABLE, the allocation would not see a registration and removal committed after
      -- the snapshot, and could give out a removed version again (RFC 0044). A replay supplies
      -- the version, so this rule is only for a new allocation.
      IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'a contract registration needs READ COMMITTED, not %', pg_catalog.upper(pg_catalog.current_setting('transaction_isolation'))
          USING ERRCODE = 'invalid_transaction_state', HINT = 'Register the contract in a READ COMMITTED transaction, so its version comes from the latest log.';
      END IF;
      next_version := contract_next_version (aggregate_key, event_key, NEW.event_body ->> 'change');
      IF next_version IS NULL THEN
        RAISE EXCEPTION 'contract %/% has a version, so the registration must state the change as major or minor', aggregate_key, event_key
          USING ERRCODE = 'invalid_parameter_value', HINT = 'Add "change": "minor" if each new event is valid in the last version, otherwise "change": "major".';
      END IF;
    END IF;
    -- The idempotent property belongs to the aggregate and the event name, in all versions, so
    -- an idempotent event stays one event for each root, in any version (RFC 0057, question 4).
    -- A registration without the property takes it from the latest registered version, and the
    -- body stores it, so a replay projects the same contract (ADR B02). A different value is
    -- refused. Without a registered version, for example after the removal of all versions, the
    -- registration sets it. Both paths above hold the lock of the key, so this read sees each
    -- committed registration and removal of the key.
    SELECT
      c.idempotent INTO registered_idempotent
    FROM
      contract AS c
    WHERE
      c.aggregate = aggregate_key
      AND c.event = event_key
    ORDER BY
      pg_catalog.split_part(c.version, '.', 1)::INTEGER DESC,
      pg_catalog.split_part(c.version, '.', 2)::INTEGER DESC
    LIMIT 1;
    IF FOUND THEN
      IF NOT NEW.event_body ? 'idempotent' THEN
        IF registered_idempotent THEN
          NEW.event_body := NEW.event_body || '{"idempotent": true}'::JSONB;
        END IF;
      ELSIF pg_catalog.jsonb_typeof(NEW.event_body -> 'idempotent') = 'boolean' AND (NEW.event_body ->> 'idempotent')::BOOLEAN <> registered_idempotent THEN
        RAISE EXCEPTION 'contract %/% is % in its registered versions, so a new version cannot set idempotent to %', aggregate_key, event_key, CASE WHEN registered_idempotent THEN
          'idempotent'
        ELSE
          'not idempotent'
        END, NEW.event_body ->> 'idempotent'
          USING ERRCODE = 'invalid_parameter_value', HINT = 'Leave out "idempotent", so the version takes the value of the registered versions. To change it, remove all versions first.';
      END IF;
    END IF;
    NEW.event_body := NEW.event_body || pg_catalog.jsonb_build_object('aggregate', aggregate_key, 'event', event_key, 'version', next_version, 'format', COALESCE(NEW.event_body -> 'format', '"json-schema"'::JSONB));
  END IF;
  RETURN NEW;
END;
$$;

-- Before the insert, so the stored event holds the version that a replay needs. Only for
-- "contract registered" events.
CREATE TRIGGER contract_allocate_version
  BEFORE INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system contract' AND NEW.event = 'contract registered')
  EXECUTE FUNCTION contract_allocate_version ();

-- The root of a contract event is the key of the contract, aggregate.event.version, for
-- example "order.placed.1.0" (RFC 0044). The system sets it, because it allocates the version
-- of a registration, and it replaces a root that the caller gives. The trigger name sorts
-- after contract_allocate_version, so the body holds the version, and before
-- contract_validate. A body without these string keys keeps the given root, and
-- validation rejects it.
CREATE FUNCTION contract_root ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF pg_catalog.jsonb_typeof(NEW.event_body) = 'object' AND pg_catalog.jsonb_typeof(NEW.event_body -> 'aggregate') = 'string' AND pg_catalog.jsonb_typeof(NEW.event_body -> 'event') = 'string' AND pg_catalog.jsonb_typeof(NEW.event_body -> 'version') = 'string' THEN
    NEW.root := normalize_lowercased_text (NEW.event_body ->> 'aggregate') || '.' || normalize_lowercased_text (NEW.event_body ->> 'event') || '.' || (NEW.event_body ->> 'version');
  END IF;
  RETURN NEW;
END;
$$;

-- Before the insert, for both contract events.
CREATE TRIGGER contract_root
  BEFORE INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system contract')
  EXECUTE FUNCTION contract_root ();

CREATE FUNCTION on_contract_registered ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO contract (aggregate, event, version, schema, format, idempotent)
    VALUES (NEW.event_body ->> 'aggregate', NEW.event_body ->> 'event', NEW.event_body ->> 'version', NEW.event_body -> 'schema', NEW.event_body ->> 'format', COALESCE((NEW.event_body ->> 'idempotent')::BOOLEAN, FALSE));
  -- The registration stays in the log, so a removed version is never allocated again (RFC
  -- 0019, P1, RFC 0044).
  RETURN NULL;
END;
$$;

-- After the insert, so the contract is derived from the stored event, in the same
-- transaction. The first bootstrap event refers to the contract that this trigger
-- creates, so its foreign key is checked at commit.
CREATE TRIGGER on_contract_registered
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system contract' AND NEW.event = 'contract registered')
  EXECUTE FUNCTION on_contract_registered ();

-- The foreign key from log rejects the removal of a contract that events use. A removal of a
-- contract that does not exist is rejected: the root of each contract event must come from a
-- contract row, because contract_allocated_versions reads the versions from the roots (RFC
-- 0044).
CREATE FUNCTION on_contract_removed ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  DELETE FROM contract
  WHERE aggregate = normalize_lowercased_text (NEW.event_body ->> 'aggregate')
    AND event = normalize_lowercased_text (NEW.event_body ->> 'event')
    AND version = NEW.event_body ->> 'version';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'contract %/%/% does not exist', normalize_lowercased_text (NEW.event_body ->> 'aggregate'), normalize_lowercased_text (NEW.event_body ->> 'event'), NEW.event_body ->> 'version'
      USING ERRCODE = 'undefined_object', HINT = 'Remove only a registered contract, with its normalized names and its version.';
  END IF;
  RETURN NULL;
END;
$$;

-- After the insert, in the same transaction as the event. If the foreign key rejects the
-- removal, the event rolls back too.
CREATE TRIGGER on_contract_removed
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system contract' AND NEW.event = 'contract removed')
  EXECUTE FUNCTION on_contract_removed ();

-- The projection aggregates: one row for each event, in the append transaction (RFC 0055).
-- Each append pays for it, so it has the cheapest form that is correct:
-- - A row trigger after the insert, because it projects the stored event: the triggers
--   before the insert can change the event ID and the root (ADR B05, RFC 0044).
-- - Not a statement trigger with a transition table: each append entry point, also each
--   batch form, inserts one event in each statement (RFC 0052). Thus a statement trigger
--   also runs once for each event, and it copies the whole row, with the body, into the
--   transition table.
-- - Not part of another trigger: no other trigger runs after the insert of each event. The
--   one trigger for each event, on_event_appended, runs before the insert, and the lineage
--   creates it after the first events.
-- - Not SECURITY DEFINER: the append entry points run as the owner, and a definer adds a
--   switch of the role and of the search path to each append.
-- - In the kernel, so each event has its row, from the first event of the setup on.
CREATE FUNCTION project_aggregates ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO aggregates (aggregate, root, event_id)
    VALUES (NEW.aggregate, NEW.root, NEW.event_id);
  RETURN NULL;
END;
$$;

-- For each event, with no WHEN clause. The name sorts after on_contract_registered, so the
-- first contract event of the setup finds the partition that its own projection creates.
CREATE TRIGGER project_aggregates
  AFTER INSERT ON log
  FOR EACH ROW
  EXECUTE FUNCTION project_aggregates ();

-- Derived behavior: tables, indexes, routines, triggers and jobs are created and dropped by
-- events, so a replay rebuilds them in order (ADR B04, RFC 0020, ADR A12). The definition runs as
-- the owner. The catalog checks before and after it make sure the event created, dropped or
-- replaced the object it names. Routines are revoked from PUBLIC (ADR C01), pinned when they
-- run as the owner (ADR C02), and granted to the roles in granted_to.
-- SECURITY DEFINER, because the setup and a replay insert as the setup administrator after
-- SET ROLE owner_log. Without it, a definition can run RESET ROLE and get the rights of the
-- administrator. PostgreSQL refuses SET ROLE and RESET ROLE in a security-definer function, so
-- each definition runs as the owner on each path (RFC 0049).
CREATE FUNCTION on_derived_behavior ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  AS $$
DECLARE
  object_name TEXT := NEW.event_body ->> 'name';
  object_kind TEXT := pg_catalog.split_part(NEW.event, ' ', 1);
  dropped BOOLEAN := NEW.event LIKE '% dropped' OR NEW.event LIKE '% unscheduled';
  replaced BOOLEAN := object_kind = 'routine';
  existed BIGINT := derived_behavior_object_count (object_kind, object_name);
  present BIGINT;
  added INTEGER := CASE WHEN dropped THEN -1 WHEN replaced THEN 0 ELSE 1 END;
  routine_definitions TEXT[] := CASE WHEN replaced THEN derived_behavior_routine_definitions (object_name) END;
  grantee TEXT;
BEGIN
  EXECUTE NEW.event_body ->> 'definition';
  present := derived_behavior_object_count (object_kind, object_name);
  -- A created event adds one object, and a dropped event removes one. A replaced routine
  -- exists, and its definition changes. Otherwise a definition that creates nothing passes
  -- when the object exists (RFC 0036, M8). A routine name stays unique, because the grants
  -- below name the routine without its arguments.
  IF present <> existed + added
    OR (replaced AND derived_behavior_routine_definitions (object_name) IS NOT DISTINCT FROM routine_definitions)
    OR (object_kind IN ('function', 'procedure') AND NOT dropped AND derived_behavior_object_count ('routine', object_name) <> 1) THEN
    RAISE EXCEPTION '% % does not match its definition', NEW.event, object_name
      USING ERRCODE = 'invalid_object_definition', HINT = 'The definition must create, drop or replace exactly the named object of that kind, and a routine name must stay unique.';
  END IF;
  IF object_kind IN ('function', 'procedure', 'routine') AND NOT dropped THEN
    EXECUTE pg_catalog.format('REVOKE ALL ON ROUTINE %I FROM PUBLIC', object_name);
    IF EXISTS
    (
      SELECT
        1
      FROM
        pg_catalog.pg_proc AS p
      WHERE
        p.proname = object_name
        AND p.pronamespace = pg_catalog.current_schema()::REGNAMESPACE
        AND p.prosecdef
    ) THEN
      EXECUTE pg_catalog.format('ALTER ROUTINE %I SET search_path = %I, pg_temp', object_name, pg_catalog.current_schema());
      EXECUTE pg_catalog.format('ALTER ROUTINE %I SET jit = off', object_name);
    END IF;
    FOR grantee IN
      SELECT
        listed.value
      FROM
        pg_catalog.jsonb_array_elements_text(COALESCE(NEW.event_body -> 'granted_to', '[]'::JSONB)) AS listed (value)
    LOOP
      EXECUTE pg_catalog.format('GRANT EXECUTE ON ROUTINE %I TO %I', object_name, grantee);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

-- After the insert, so each structure change is derived from its stored event, in the same
-- transaction. If the change fails, the event rolls back too. A concurrent index is built
-- after the commit, by the index builder, so its events have their own projections (RFC 0031).
CREATE TRIGGER on_derived_behavior
  AFTER INSERT ON log
  FOR EACH ROW
  WHEN (NEW.aggregate = 'system derived behavior' AND NEW.event NOT IN ('concurrent index scheduled', 'concurrent index succeeded', 'concurrent index failed'))
  EXECUTE FUNCTION on_derived_behavior ();
