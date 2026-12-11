-- The owner creates and owns each object of the system (RFC 0049).
SET ROLE owner_log;

-- Validates an event body using the backend-local cached contract validator; does not write rows.
-- It also returns whether the contract is idempotent (RFC 0057, question 4). The flag comes from
-- a session cache, as the validator does, so an append of another contract pays no lookup.
CREATE PROCEDURE contract_validate (aggregate TEXT, event TEXT, version TEXT, event_body JSONB, INOUT idempotent BOOLEAN DEFAULT NULL)
LANGUAGE plv8
AS $$
// The caches use the whole contract key. A removal frees the name for another key, while other
// sessions still hold the old validator (RFC 0036, M4). The unit separator is in no key.
const key = [aggregate, event, version].join('\u001f');

// Repeated PostgreSQL function resolution adds cost to every event write.
// Measured in isolation (make bench-micro, RFC 0016): the Map lookup is 80 to 150 times faster
// than find_function, and a whole validation call about 1.2 times faster with the Map.
// Committed versions are never reused, and the foreign key rejects events for a removed
// contract. A stale reference in this Map therefore cannot accept an event, so the Map needs
// no expiry. The skip of an idempotent event inserts nothing, so the trigger checks there that
// the contract still exists.
globalThis.cachedSchemaValidators ??= new Map();
// The idempotent flag of each contract key. A contract never changes, so the flag needs no
// expiry either, and it follows the validator cache on a removal and a rollback.
globalThis.cachedIdempotentContracts ??= new Map();

// A version allocated in a transaction that rolls back is allocated again later, under the
// same key. While the transaction that created this validator runs, nothing is cached for
// the key. When it has ended, entries cached under the key are dropped once.
let cacheable = true;
const provisional = globalThis.provisionalValidators?.get(key);
if (provisional !== undefined)
{
  const [{ status }] = plv8.execute("SELECT\n  pg_catalog.pg_xact_status ($1::pg_catalog.xid8) AS status;", [provisional]);
  globalThis.cachedSchemaValidators.delete(key);
  globalThis.preparedAvroValidators?.delete(key);
  globalThis.cachedIdempotentContracts.delete(key);
  if (status === 'in progress')
  {
    cacheable = false;
  }
  else
  {
    globalThis.provisionalValidators.delete(key);
  }
}
let validate = globalThis.cachedSchemaValidators.get(key);

// Cached references are already callable. Only a miss needs PostgreSQL resolution.
let flag = globalThis.cachedIdempotentContracts.get(key);
if (!validate)
{
  // The same query reads the idempotent flag of the contract, so a first validation runs one
  // query (RFC 0057). Without a contract, the flag is NULL, and the validator is not found.
  const [found] = plv8.execute("SELECT\n  contract_validator_name ($1, $2, $3) AS name,\n  (\n    SELECT\n      c.idempotent\n    FROM\n      contract AS c\n    WHERE\n      c.aggregate = $1\n      AND c.event = $2\n      AND c.version = $3\n  ) AS idempotent;", [aggregate, event, version]);
  const name = found.name;
  // A NULL flag means that this snapshot has no contract row, for example while a
  // registration commits. It is not cached: the read after the validation decides.
  if (found.idempotent !== null)
  {
    flag = found.idempotent;
    if (cacheable)
    {
      globalThis.cachedIdempotentContracts.set(key, flag);
    }
  }
  try
  {
    if (name === null) throw new Error('the version is not major.minor');
    validate = plv8.find_function('contract_validator_functions.' + plv8.quote_ident(name) + '(jsonb)');
  }
  catch (error)
  {
    // Without a registered contract, the writer cannot guarantee the event structure.
    plv8.elog(ERROR, `no contract for ${aggregate}/${event}/${version}`);
  }
  // A cached miss would keep rejecting writes even after the contract is registered.
  if (cacheable)
  {
    globalThis.cachedSchemaValidators.set(key, validate);
  }
}

const errors = validate(event_body);
// A persisted Avro wrapper caches itself, so remove what it added.
if (!cacheable)
{
  globalThis.cachedSchemaValidators.delete(key);
  globalThis.preparedAvroValidators?.delete(key);
}
// Consumers rely on every stored event satisfying its registered contract.
// A large invalid event can give thousands of errors, mostly of a few kinds. A kind is one
// schema rule and message, at any position. Each kind is listed once, at its first position,
// with a count. The shallowest kinds come first, and at most 10 are listed (RFC 0007).
if (errors)
{
  const prefix = `invalid contract ${aggregate}/${event}/${version}: `;
  if (errors.length === 1)
  {
    plv8.elog(ERROR, `${prefix}event${errors[0].instancePath} ${errors[0].message}`);
  }
  const kinds = new Map();
  for (const error of errors)
  {
    const key = `${error.schemaPath ?? ''} ${error.message}`;
    const kind = kinds.get(key);
    if (kind)
    {
      kind.count++;
    }
    else
    {
      kinds.set(key, { first: error, count: 1, depth: error.instancePath.split('/').length - 1 });
    }
  }
  // Array.prototype.sort is stable, so equal depths keep their first appearance.
  const ordered = [...kinds.values()].sort((a, b) => a.depth - b.depth);
  const listed = ordered.slice(0, 10).map(kind => `event${kind.first.instancePath} ${kind.first.message}${kind.count > 1 ? ` (${kind.count} times)` : ''}`);
  if (ordered.length > 10)
  {
    listed.push(`and ${ordered.length - 10} more kind${ordered.length === 11 ? '' : 's'}`);
  }
  plv8.elog(ERROR, `${prefix}${errors.length} errors of ${kinds.size} kind${kinds.size === 1 ? '' : 's'}: ${listed.join('; ')}`);
}

// A validator that another path cached has no flag yet, or the first read found no contract
// row. The contract exists, because its validator does. Only a flag read from a row is cached.
if (flag === undefined)
{
  const [row] = plv8.execute("SELECT\n  c.idempotent\nFROM\n  contract AS c\nWHERE\n  c.aggregate = $1\n  AND c.event = $2\n  AND c.version = $3;", [aggregate, event, version]);
  flag = row?.idempotent === true;
  if (cacheable && row !== undefined)
  {
    globalThis.cachedIdempotentContracts.set(key, flag);
  }
}
return { idempotent: flag };
$$;

-- Consumers rely on validation completing before PostgreSQL accepts an event into the log.
-- sql/9-init.sql creates the trigger after the system contracts, so every later event,
-- the lineage too, is validated when it is appended.
-- An event of an idempotent contract is skipped when its root already has an event of the same
-- aggregate and event name, in any version (RFC 0057, question 4). The trigger returns no row,
-- so the insert and the triggers after it do nothing, and the append entry points return the
-- ID of the event that exists. The append holds the lock of the aggregate here, so two appends
-- of one event to one root cannot both pass. The check needs READ COMMITTED: an older snapshot
-- does not see an event that committed while the append waited for the lock (ADR C02). Only a
-- live append is checked: it has no connection yet, because on_event_appended runs after this
-- trigger. A replay gives the stored connection, so it inserts the event, and fails on a state
-- that already records it (ADR B02).
CREATE FUNCTION contract_validate_trigger ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
DECLARE
  idempotent BOOLEAN;
BEGIN
  CALL contract_validate (NEW.aggregate, NEW.event, NEW.version, NEW.event_body, idempotent);
  IF idempotent AND NEW.connection_id IS NULL THEN
    IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'an append of the idempotent event %/% needs READ COMMITTED, not %', NEW.aggregate, NEW.event, pg_catalog.upper(pg_catalog.current_setting('transaction_isolation'))
        USING ERRCODE = 'invalid_transaction_state', HINT = 'Append an idempotent event in a READ COMMITTED transaction, so its check reads the latest log.';
    END IF;
    -- The flag can come from a stale session cache, after a removal of the contract. A skip
    -- inserts nothing, so the foreign key would not reject it. Thus a skip needs the contract
    -- row; without it, the insert goes on, and the foreign key rejects the event. This runs
    -- only when the root has the event, so other appends pay nothing for it.
    IF aggregate_root_event_id (NEW.aggregate, NEW.root, NEW.event) IS NOT NULL THEN
      IF EXISTS
      (
        SELECT
        FROM
          contract AS c
        WHERE
          c.aggregate = NEW.aggregate
          AND c.event = NEW.event
          AND c.version = NEW.version
      ) THEN
        RETURN NULL;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
