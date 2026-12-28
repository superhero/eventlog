import pg from 'pg';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { databaseContainer, verifyDatabaseContainer } from './database-container.js';
import { postgresImage } from './environment.js';
import { sqlFiles } from './format.js';
import { crashLines, serverLog } from './server-log.js';
import { parseStatus } from './plv8-threads.js';

// The step plv8-memory of make bench-micro (RFC 0072, "Memory of a real session"). Each session
// uses the SDK of dist/ on a new connection. The step reads RssAnon of its server process at equal
// intervals, and compares the growth with the plv8 calls of one operation. Then it measures the
// cost of each option, and probes the correctness of a reset in a server of its own.

export const SAMPLES = 100;
export const WARMUP_SHARE = 0.2;
// The rules of RFC 0072: P1, P2 and the limits L1 and L2.
export const BYTES_PER_CALL = [29, 33];
export const CONTROL_BYTES = 4;
export const HALVES_LIMIT = 0.2;
export const RESIDUE_LIMIT_KIB = 4096;
export const COST_LIMIT = 1.05;
export const CONTROL_BAND = [0.95, 1.05];
// The number of operations between two resets. An event of a consumer has 6 plv8 calls and an
// append has 2, so a consumer does a quarter of the operations, with a quarter of the interval.
export const RESET_INTERVAL = 10_000;
export const CONSUMER_SHARE = 0.25;
// The size of a batch of writer_batch, the groups of consumer_groups, and the events that a slow
// handler of consumer_ongoing has confirmed and not finalized.
export const BATCH = 100;
export const GROUP_COUNT = 5;
export const ONGOING = 100;

// The sessions, in the order of their runs. SESSIONS names some of them, and then the step measures no
// cost and runs no probe.
export const SESSIONS = ['control_read', 'control_append', 'writer', 'writer_sql_connection', 'writer_client_reset', 'writer_owner_reset', 'consumer', 'consumer_owner_reset', 'consumer_no_plv8', 'writer_batch', 'consumer_groups', 'consumer_ongoing'];
export function sessionList(value)
{
  if (value === null) return null;
  const names = value.split(',').map(name => name.trim());
  const unknown = names.filter(name => !SESSIONS.includes(name));
  if (unknown.length) throw new Error(`--sessions: unknown session "${unknown.join('", "')}"; give ${SESSIONS.join(', ')}`);
  return names;
}

// The committed heap of all V8 isolates of a session, in kB, from the JSON of plv8_info (). In a
// session with no isolate, it is an empty list in plv8 3.2.4 and null in 3.2.5.
export const heapKib = isolates => (isolates ?? []).reduce((sum, isolate) => sum + isolate.total_heap_size, 0) / 1024;

// A value at a fraction of the sorted values, as in qa/instrument-cost.js.
export const at = (values, fraction) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))] : null;

// The median of the slopes of all pairs of samples (Theil-Sen), in bytes for each operation. One
// step of the V8 heap thus does not set the slope. Null with fewer than two samples.
export function medianSlope(samples)
{
  const slopes = [];
  for (let i = 0; i < samples.length; i++)
  {
    for (let j = i + 1; j < samples.length; j++)
    {
      if (samples[j].operations !== samples[i].operations) slopes.push((samples[j].kib - samples[i].kib) * 1024 / (samples[j].operations - samples[i].operations));
    }
  }
  slopes.sort((a, b) => a - b);
  const middle = slopes.length >> 1;
  return slopes.length ? slopes.length % 2 ? slopes[middle] : (slopes[middle - 1] + slopes[middle]) / 2 : null;
}

// The facts of one session. samples has one { operations, kib } for each read, the first at 0
// operations. calls is the number of plv8 calls of one operation. The growth of a session with
// calls is linear when the slopes of the two halves differ by at most 20 % of the slope.
export function sessionFacts(samples, calls)
{
  const first = Math.ceil(samples.length * WARMUP_SHARE);
  const later = samples.slice(first);
  const middle = later.length >> 1;
  const slope = medianSlope(later);
  const halves = [medianSlope(later.slice(0, middle)), medianSlope(later.slice(middle))];
  const largest = values => Math.max(...values.map(sample => sample.kib));
  // The slope of the memory that is not in the V8 heap, when the samples have the heap.
  const outside = later.every(sample => typeof sample.heap_kib === 'number') ? medianSlope(later.map(sample => ({ operations: sample.operations, kib: sample.kib - sample.heap_kib }))) : null;
  const residue = largest(later.slice(middle)) - largest(later.slice(0, middle));
  return {
    operations: samples.at(-1).operations, calls, start_kib: samples[0].kib, warmup_kib: later[0].kib - samples[0].kib, warmup_operations: later[0].operations,
    growth_kib: samples.at(-1).kib - later[0].kib, largest_kib: largest(samples), slope_bytes: slope, half_slopes_bytes: halves,
    linear: slope !== null && slope !== 0 && Math.abs(halves[1] - halves[0]) <= HALVES_LIMIT * Math.abs(slope),
    outside_heap_bytes: outside, outside_heap_bytes_per_call: calls && outside !== null ? outside / calls : null,
    bytes_per_call: calls ? slope / calls : null, as_predicted: calls ? slope / calls >= BYTES_PER_CALL[0] && slope / calls <= BYTES_PER_CALL[1] : null,
    control_valid: calls ? null : Math.abs(slope) <= CONTROL_BYTES, residue_kib: residue, bounded: residue <= RESIDUE_LIMIT_KIB,
  };
}

// The ratio of each design to the product, from the paired rounds, and the verdict of L2. The
// verdict is null when the control is not in its band.
export function costFacts(rounds)
{
  const ratios = name => rounds[name].map((value, index) => value / rounds.product[index]);
  const control = at(ratios('control'), 0.5);
  const valid = control >= CONTROL_BAND[0] && control <= CONTROL_BAND[1];
  return { control_valid: valid, designs: Object.fromEntries(Object.keys(rounds).map(name =>
  {
    const ratio = at(ratios(name), 0.5);
    return [name, { median_ms: at(rounds[name], 0.5), over_product: ratio, p25: at(ratios(name), 0.25), p75: at(ratios(name), 0.75), within_limit: valid ? ratio <= COST_LIMIT : null }];
  })) };
}

// The stand-ins of the options, as the owner makes them. Each one replaces a routine of the
// product, and restoreProduct puts the product back.
// lookup: connections_record in plpgsql, with a read of the connection in each call. The ID of a
// "connection registered" event is the connection ID (RFC 0044).
const lookupBody = `SELECT
    n.connection_id INTO connection_id
  FROM
    log_administrator.connection_starts (pg_catalog.pg_backend_pid()) AS a
    INNER JOIN connections AS n ON n.pg_backend_pid = a.pid
      AND n.pg_backend_start = a.backend_start;
  IF connection_id IS NULL THEN
    SELECT
      a.backend_start INTO STRICT started
    FROM
      log_administrator.connection_starts (pg_catalog.pg_backend_pid()) AS a;
    CALL log_insert ('system connection', NULL, 'connection registered', '1.0', pg_catalog.jsonb_build_object('pg_backend_pid', pg_catalog.pg_backend_pid(), 'pg_backend_start', started, 'channel_token', pg_catalog.gen_random_uuid ()), connection_id);`;
const connectionHeader = 'CREATE OR REPLACE PROCEDURE connections_record (INOUT connection_id NUMERIC DEFAULT NULL)\nLANGUAGE plpgsql\nSECURITY DEFINER\nAS $standin$\nDECLARE\n  started TIMESTAMPTZ;\n';
const lookupConnection = `${connectionHeader}BEGIN
  ${lookupBody}
  END IF;
END;
$standin$;`;
// sequence: the same, with the ID in the session state of a sequence. currval gives only the value
// that this session set, no client has a right on the sequence, and DISCARD SEQUENCES only
// causes a new lookup. The ID is kept only in a transaction with no ID: that transaction did not
// register the connection, so the row that it finds is committed.
const sequenceConnection = `${connectionHeader}BEGIN
  BEGIN
    connection_id := pg_catalog.currval('qa_plv8_memory_connection');
    RETURN;
  EXCEPTION
    WHEN object_not_in_prerequisite_state THEN
      NULL;
  END;
  ${lookupBody}
  ELSIF pg_catalog.pg_current_xact_id_if_assigned() IS NULL THEN
    PERFORM
      pg_catalog.setval('qa_plv8_memory_connection', connection_id::BIGINT);
  END IF;
END;
$standin$;`;
// No validation at all: only the control and the lower limit of the cost use it. It is not an option.
const noValidation = `CREATE OR REPLACE PROCEDURE contract_validate (aggregate TEXT, event TEXT, version TEXT, event_body JSONB, INOUT idempotent BOOLEAN DEFAULT NULL)
LANGUAGE plpgsql
AS $standin$
BEGIN
  idempotent := FALSE;
END;
$standin$;`;
// The check in plpgsql of the coordination events that only the system writes for the work of a
// consumer. It tests the keys and the types that their contracts give.
const coordinationCheck = `BEGIN
  IF NEW.aggregate = 'system consumer coordination' AND NEW.version = '1.0' THEN
    IF NEW.event IN ('event confirmed', 'event finalized') THEN
      IF NEW.event_body ->> 'event_id' ~ '^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$' AND NEW.event_body ->> 'consumer_id' ~ '^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$' AND NEW.event_body ->> 'consumer_group_name' <> '' AND NEW.event_body - ARRAY['event_id', 'consumer_id', 'consumer_group_name'] = '{}' THEN
        RETURN NEW;
      END IF;
    ELSIF NEW.event = 'event assigned' THEN
      IF NEW.event_body ->> 'event_id' ~ '^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$' AND pg_catalog.jsonb_typeof(NEW.event_body -> 'consumer_ids') = 'array' AND pg_catalog.jsonb_typeof(NEW.event_body -> 'consumer_group_names') = 'array' AND NEW.event_body - ARRAY['event_id', 'consumer_ids', 'consumer_group_names'] = '{}' THEN
        RETURN NEW;
      END IF;
    END IF;
  END IF;
  CALL contract_validate`;
// The resets of the owner: with no guard, with the guard on the transaction ID, and with the guard
// that also permits only the first statement of a transaction (RFC 0072).
const resetRoutines = `CREATE FUNCTION qa_plv8_reset ()
  RETURNS BOOLEAN
  LANGUAGE plpgsql
  SECURITY DEFINER
  AS $standin$
BEGIN
  PERFORM
    plv8_reset ();
  RETURN TRUE;
END;
$standin$;
CREATE FUNCTION qa_plv8_reset_guarded ()
  RETURNS BOOLEAN
  LANGUAGE plpgsql
  SECURITY DEFINER
  AS $standin$
BEGIN
  IF pg_catalog.pg_current_xact_id_if_assigned() IS NOT NULL THEN
    RETURN FALSE;
  END IF;
  PERFORM
    plv8_reset ();
  RETURN TRUE;
END;
$standin$;
CREATE FUNCTION qa_plv8_reset_first ()
  RETURNS BOOLEAN
  LANGUAGE plpgsql
  SECURITY DEFINER
  AS $standin$
BEGIN
  IF pg_catalog.pg_current_xact_id_if_assigned() IS NOT NULL OR pg_catalog.statement_timestamp() <> pg_catalog.transaction_timestamp() THEN
    RETURN FALSE;
  END IF;
  PERFORM
    plv8_reset ();
  RETURN TRUE;
END;
$standin$;`;

const asOwner = async (admin, statements) =>
{
  await admin.query('SET ROLE owner_log;');
  try
  {
    for (const statement of statements) await admin.query(statement);
  }
  finally
  {
    await admin.query('RESET ROLE;');
  }
};

const GROUP = 'qa-plv8-memory';
const GROUPS_AGGREGATE = 'qa-plv8-memory-groups';
const GROUPS = Array.from({ length: GROUP_COUNT }, (_, index) => `${GROUPS_AGGREGATE}-${index + 1}`);
const contract = (aggregate, schema) => ({ aggregate: 'system contract', root: null, event: 'contract registered', version: '1.0', eventBody: { aggregate, event: 'created', schema } });
const orderSchema = { type: 'object', required: ['order_id'], properties: { order_id: { type: 'integer' } }, additionalProperties: false };
const order = (root, id) => ({ aggregate: GROUP, root, event: 'created', version: '1.0', eventBody: { order_id: id } });
const errorOf = error => `${error.code ? `${error.code}: ` : ''}${error.message}`;

// The logins, the contract, the subscription, the sequence and the resets of the step.
async function prepare(admin, sdk)
{
  for (const [login, roles] of [['qa_memory_writer', 'writer_log'], ['qa_memory_publisher', 'publisher_log'], ['qa_memory_reader', 'reader_log']])
  {
    await admin.query(`CREATE ROLE ${login} LOGIN PASSWORD 'qa-only' IN ROLE ${roles};`);
    // The flush of the disk is not part of the question, and no plv8 call depends on it.
    await admin.query(`ALTER ROLE ${login} SET synchronous_commit = OFF;`);
  }
  await admin.query('GRANT writer_log TO qa_memory_publisher;');
  // Only the logins of this disposable database can read the heap of their session.
  await admin.query('GRANT EXECUTE ON FUNCTION plv8_info () TO qa_memory_writer, qa_memory_reader;');
  await asOwner(admin, ['CREATE SEQUENCE qa_plv8_memory_connection;', resetRoutines]);
  await admin.query('GRANT EXECUTE ON FUNCTION qa_plv8_reset (), qa_plv8_reset_guarded (), qa_plv8_reset_first () TO writer_log;');
  for (const [aggregate, groups] of [[GROUP, [GROUP]], [GROUPS_AGGREGATE, GROUPS]])
  {
    await sdk.logInsertWithRetry(admin, contract(aggregate, orderSchema));
    for (const group of groups) await sdk.logInsertWithRetry(admin, { aggregate: 'system consumer coordination', root: group, event: 'consumer group subscription registered', version: '1.0',
      eventBody: { consumer_group_name: group, aggregate, event: 'created', version: '1.0' } });
  }
}

const connector = uri => login =>
{
  const address = new URL(uri);
  if (login)
  {
    address.username = login;
    address.password = 'qa-only';
  }
  const client = new pg.Client({ connectionString: address.toString(), statement_timeout: 600_000 });
  client.on('error', () =>
  {});
  return client;
};

// The plv8 calls of one statement of the SDK, in the session of the client. The pending counts
// can include earlier transactions, so the result is a difference in one transaction.
const CALLS = "SELECT\n  COALESCE(pg_catalog.sum(f.calls), 0)::INTEGER AS calls\nFROM\n  pg_catalog.pg_stat_xact_user_functions AS f\n  INNER JOIN pg_catalog.pg_proc AS p ON p.oid = f.funcid\n  INNER JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang\nWHERE\n  l.lanname = 'plv8';";
async function countCalls(client, operation)
{
  await client.query("BEGIN;");
  const before = (await client.query(CALLS)).rows[0].calls;
  await operation();
  const after = (await client.query(CALLS)).rows[0].calls;
  await client.query("COMMIT;");
  return after - before;
}

// The plv8 calls of each routine since the start of the server.
async function totalCalls(admin)
{
  const { rows } = await admin.query("SELECT\n  p.proname AS name,\n  f.calls::INTEGER AS calls\nFROM\n  pg_catalog.pg_stat_user_functions AS f\n  INNER JOIN pg_catalog.pg_proc AS p ON p.oid = f.funcid\n  INNER JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang\nWHERE\n  l.lanname = 'plv8';");
  return Object.fromEntries(rows.map(row => [row.name, row.calls]));
}

// The step. client is the session of the administrator, operations the number for each session.
export async function plv8Memory({ client: admin, container, limits, operations = 200_000, selected = null, balanced })
{
  const sdk = await import('../dist/index.js');
  const uri = container.getConnectionUri();
  const connect = connector(uri);
  const open = async login =>
  {
    const client = connect(login);
    await client.connect();
    return client;
  };
  await prepare(admin, sdk);
  const definitions = (await admin.query("SELECT\n  pg_catalog.pg_get_functiondef(r.name::REGPROC) AS definition\nFROM\n  pg_catalog.unnest(ARRAY['connections_record', 'contract_validate', 'contract_validate_trigger'])\n  WITH ORDINALITY AS r (name, position)\nORDER BY\n  r.position;")).rows.map(row => row.definition);
  const checked = definitions[2].replace(/BEGIN\s+CALL contract_validate/u, () => coordinationCheck);
  if (checked === definitions[2]) throw new Error('plv8-memory: contract_validate_trigger changed: update the stand-in');
  const install = statements => asOwner(admin, [...definitions, ...statements]);
  const DESIGNS = { product: [], control: [], lookup: [lookupConnection], sequence: [sequenceConnection], sequence_no_validation: [sequenceConnection, noValidation] };
  const rss = async pid => parseStatus((await admin.query('SELECT\n  pg_catalog.pg_read_file($1) AS text;', [`/proc/${pid}/status`])).rows[0].text).RssAnon;
  // plv8_info is a C function, so it adds no plv8 call. A session with no isolate has a heap of 0.
  const heap = async client => heapKib((await client.query("SELECT\n  plv8_info () AS info;")).rows[0].info);
  const sessions = {};
  const runs = name => !selected || selected.includes(name);

  // One session: run does the operations of one interval, reset runs each RESET_INTERVAL
  // operations, after the sample, so the samples show the largest memory.
  const measure = async (name, client, calls, run, reset = null, share = 1) =>
  {
    const interval = Math.floor(operations * share / SAMPLES);
    const read = async done => ({ operations: done, kib: await rss(client.processID), heap_kib: await heap(client) });
    const samples = [await read(0)];
    const started = performance.now();
    let resets = 0;
    for (let sample = 1; sample <= SAMPLES; sample++)
    {
      await run((sample - 1) * interval, interval);
      const done = sample * interval;
      samples.push(await read(done));
      if (reset && Math.floor(done / (RESET_INTERVAL * share)) > resets)
      {
        await reset(client);
        resets++;
      }
    }
    const seconds = (performance.now() - started) / 1000;
    sessions[name] = { ...sessionFacts(samples, calls), resets, seconds, samples };
    const facts = sessions[name];
    console.log(`plv8-memory: ${name}: ${facts.operations} operations, ${calls} plv8 calls, ${facts.slope_bytes.toFixed(1)} bytes/operation${calls ? `, ${facts.bytes_per_call.toFixed(1)} bytes/call` : ''}, ${facts.outside_heap_bytes.toFixed(1)} bytes/operation outside the V8 heap, heap ${samples[0].heap_kib.toFixed(0)} to ${samples.at(-1).heap_kib.toFixed(0)} kB, start ${facts.start_kib} kB, warm-up +${facts.warmup_kib} kB, later +${facts.growth_kib} kB, residue ${facts.residue_kib} kB, linear ${facts.linear}, ${seconds.toFixed(0)} s`);
  };
  // The count uses a session of its own, with track_functions, which only an administrator sets.
  const counted = async (login, work) =>
  {
    await admin.query(`ALTER ROLE ${login} SET track_functions = 'pl';`);
    const client = await open(login);
    try
    {
      return await work(client);
    }
    finally
    {
      await client.end();
      await admin.query(`ALTER ROLE ${login} RESET track_functions;`);
    }
  };
  const clientReset = client => client.query("SELECT\n  plv8_reset ();");
  const ownerReset = client => client.query("SELECT\n  qa_plv8_reset_guarded ();");

  // The reader: the control with the routines of the product.
  const eventId = await sdk.logInsertWithRetry(admin, order('read', 1));
  const readerCalls = await counted('qa_memory_reader', async client => countCalls(client, () => sdk.eventRead(client, eventId)));
  const reader = await open('qa_memory_reader');
  await sdk.eventRead(reader, eventId);
  if (runs('control_read')) await measure('control_read', reader, readerCalls, async (from, count) =>
  {
    for (let index = 0; index < count; index++) await sdk.eventRead(reader, eventId);
  });
  await reader.end();

  // The writers.
  for (const [name, statements, reset] of [['control_append', DESIGNS.sequence_no_validation, null], ['writer', [], null], ['writer_sql_connection', DESIGNS.sequence, null], ['writer_client_reset', [], clientReset], ['writer_owner_reset', [], ownerReset]])
  {
    if (!runs(name)) continue;
    await install(statements);
    const calls = await counted('qa_memory_writer', async client =>
    {
      for (let index = 0; index < 3; index++) await sdk.logInsertWithRetry(client, order(name, index));
      return countCalls(client, () => sdk.logInsertWithRetry(client, order(name, 3)));
    });
    const writer = await open('qa_memory_writer');
    await sdk.logInsertWithRetry(writer, order(name, 0));
    await measure(name, writer, calls, async (from, count) =>
    {
      for (let index = 0; index < count; index++) await sdk.logInsertWithRetry(writer, order(`${name}-${from + index}`, from + index));
    }, reset);
    await writer.end();
  }

  // The writer that appends batches. An operation is one event.
  if (runs('writer_batch'))
  {
    if (operations / SAMPLES % BATCH) throw new Error(`plv8-memory: writer_batch needs a multiple of ${BATCH * SAMPLES} operations`);
    await install([]);
    const batch = from => ({ aggregate: GROUP, event: 'created', version: '1.0', items: Array.from({ length: BATCH }, (_, index) => ({ root: `batch-${from + index}`, eventBody: { order_id: from + index } })) });
    const calls = await counted('qa_memory_writer', async client =>
    {
      await sdk.logInsertBatchWithRetry(client, batch(0));
      return await countCalls(client, () => sdk.logInsertBatchWithRetry(client, batch(BATCH))) / BATCH;
    });
    const writer = await open('qa_memory_writer');
    await sdk.logInsertBatchWithRetry(writer, batch(0));
    await measure('writer_batch', writer, calls, async (from, count) =>
    {
      for (let done = 0; done < count; done += BATCH) await sdk.logInsertBatchWithRetry(writer, batch(from + done));
    });
    await writer.end();
  }

  // The consumers. The publisher sends the events of an interval, then the consumer does them, so
  // work waits at each confirmation but the last of the interval.
  const publisher = await open('qa_memory_publisher');
  const publish = async (name, from, count, aggregate = GROUP) =>
  {
    for (let done = 0; done < count; done += 100)
    {
      const size = Math.min(100, count - done);
      await sdk.logInsertAndQueueBatchWithRetry(publisher, { aggregate, event: 'created', version: '1.0',
        items: Array.from({ length: size }, (_, index) => ({ root: `${name}-${from + done + index}`, eventBody: { order_id: from + done + index } })) });
    }
  };
  // An operation is one event of one group. A slow handler confirms each event when it comes, and
  // finalizes it after ONGOING later events, or at the end of the interval.
  for (const [name, statements, reset, groups = [GROUP], ongoing = 0] of [['consumer', [], null], ['consumer_owner_reset', [], ownerReset], ['consumer_no_plv8', [sequenceConnection, checked], null], ['consumer_groups', [], null, GROUPS], ['consumer_ongoing', [], null, [GROUP], ONGOING]])
  {
    const aggregate = groups.length > 1 ? GROUPS_AGGREGATE : GROUP;
    if (!runs(name)) continue;
    await install(statements);
    const parts = await counted('qa_memory_writer', async client =>
    {
      const { connectionId } = await sdk.connectionsIdentify(client);
      await sdk.consumersRegisterWithRetry(client, GROUP);
      await publish(`${name}-count`, 0, 4);
      const calls = {};
      for (let index = 0; index < 4; index++)
      {
        const { rows: [work] } = await admin.query("SELECT\n  q.event_id\nFROM\n  consumer_queues AS q\nWHERE\n  q.consumer_group_name = $1\n  AND q.consumer_id = $2::NUMERIC\n  AND q.consumer_confirmed_queued_event IS NULL;", [GROUP, connectionId]);
        // Event 2 confirms with waiting work, and event 3, the last, with none.
        calls[index === 3 ? 'confirm_idle' : 'confirm_waiting'] = await countCalls(client, () => sdk.consumersConfirmWithRetry(client, GROUP, work.event_id));
        calls.finalize = await countCalls(client, () => sdk.consumersFinalizeWithRetry(client, GROUP, work.event_id));
      }
      await sdk.consumersUnregisterWithRetry(client, GROUP);
      return calls;
    });
    // The calls of the measured session itself, from the counts of the server: only this login has
    // track_functions, and the server process writes its counts when it is idle.
    await admin.query("ALTER ROLE qa_memory_writer SET track_functions = 'pl';");
    const callsBefore = await totalCalls(admin);
    const errors = [];
    let finished = 0, confirmed = 0, target = 0, wake, stop, online;
    const held = [];
    const ready = new Promise(done => void (online = done));
    const fail = new Promise((_, reject) => void (stop = reject));
    fail.catch(() =>
    {});
    const consumer = await sdk.startConsumer({
      createClient: () => connect('qa_memory_writer'), groups,
      onOnline: online,
      onError: error =>
      {
        errors.push(errorOf(error));
        stop(error);
      },
      handler: async (notification, { client }) =>
      {
        for (const group of notification.groups)
        {
          await sdk.consumersConfirmWithRetry(client, group, notification.eventId);
          confirmed++;
          held.push([group, notification.eventId]);
        }
        while (held.length > (confirmed === target ? 0 : ongoing))
        {
          await sdk.consumersFinalizeWithRetry(client, ...held.shift());
          if (++finished === target) wake();
        }
      },
    });
    const context = await Promise.race([ready, fail]);
    const run = async (from, count) =>
    {
      target += count;
      const complete = new Promise(done => void (wake = done));
      if (count % groups.length) throw new Error(`plv8-memory: ${name} needs a multiple of ${groups.length * SAMPLES / CONSUMER_SHARE} operations`);
      await publish(name, from / groups.length, count / groups.length, aggregate);
      await Promise.race([complete, fail]);
    };
    await measure(name, context.client, parts.confirm_waiting + parts.finalize, run, reset, CONSUMER_SHARE);
    // L3 for a consumer that is online: one identity, and each event finalized once.
    const { connectionId } = await sdk.connectionsIdentify(context.client);
    const { rows: [facts] } = await admin.query("SELECT\n(\n    SELECT\n      pg_catalog.count(*)::INTEGER\n    FROM\n      connections AS n\n    WHERE\n      n.pg_backend_pid = $2\n      AND n.pg_backend_start =\n      (\n        SELECT\n          a.backend_start\n        FROM\n          pg_catalog.pg_stat_activity AS a\n        WHERE\n          a.pid = $2\n      )\n) AS registrations,\npg_catalog.count(*)::INTEGER AS finalizations,\npg_catalog.count(DISTINCT (e.root, e.event_body ->> 'event_id'))::INTEGER AS finalized\nFROM\n  log AS e\nWHERE\n  e.aggregate = 'system consumer coordination'\n  AND e.event = 'event finalized'\n  AND e.connection_id = $1::NUMERIC;", [context.consumerId, context.client.processID]);
    Object.assign(sessions[name], { calls_of: parts, same_id: connectionId === context.consumerId, ...facts, errors,
      correct: connectionId === context.consumerId && facts.registrations === 1 && facts.finalizations === finished && facts.finalized === finished && !errors.length });
    console.log(`plv8-memory: ${name}: calls ${JSON.stringify(parts)}, correct ${sessions[name].correct}`);
    await consumer.stop();
    await admin.query('ALTER ROLE qa_memory_writer RESET track_functions;');
    // The end of the server process writes the last counts.
    while ((await admin.query('SELECT\n  pg_catalog.count(*)::INTEGER AS open\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  a.pid = $1;', [context.client.processID])).rows[0].open) await new Promise(done => setTimeout(done, 50));
    const callsAfter = await totalCalls(admin);
    const inRun = Object.fromEntries(Object.entries(callsAfter).map(([routine, calls]) => [routine, (calls - (callsBefore[routine] ?? 0)) / finished]).filter(([, calls]) => calls > 0));
    const total = Object.values(inRun).reduce((sum, calls) => sum + calls, 0);
    Object.assign(sessions[name], { calls_in_run: inRun, calls_in_run_total: total, bytes_per_call_in_run: sessions[name].calls ? sessions[name].slope_bytes / total : null });
    console.log(`plv8-memory: ${name}: calls for each event in the run ${JSON.stringify(inRun)}, total ${total.toFixed(3)}, ${sessions[name].bytes_per_call_in_run?.toFixed(1)} bytes/call`);
  }
  if (selected)
  {
    await install([]);
    await publisher.end();
    return { plv8_memory: { operations, reset_interval: RESET_INTERVAL, selected, sessions } };
  }
  // The limit of the session lifetime for a consumer: the consumer stops while work waits, and starts
  // again as a new consumer. The gap is the time from the stop to the new registration.
  await install([]);
  const lifetime = { cycles: 10, events: 0, gap_ms: [], errors: [] };
  const seen = new Set();
  for (let cycle = 0; cycle <= lifetime.cycles; cycle++)
  {
    const last = cycle === lifetime.cycles;
    if (!last)
    {
      await publish(`lifetime-${cycle}`, 0, 200);
      lifetime.events += 200;
    }
    const goal = last ? lifetime.events : lifetime.events - 100;
    let online, enough;
    const ready = new Promise(done => void (online = done));
    const reached = new Promise(done => void (enough = done));
    const started = performance.now();
    const consumer = await sdk.startConsumer({
      createClient: () => connect('qa_memory_writer'), groups: [GROUP], onOnline: online, onError: error => lifetime.errors.push(errorOf(error)),
      handler: async (notification, { client }) =>
      {
        await sdk.consumersConfirmWithRetry(client, GROUP, notification.eventId);
        await sdk.consumersFinalizeWithRetry(client, GROUP, notification.eventId);
        seen.add(notification.eventId);
        if (seen.size >= goal) enough();
      },
    });
    await ready;
    const startMs = performance.now() - started;
    let timer;
    await Promise.race([reached, new Promise((_, reject) => void (timer = setTimeout(() => reject(new Error(`plv8-memory: the lifetime cycle ${cycle} finished ${seen.size} of ${goal} events in 120 s: ${lifetime.errors.join('; ')}`)), 120_000)))]).finally(() => clearTimeout(timer));
    const stopping = performance.now();
    await consumer.stop();
    lifetime.gap_ms.push(performance.now() - stopping + startMs);
  }
  const { rows: [left] } = await admin.query("SELECT\n  pg_catalog.count(*) FILTER (WHERE q.consumer_dead_lettered_queued_event IS NOT NULL)::INTEGER AS dead_lettered,\n  pg_catalog.count(*) FILTER (WHERE q.consumer_finalized_queued_event IS NULL)::INTEGER AS unfinished\nFROM\n  consumer_queues AS q\nWHERE\n  q.consumer_group_name = $1;", [GROUP]);
  Object.assign(lifetime, { finished: seen.size, ...left, gap_median_ms: at(lifetime.gap_ms, 0.5), correct: seen.size === lifetime.events && left.dead_lettered === 0 && left.unfinished === 0 });
  console.log(`plv8-memory: consumer lifetime: ${JSON.stringify(lifetime)}`);
  await publisher.end();

  // The cost of an append with each design, in rounds of 200 calls after 20 that are not timed.
  const writer = await open('qa_memory_writer');
  const names = Object.keys(DESIGNS);
  const rounds = Object.fromEntries(names.map(name => [name, []]));
  let root = 0;
  const append = async client =>
  {
    const start = performance.now();
    await sdk.logInsertWithRetry(client, order(`cost-${root++}`, root));
    return performance.now() - start;
  };
  for (let round = 0; round < 45; round++)
  {
    for (const name of balanced(names, round))
    {
      await install(DESIGNS[name]);
      for (let index = 0; index < 20; index++) await append(writer);
      const times = [];
      for (let index = 0; index < 200; index++) times.push(await append(writer));
      if (round >= 5) rounds[name].push(at(times, 0.5));
    }
  }
  await install([]);
  // The cost of a reset, and of a new connection.
  const reset = { reset_ms: [], append_after_reset_ms: [], connect_ms: [], first_append_ms: [], append_ms: [] };
  for (let round = 0; round < 20; round++)
  {
    for (let index = 0; index < 50; index++) reset.append_ms.push(await append(writer));
    let start = performance.now();
    await ownerReset(writer);
    reset.reset_ms.push(performance.now() - start);
    reset.append_after_reset_ms.push(await append(writer));
    start = performance.now();
    const fresh = await open('qa_memory_writer');
    reset.connect_ms.push(performance.now() - start);
    reset.first_append_ms.push(await append(fresh));
    await fresh.end();
  }
  await writer.end();
  const spread = Object.fromEntries(Object.entries(reset).map(([name, values]) => [name, { median: at(values, 0.5), p25: at(values, 0.25), p75: at(values, 0.75), max: Math.max(...values) }]));
  const cost = { append: costFacts(rounds), reset: spread, raw: rounds };
  console.log(`plv8-memory: cost: ${JSON.stringify({ append: cost.append, reset: spread })}`);
  const probes = await resetProbes({ limits, sdk });
  return { plv8_memory: { operations, reset_interval: RESET_INTERVAL, sessions, lifetime, cost, probes } };
}

// The probes of L3 (RFC 0072), in a server of their own, because a probe can stop a server
// process, and PostgreSQL then ends each connection.
async function resetProbes({ limits, sdk })
{
  const image = postgresImage('eventlog-qa-postgres:local');
  const server = await databaseContainer(image, limits, { database: 'probe', username: 'probe_admin', password: 'qa-only' })
    .withLabels({ 'eventlog.qa.run': `${process.env.QA_RUN_ID ?? 'micro'}-probe` })
    .withStartupTimeout(120000)
    .withCommand(['postgres', '-c', 'cron.database_name=probe'])
    .withCopyDirectoriesToContainer([{ source: resolve('build/init'), target: '/qa/init' }]).start();
  const probes = {};
  try
  {
    await verifyDatabaseContainer(server.getId(), limits);
    for (const file of sqlFiles('build/init'))
    {
      const result = await server.exec(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'probe_admin', '-d', 'probe', '-f', `/qa/init/${file.slice('build/init/'.length)}`]);
      if (result.exitCode) throw new Error(`${file}: initialization failed\n${result.output}`);
    }
    const connect = connector(server.getConnectionUri());
    // A stop of a server process restarts the server, so a connection can fail for a short time.
    const open = async login =>
    {
      const limit = performance.now() + 60_000;
      for (;;)
      {
        const client = connect(login);
        try
        {
          await client.connect();
          return client;
        }
        catch (error)
        {
          await client.end().catch(() =>
          {});
          if (performance.now() > limit) throw error;
          await new Promise(done => setTimeout(done, 200));
        }
      }
    };
    const admin = await open(null);
    await prepare(admin, sdk);
    await admin.end();
    const attempt = async work =>
    {
      try
      {
        return { ok: true, value: await work() };
      }
      catch (error)
      {
        return { ok: false, error: errorOf(error) };
      }
    };
    let key = 0;
    const scenarios = {
      connection_rollback: async (client, reset) =>
      {
        await client.query("BEGIN;");
        await sdk.logInsertWithRetry(client, order('probe', 1));
        const done = await reset();
        await sdk.logInsertWithRetry(client, order('probe', 2));
        await client.query("ROLLBACK;");
        const appends = [];
        for (let index = 0; index < 2; index++) appends.push(await attempt(() => sdk.logInsertWithRetry(client, order('probe', 3))));
        return { reset: done, appends, correct: appends.every(append => append.ok) };
      },
      contract_rollback: async (client, reset) =>
      {
        const name = `qa-probe-${key++}`;
        const schema = field => ({ type: 'object', required: [field], properties: { [field]: { type: 'integer' } }, additionalProperties: false });
        const event = body => ({ aggregate: name, root: 'probe', event: 'created', version: '1.0', eventBody: body });
        await sdk.logInsertWithRetry(client, order('probe', 1));
        await client.query("BEGIN;");
        await sdk.logInsertWithRetry(client, contract(name, schema('first')));
        const done = await reset();
        await sdk.logInsertWithRetry(client, event({ first: 1 }));
        await client.query("ROLLBACK;");
        const other = await open('qa_memory_writer');
        await sdk.logInsertWithRetry(other, contract(name, schema('second')));
        await other.end();
        const wrong = await attempt(() => sdk.logInsertWithRetry(client, event({ first: 1 })));
        const right = await attempt(() => sdk.logInsertWithRetry(client, event({ second: 1 })));
        return { reset: done, wrong_body: wrong, right_body: right, correct: !wrong.ok && right.ok };
      },
      commit_after_use: async (client, reset) =>
      {
        await sdk.logInsertWithRetry(client, order('probe', 1));
        await client.query("BEGIN;");
        await sdk.logInsertWithRetry(client, order('probe', 2));
        const done = await reset();
        await client.query("COMMIT;");
        const append = await attempt(() => sdk.logInsertWithRetry(client, order('probe', 3)));
        return { reset: done, append, correct: append.ok };
      },
      // The transaction calls a plv8 routine but writes nothing, so it has no ID, and the guard
      // permits the reset.
      commit_after_read: async (client, reset) =>
      {
        const before = await sdk.connectionsIdentify(client);
        await sdk.connectionsIdentify(client);
        await client.query("BEGIN;");
        await sdk.connectionsIdentify(client);
        const done = await reset();
        await client.query("COMMIT;");
        const after = await attempt(() => sdk.connectionsIdentify(client));
        const append = await attempt(() => sdk.logInsertWithRetry(client, order('probe', 3)));
        return { reset: done, append, correct: append.ok && after.ok && after.value.connectionId === before.connectionId };
      },
      // The same in one message of the simple protocol, so each statement has the same timestamp.
      one_message: async (client, reset) =>
      {
        const before = await sdk.connectionsIdentify(client);
        await sdk.connectionsIdentify(client);
        if (reset.call) await client.query(`BEGIN;
CALL connections_identify (NULL, NULL);
SELECT
  ${reset.call};
COMMIT;`);
        const append = await attempt(() => sdk.logInsertWithRetry(client, order('probe', 3)));
        const after = await attempt(() => sdk.connectionsIdentify(client));
        return { append, correct: append.ok && after.ok && after.value.connectionId === before.connectionId };
      },
      reset_in_autocommit: async (client, reset) =>
      {
        const before = await sdk.connectionsIdentify(client);
        const done = await reset();
        const after = await sdk.connectionsIdentify(client);
        const append = await attempt(() => sdk.logInsertWithRetry(client, order('probe', 3)));
        return { reset: done, append, correct: append.ok && after.connectionId === before.connectionId && after.channel === before.channel };
      },
    };
    // client is the call that the backlog item gives, by the login of the writer.
    const calls = { none: null, client: 'plv8_reset ()', unguarded: 'qa_plv8_reset ()', guarded: 'qa_plv8_reset_guarded ()', first: 'qa_plv8_reset_first ()' };
    const resetOf = (client, call) => Object.assign(async () => call ? (await client.query(`SELECT
  ${call} AS done;`)).rows[0].done : false, { call });
    for (const [scenario, run] of Object.entries(scenarios))
    {
      for (const [kind, call] of Object.entries(calls))
      {
        const client = await open('qa_memory_writer');
        const result = await attempt(() => run(client, resetOf(client, call)));
        // A session that does not answer shows a server process that stopped.
        const alive = (await attempt(() => client.query("SELECT\n  1;"))).ok || (await attempt(() => client.query("ROLLBACK;"))).ok;
        await client.end().catch(() =>
        {});
        probes[`${scenario}_${kind}`] = { ...result.ok ? result.value : { error: result.error, correct: false }, connection_lost: !alive };
        console.log(`plv8-memory: probe ${scenario}, reset ${kind}: ${JSON.stringify(probes[`${scenario}_${kind}`])}`);
      }
    }
    probes.server_log = await serverLog(server, crashLines);
    return probes;
  }
  finally
  {
    await server.stop();
  }
}
