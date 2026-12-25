import pg from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { cpus, loadavg, totalmem } from 'node:os';
import { execFileSync } from 'node:child_process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { sqlFiles } from './format.js';
import { databaseLimits } from './capacity-core.js';
import { createOwnerFixture, ownerContext } from './plv8-owner.js';
import { databaseContainer, otherContainers, preflight, verifyDatabaseContainer } from './database-container.js';
import { cgroupDirectory, cgroupRoot, counterReader, cpuList, cpuQuota, environmentProblems, expand, finishEnvironment, finishGenerator, generatorRecord, hostCounters, hostSettings, memorySize, runCommit, signalCounters, signalInterval, sliceName } from './environment.js';
import { HELD_LATE_MS, LATE_MS, LONG_MS, MAX_SAMPLES, PASS_MARGIN_MS, SAMPLE_INTERVAL_MS, lateAt, lateCalls, longCall, longEvents, serverEvents, walChanges, windowClass } from './latency-core.js';
import { attributeWindow, comparisonProof, databaseDevice, diskChange, diskCounters, referenceRefusal, runStatus, timingLoopNs, trust, writesPer10s, MIN_FLUSH_SAMPLES, OWN_WRITE_SHARE, REFERENCE_LIMITS, SLOW_REQUEST_MS, TIMING_LOOP_NS } from './latency-class.js';
import { watchNeighbors } from './run-neighbors.js';
import { serverLog } from './server-log.js';

// Whole writes in paired measurement windows (tests/event-latency.feature, first rule), then
// the Ajv and Avro engines under the same workloads (tests/schema-validation-latency.feature).
// Each measurement runs on a new copy of a template database, so the tables and statistics are
// equal before each window. The cached design is the production session Map. The uncached
// design is a copy of contract_validate that removes the cache entry before each lookup, so the
// persisted validator is resolved on every append and nothing is compiled.
const option = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null;
const output = option('--output') ?? `.agents/benchmarks/latency/${new Date().toISOString().replaceAll(':', '-')}.json`;
const baselineFile = option('--baseline');
// CLASS=reference asks for a reference (RFC 0061, T7). It does not set the class: the run refuses
// the start when the host cannot give one, and fails when its evidence does not give one.
const classAsked = option('--class');
if (process.argv.includes('--class') && classAsked !== 'reference') throw new Error(`--class: "${classAsked}" is not reference, the only class that a run can ask for`);
// The label of the containers of this run. Each other value is another run (T1).
const runId = process.env.QA_RUN_ID || `latency-${randomUUID()}`;
// The database container (RFC 0061): CPUSET gives it those CPUs and no quota, unless CPU is also
// set. Without them, it has the project limits.
const cpuset = cpuList(option('--cpuset'));
const limits = { cpu: cpuQuota(option('--cpu'), cpuset, databaseLimits.cpu), memoryGiB: memorySize(option('--memory'), databaseLimits.memoryGiB), cpuset, cgroupParent: sliceName(option('--cgroup-parent')) };

// The validity limits, recorded before the first measurement (SOP 0006). Provisional.
const LIMITS = {
  paired_ratio_spread: 0.20,
  samples_per_percentile: 1000,
  client_delay_p95_ms: 1,
  load_generator_cpu: 0.90,
  lock_hold_deviation_ms: 10,
  paired_lock_hold_difference_ms: 10,
};
const WINDOW_MS = 3000;
const DRAIN_MS = 1000;
const WARMUP_MS = 1000;
const PREPARATION_MS = 5000;
const COMPARISON_MS = 90_000;
const LATENCY_FEATURE_MS = 12 * 60_000;
const ENGINE_ROUND_MS = 90_000;
const HOLD_MS = 250;

// The seven workload conditions of the whole-write rule.
const CONDITIONS = [
  { name: 'sequential', writers: 1, shared: true, hold: 0 },
  { name: 'own-aggregates-2', writers: 2, shared: false, hold: 0 },
  { name: 'own-aggregates-4', writers: 4, shared: false, hold: 0 },
  { name: 'shared-2', writers: 2, shared: true, hold: 0 },
  { name: 'shared-4', writers: 4, shared: true, hold: 0 },
  { name: 'shared-2-held', writers: 2, shared: true, hold: HOLD_MS },
  { name: 'shared-4-held', writers: 4, shared: true, hold: HOLD_MS },
];
const PAIRS = [['uncached', 'cached'], ['cached', 'uncached'], ['uncached', 'cached'], ['cached', 'uncached']];
const ROUNDS = [
  ['ajv-uncached', 'avro-uncached', 'ajv-cached', 'avro-cached'],
  ['avro-cached', 'ajv-cached', 'avro-uncached', 'ajv-uncached'],
  ['avro-uncached', 'ajv-uncached', 'avro-cached', 'ajv-cached'],
  ['ajv-cached', 'avro-cached', 'ajv-uncached', 'avro-uncached'],
];

const aggregatesOf = condition => condition.shared ? Array(condition.writers).fill('bench-shared') : Array.from({ length: condition.writers }, (_, index) => `bench-own-${index + 1}`);
const ALL_AGGREGATES = ['bench-shared', 'bench-own-1', 'bench-own-2', 'bench-own-3', 'bench-own-4'];
const WARM_AGGREGATES = ['bench-warm-1', 'bench-warm-2', 'bench-warm-3', 'bench-warm-4'];

// The payload sequences. Integers stay within Avro int bounds.
const flatPayload = n => ({ order_id: n, customer: `customer-${n % 100}`, padding: 'x'.repeat(100) });
const nestedPayload = n => ({ id: n % 2_000_000_000, customer: { id: n % 1000, name: `customer-${n % 100}` }, lines: [1, 2, 3].map(k => ({ sku: `sku-${(n + k) % 50}`, quantity: k })) });
const FLAT_SCHEMA = { type: 'object', required: ['order_id', 'customer', 'padding'], properties: { order_id: { type: 'integer' }, customer: { type: 'string' }, padding: { type: 'string' } }, additionalProperties: false };
const NESTED_JSON = { type: 'object', required: ['id', 'customer', 'lines'], additionalProperties: false, properties: { id: { type: 'integer', minimum: -2147483648, maximum: 2147483647 }, customer: { type: 'object', required: ['id', 'name'], additionalProperties: false, properties: { id: { type: 'integer', minimum: -2147483648, maximum: 2147483647 }, name: { type: 'string' } } }, lines: { type: 'array', items: { type: 'object', required: ['sku', 'quantity'], additionalProperties: false, properties: { sku: { type: 'string' }, quantity: { type: 'integer', minimum: -2147483648, maximum: 2147483647 } } } } } };
const NESTED_AVRO = { type: 'record', name: 'Order', fields: [{ name: 'id', type: 'int' }, { name: 'customer', type: { type: 'record', name: 'Customer', fields: [{ name: 'id', type: 'int' }, { name: 'name', type: 'string' }] } }, { name: 'lines', type: { type: 'array', items: { type: 'record', name: 'Line', fields: [{ name: 'sku', type: 'string' }, { name: 'quantity', type: 'int' }] } } }] };

// The open clients of the measurements. A deadline ends them, so their outstanding calls stop,
// and the run fails.
const open = new Set();
let canceled = false;
const opened = client =>
{
  open.add(client);
  client.on('error', () => undefined);
  return client;
};
const close = async client =>
{
  open.delete(client);
  await client.end().catch(() => undefined);
};
const deadline = (promise, ms, what) =>
{
  let timer;
  return Promise.race([promise, new Promise((_, reject) =>
  {
    timer = setTimeout(() =>
    {
      canceled = true;
      for (const client of open) close(client);
      reject(new Error(`deadline exceeded: ${what} (${ms} ms)`));
    }, ms);
  })]).finally(() => clearTimeout(timer));
};
const percentile = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : null;
const median = values => percentile([...values].sort((a, b) => a - b), 0.5);
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');

let container, admin, readCounters, device = null, readSignals = () => null;
const uri = database =>
{
  const address = new URL(container.getConnectionUri());
  address.pathname = `/${database}`;
  return address.toString();
};
const loginUri = (database, user) =>
{
  const address = new URL(uri(database));
  address.username = user;
  address.password = 'qa-only';
  return address.toString();
};
const connectAdmin = async () =>
{
  admin = new pg.Client({ connectionString: uri('postgres'), statement_timeout: 600_000 });
  await admin.connect();
};
const cronDatabase = async name =>
{
  await admin.query(`ALTER SYSTEM SET cron.database_name = '${name}';`);
  await admin.end();
  await container.restart();
  await connectAdmin();
};

// The template databases: bench_ajv for the whole-write rule and the Ajv engine, bench_avro
// for the Avro engine. Both have the same aggregate names, with contract version 1.0.
async function prepareTemplates()
{
  await connectAdmin();
  await cronDatabase('bench_base');
  for (const [directory, target] of [['build/init', 'init'], ['migrations', 'migrations']])
  {
    for (const file of sqlFiles(directory))
    {
      const result = await container.exec(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'bench_admin', '-d', 'bench_base', '-f', `/qa/${target}/${file.slice(directory.length + 1)}`]);
      if (result.exitCode) throw new Error(`${file}: initialization failed\n${result.output}`);
    }
  }
  // The time of each WAL flush (RFC 0061, T2), only when the clock is fast enough (T3). The
  // setting is of this container, and the restart of cronDatabase loads it.
  const loop = await container.exec(['sh', '-c', 'PATH="$PATH:$(pg_config --bindir)" pg_test_timing -d 1']);
  walTiming = { loop_ns: loop.exitCode ? null : timingLoopNs(loop.output), limit_ns: TIMING_LOOP_NS };
  if (walTiming.loop_ns !== null && walTiming.loop_ns <= TIMING_LOOP_NS) await admin.query("ALTER SYSTEM SET track_wal_io_timing = 'on';");
  await cronDatabase('postgres');
  // pg_walinspect reads the WAL of the cluster for the test of the checkpoint before each
  // window (item 17). It is in the database postgres, so the templates and copies stay the same.
  // A failure gives the error in each WAL record of a window and in the report, not a failed
  // run. The SQL names the schema public, so the extension goes there.
  walinspectError = await admin.query('CREATE EXTENSION IF NOT EXISTS pg_walinspect WITH SCHEMA public;').then(() => null, error => error.message);
  walIoTiming = (await admin.query("SELECT\n  pg_catalog.current_setting('track_wal_io_timing') AS setting;")).rows[0].setting;
  const { rows: [{ keys }] } = await admin.query("SELECT\n  COUNT(DISTINCT pg_catalog.hashtextextended (aggregate, 0))::INTEGER AS keys\nFROM\n  pg_catalog.unnest ($1::TEXT[]) AS aggregate;", [ALL_AGGREGATES]);
  if (keys !== ALL_AGGREGATES.length) throw new Error('two benchmark aggregates share an advisory lock key');
  await admin.query("CREATE ROLE bench_writer LOGIN PASSWORD 'qa-only' IN ROLE writer_log;");
  // The observer reads the log and the locks, and has no other permission.
  await admin.query("CREATE ROLE bench_observer LOGIN PASSWORD 'qa-only';");
  // The sampler of the cause search reads the state and the wait event of each backend, which
  // needs pg_read_all_stats (item 17). It reads no table.
  await admin.query("CREATE ROLE bench_sampler LOGIN PASSWORD 'qa-only' IN ROLE pg_read_all_stats;");
  for (const [engine, schema, format, flat] of [['ajv', NESTED_JSON, 'json-schema', true], ['avro', NESTED_AVRO, 'avro', false]])
  {
    await admin.query(`CREATE DATABASE bench_${engine} TEMPLATE bench_base STRATEGY FILE_COPY;`);
    const client = new pg.Client({ connectionString: uri(`bench_${engine}`) });
    await client.connect();
    try
    {
      await createOwnerFixture(client, 'bench_writer');
      await client.query("GRANT SELECT ON log TO bench_observer;");
      for (const aggregate of [...ALL_AGGREGATES, ...WARM_AGGREGATES])
      {
        // The whole-write rule uses the flat object contract, version 1.0 of event "created".
        if (flat) await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', $1::JSONB);", [JSON.stringify({ aggregate, event: 'created', schema: FLAT_SCHEMA })]);
        await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', $1::JSONB);", [JSON.stringify({ aggregate, event: 'nested', format, schema })]);
      }
      await client.query("ANALYZE;");
    }
    finally
    {
      await client.end();
    }
  }
}

// The uncached design: contract_validate removes the cache entry before each lookup.
async function makeUncached(client)
{
  const { rows: [{ definition }] } = await client.query("SELECT\n  pg_catalog.pg_get_functiondef('contract_validate(text,text,text,jsonb,boolean)'::REGPROCEDURE) AS definition;");
  const lookup = 'let validate = globalThis.cachedSchemaValidators.get(key);';
  if (definition.split(lookup).length !== 2) throw new Error('contract_validate changed: update the uncached design of qa/latency.js');
  await client.query(definition.replace(lookup, `globalThis.cachedSchemaValidators.delete(key);\n${lookup}`));
}

// The counters before the window and after the drain, for the cause search (item 17): the
// database cgroup, the host (with no span, RFC 0072) and the checkpointer.
// The counts are BIGINT, which pg gives as text, so they are cast to numbers.
const CHECKPOINTER = "SELECT\n  num_timed::FLOAT8 AS num_timed,\n  num_requested::FLOAT8 AS num_requested,\n  num_done::FLOAT8 AS num_done,\n  write_time,\n  sync_time,\n  buffers_written::FLOAT8 AS buffers_written\nFROM\n  pg_catalog.pg_stat_checkpointer;";
// The WAL position, the last checkpoint (pg_control_checkpoint, a resolution of 1 s, on the
// server clock) and the WAL counters of pg_stat_wal and pg_stat_io. PostgreSQL 18 has no
// wal_sync in pg_stat_wal: the WAL rows of pg_stat_io give the syncs.
const WAL = "SELECT\n  pg_catalog.pg_current_wal_insert_lsn()::TEXT AS lsn,\n  c.redo_lsn::TEXT AS redo_lsn,\n  c.checkpoint_time,\n  EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - c.checkpoint_time)::FLOAT8 AS checkpoint_age_s,\n  pg_catalog.pg_wal_lsn_diff(pg_catalog.pg_current_wal_insert_lsn(), c.redo_lsn)::FLOAT8 AS bytes_since_redo,\n  w.wal_records::FLOAT8 AS wal_records,\n  w.wal_fpi::FLOAT8 AS wal_fpi,\n  w.wal_bytes::FLOAT8 AS wal_bytes,\n  w.wal_buffers_full::FLOAT8 AS wal_buffers_full,\n  i.writes,\n  i.write_time,\n  i.fsyncs,\n  i.fsync_time\nFROM\n  pg_catalog.pg_control_checkpoint() AS c,\n  pg_catalog.pg_stat_wal AS w,\n  (\n    SELECT\n      SUM(s.writes)::FLOAT8 AS writes,\n      SUM(s.write_time)::FLOAT8 AS write_time,\n      SUM(s.fsyncs)::FLOAT8 AS fsyncs,\n      SUM(s.fsync_time)::FLOAT8 AS fsync_time\n    FROM\n      pg_catalog.pg_stat_io AS s\n    WHERE\n      s.object = 'wal') AS i;";
let walIoTiming = null;
let walTiming = null;
let walinspectError = null;
async function windowCounters(client)
{
  const { rows: [checkpointer] } = await client.query(CHECKPOINTER);
  // A failed read of the WAL gives its error: a record never fails the run.
  const wal = await client.query(WAL).then(({ rows: [row] }) => ({ ...row, checkpoint_time: row.checkpoint_time?.toISOString() ?? null }), error => ({ error: error.message }));
  return { database: await readCounters(), host: hostCounters(limits, { span: false }), checkpointer, wal, signals: readSignals() };
}
// The change of each number from before to after, or null when one value is not a number.
const changes = (before, after) => Object.fromEntries(Object.keys(after ?? {}).filter(key => typeof after[key] === 'number' || typeof before?.[key] === 'number').map(key => [key, typeof after[key] === 'number' && typeof before?.[key] === 'number' ? after[key] - before[key] : null]));
function windowChanges(before, after)
{
  const pressure = Object.fromEntries(['cpu', 'io', 'memory'].map(kind => [kind, changes(before.host.pressure?.[kind], after.host.pressure?.[kind])]));
  return { database: changes(before.database, after.database), host_pressure: pressure, checkpointer: changes(before.checkpointer, after.checkpointer), wal: walChanges(before.wal, after.wal, walIoTiming === 'on') };
}
// The full-page images of blocks of the database copy, read after the drain with pg_walinspect
// over the whole WAL range of the window (whole). $4 gives no commit marks: the marks 1, K and
// 2 × K are removed (RFC 0061, "Test of the checkpoint before each window"). The write of a
// writer runs in a subtransaction, so its commit record does not match the IDs of its blocks.
// For the same cause, the commits column counts only the other work on the copy, not the
// commits of the writers. The images and the bytes do not use the match, so they are valid. The
// plan with no nested loop reads the range in about 50 ms for 4000 commits. The limit of 2 s for
// each read keeps 8 windows within the comparison deadline: 16 reads take at most 32 s, and the
// 8 windows of a comparison of 2026-12-23 took 35 s of 90 s.
const WAL_RANGE = "WITH blocks AS MATERIALIZED (\n  SELECT\n    b.start_lsn,\n    b.xid,\n    b.block_fpi_length\n  FROM\n    public.pg_get_wal_block_info($1::PG_LSN, $2::PG_LSN, FALSE) AS b\n  WHERE\n    b.reldatabase = (\n      SELECT\n        d.oid\n      FROM\n        pg_catalog.pg_database AS d\n      WHERE\n        d.datname = $3)),\ncommits AS MATERIALIZED (\n  SELECT\n    r.end_lsn,\n    ROW_NUMBER() OVER (ORDER BY r.start_lsn) AS n\n  FROM\n    public.pg_get_wal_records_info($1::PG_LSN, $2::PG_LSN) AS r\n  WHERE\n    r.resource_manager = 'Transaction'\n    AND r.record_type LIKE 'COMMIT%'\n    AND r.xid IN (\n      SELECT\n        xid\n      FROM\n        blocks)),\nmarks AS (\n  SELECT\n    FALSE AS whole,\n    c.n::INTEGER AS commits,\n    c.end_lsn\n  FROM\n    commits AS c\n  WHERE\n    c.n = ANY ($4::INTEGER[])\n  UNION ALL\n  SELECT\n    TRUE,\n    (\n      SELECT\n        COUNT(*)\n      FROM\n        commits)::INTEGER,\n    $2::PG_LSN)\nSELECT\n  m.whole,\n  m.commits,\n  m.end_lsn::TEXT AS end_lsn,\n  pg_catalog.pg_wal_lsn_diff(m.end_lsn, $1::PG_LSN)::FLOAT8 AS wal_bytes,\n  (COUNT(b.start_lsn) FILTER (WHERE b.block_fpi_length > 0))::INTEGER AS fpi,\n  COALESCE(SUM(b.block_fpi_length), 0)::FLOAT8 AS fpi_bytes\nFROM\n  marks AS m\n  LEFT JOIN blocks AS b ON b.start_lsn < m.end_lsn\nGROUP BY\n  m.whole,\n  m.commits,\n  m.end_lsn\nORDER BY\n  m.end_lsn,\n  m.whole;";
// The WAL record of one window. before and after: the WAL reads of windowCounters. The range
// from the redo position of the last checkpoint to the window start gives the images of the
// preparation before the window: the statistics, the warm-up and the priming. A failed read
// gives its error: a record never fails the run.
async function walRecord(database, before, after)
{
  if (typeof before?.lsn !== 'string' || typeof after?.lsn !== 'string') return { whole: null, before_window: null, read_ms: null, error: 'no WAL position' };
  const start = performance.now();
  try
  {
    await admin.query('BEGIN;');
    await admin.query("SET LOCAL statement_timeout = '2s';");
    await admin.query('SET LOCAL enable_nestloop = off;');
    const { rows: [whole] } = await admin.query(WAL_RANGE, [before.lsn, after.lsn, database, []]);
    const { rows: [warm] } = await admin.query(WAL_RANGE, [before.redo_lsn, before.lsn, database, []]);
    await admin.query('COMMIT;');
    return { whole: whole ?? null, before_window: warm ?? null, read_ms: performance.now() - start, error: null };
  }
  catch (error)
  {
    await admin.query('ROLLBACK;').catch(() => undefined);
    return { whole: null, before_window: null, read_ms: performance.now() - start, error: error.message };
  }
}
// The state, the wait event, the blocking backends and the locks of each backend of the
// database copy, read by the sampler while a call is late.
const SAMPLE = "SELECT\n  a.pid,\n  a.backend_type,\n  a.state,\n  a.wait_event_type,\n  a.wait_event,\n  pg_catalog.pg_blocking_pids(a.pid) AS blocking_pids,\n  (\n    SELECT\n      pg_catalog.json_agg(pg_catalog.json_build_object('locktype', l.locktype, 'mode', l.mode, 'granted', l.granted, 'waitstart', l.waitstart, 'relation', l.relation, 'objid', l.objid, 'transactionid', l.transactionid))\n    FROM\n      pg_catalog.pg_locks AS l\n    WHERE\n      l.pid = a.pid\n  ) AS locks\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  (a.pid = ANY ($1::INTEGER[])\n    OR a.datname = pg_catalog.current_database())\n  AND a.pid <> pg_catalog.pg_backend_pid();";

// The counters of the device of the database, on the host (RFC 0061, T2), or null.
const readDisk = () =>
{
  if (!device) return null;
  try
  {
    return diskCounters(readFileSync('/proc/diskstats', 'utf8'), device);
  }
  catch
  {
    return null;
  }
};
// A backend keeps its counters of pg_stat_io for up to 1 s. This call reports them at its end, so
// the change of a window has the flushes of that window only. It runs outside the window.
const reportStatistics = writers => Promise.all(writers.map(writer => writer.query('SELECT\n  pg_catalog.pg_stat_force_next_flush();')));

let copies = 0;
// Every checked measurement, so a failed run still reports the measurements before it.
const completed = [];
// One measurement: a fresh database, warmed and primed writers, one window, the drain.
async function measure({ template, condition, design, event, payload, engine })
{
  const database = `bench_run_${++copies}`;
  await deadline(admin.query(`CREATE DATABASE ${database} TEMPLATE ${template} STRATEGY FILE_COPY;`), PREPARATION_MS, `copy of ${template}`);
  // The setup client owns the database copy. The observer has only its read permissions.
  const setup = opened(new pg.Client({ connectionString: uri(database) }));
  const observer = opened(new pg.Client({ connectionString: loginUri(database, 'bench_observer') }));
  const sampler = opened(new pg.Client({ connectionString: loginUri(database, 'bench_sampler') }));
  const writers = [];
  let holder;
  try
  {
    await deadline(Promise.all([setup.connect(), observer.connect(), sampler.connect()]), PREPARATION_MS, 'setup, observer and sampler connections');
    if (design === 'uncached') await deadline(makeUncached(setup), PREPARATION_MS, 'uncached design');
    await deadline(setup.query('ANALYZE;'), PREPARATION_MS, 'statistics');
    const aggregates = aggregatesOf(condition);
    for (let index = 0; index < condition.writers; index++)
    {
      const writer = opened(new pg.Client({ connectionString: loginUri(database, 'bench_writer'), statement_timeout: 1000, lock_timeout: 750 }));
      await deadline(writer.connect(), PREPARATION_MS, 'writer connection');
      writer.aggregate = aggregates[index];
      writer.owner = ownerContext(writer);
      writers.push(writer);
    }
    const append = (writer, aggregate, body) => writer.query("CALL log_insert_with_retry ($1, '1', $2, '1.0', $3::JSONB, NULL);", [aggregate, event, JSON.stringify(body)]);
    // Warm-up on separate aggregates, so the measured aggregates start equal.
    let n = 0;
    await deadline(Promise.all(writers.map(async (writer, index) =>
    {
      const ends = performance.now() + WARMUP_MS;
      while (performance.now() < ends) await append(writer, WARM_AGGREGATES[index], payload(n++));
    })), PREPARATION_MS, 'warm-up');
    // Priming, one writer at a time: an append to the measured aggregate that rolls back.
    for (const writer of writers)
    {
      await deadline((async () =>
      {
        await writer.query('BEGIN;');
        await append(writer, writer.aggregate, payload(0));
        await writer.query('ROLLBACK;');
      })(), PREPARATION_MS, 'priming');
      const key = `${writer.aggregate}\\u001f${event}\\u001f1.0`;
      const state = await writer.owner.run(`(() => { const cached = globalThis.cachedSchemaValidators?.has('${key}') === true; const prepared = globalThis.preparedAvroValidators?.get('${key}'); globalThis.benchPrepared = prepared; return { cached, prepared: prepared !== undefined }; })()`);
      if (design === 'cached' && !state.cached) throw new Error(`an unprimed cached writer: ${writer.aggregate}`);
      if (engine === 'avro' && !state.prepared) throw new Error(`the Avro type of ${writer.aggregate} is not prepared before the window`);
    }
    await deadline(setup.query('ANALYZE;'), PREPARATION_MS, 'statistics');
    // The fixture lock of the held conditions, taken before the barrier.
    if (condition.hold)
    {
      holder = opened(new pg.Client({ connectionString: loginUri(database, 'bench_observer') }));
      await deadline(holder.connect(), PREPARATION_MS, 'lock holder connection');
      await holder.query('BEGIN;');
      await holder.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('bench-shared', 0));");
    }
    const results = writers.map(() => ({ latencies: [], delays: [], ids: [], drained: 0, late: 0, failed: 0, canceled: 0, errors: [], pending: false }));
    let sequence = 1;
    await deadline(reportStatistics(writers), PREPARATION_MS, 'WAL counters before the window');
    const countersBefore = await deadline(windowCounters(sampler), PREPARATION_MS, 'counters before the window');
    // Each call of the window, with its times in ms from the start (qa/latency-core.js).
    const calls = [];
    const samples = [];
    // The reads of the device: each 10 ms, and at the end of each late call.
    const reads = [];
    const disk = { read_ms: 0 };
    const diskRead = at =>
    {
      const began = performance.now();
      const counters = readDisk();
      if (counters) reads.push({ at_ms: at, ...counters });
      disk.read_ms += performance.now() - began;
    };
    const pids = writers.map(writer => writer.processID);
    let sampling = null;
    let samplerErrors = 0;
    const loopDelay = monitorEventLoopDelay({ resolution: 1 });
    loopDelay.enable();
    const startedAt = new Date().toISOString();
    const cpuStart = process.cpuUsage();
    const start = performance.now();
    diskRead(0);
    // While a call is late, the sampler reads the backends each 10 ms, at most 100 times. A
    // window with no late call gets only the timer.
    const timer = setInterval(() =>
    {
      const now = performance.now() - start;
      diskRead(now);
      if (sampling || samples.length >= MAX_SAMPLES || !calls.some(entry => entry.ended === null && lateAt(entry, now, condition.hold || null))) return;
      sampling = sampler.query(SAMPLE, [pids]).then(({ rows }) =>
      {
        samples.push({ at_ms: now, read_ms: performance.now() - start - now, backends: rows.map(row => ({ ...row, writer: pids.includes(row.pid) ? pids.indexOf(row.pid) : null })) });
      }, () =>
      {
        samplerErrors++;
      }).finally(() =>
      {
        sampling = null;
      });
    }, SAMPLE_INTERVAL_MS);
    const windowEnd = start + WINDOW_MS;
    const drainEnd = windowEnd + DRAIN_MS;
    let lockHold = null;
    let waited = null;
    let releaseError = null;
    const release = condition.hold ? (async () =>
    {
      await new Promise(done => setTimeout(done, HOLD_MS / 2));
      const pids = writers.map(writer => writer.processID);
      waited = (await observer.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  pg_catalog.pg_locks\nWHERE\n  locktype = 'advisory'\n  AND NOT granted\n  AND pid = ANY ($1);", [pids])).rows[0].count;
      await new Promise(done => setTimeout(done, Math.max(0, start + HOLD_MS - performance.now())));
      await holder.query('ROLLBACK;');
      lockHold = performance.now() - start;
    })().catch(error =>
    {
      releaseError = error;
    }) : Promise.resolve();
    // The shared start barrier: every loop starts at the same instant.
    const loops = writers.map(async (writer, index) =>
    {
      const result = results[index];
      let last = null;
      while (performance.now() < windowEnd && !canceled)
      {
        const submitted = performance.now();
        if (last !== null) result.delays.push(submitted - last);
        const body = payload(sequence++);
        result.pending = true;
        const entry = { writer: index, submitted: submitted - start, ended: null, error: null };
        calls.push(entry);
        try
        {
          const { rows: [{ event_id: id }] } = await append(writer, writer.aggregate, body);
          result.pending = false;
          const completed = performance.now();
          entry.ended = completed - start;
          if (lateAt(entry, entry.ended)) diskRead(entry.ended);
          if (completed <= windowEnd)
          {
            result.latencies.push(completed - submitted); result.ids.push(id);
          }
          else if (completed <= drainEnd)
          {
            result.drained++; result.ids.push(id);
          }
          else
          {
            result.late++; result.ids.push(id);
          }
          last = performance.now();
        }
        catch (error)
        {
          result.pending = false;
          entry.ended = performance.now() - start;
          diskRead(entry.ended);
          entry.error = error.code ?? error.message;
          // 57014: the statement timeout canceled the call.
          if (error.code === '57014') result.canceled++;
          else result.failed++;
          result.errors.push(error.code ?? error.message);
          last = performance.now();
        }
      }
    });
    await Promise.race([Promise.allSettled(loops), new Promise(done => setTimeout(done, Math.max(0, drainEnd - performance.now())))]);
    const cpu = process.cpuUsage(cpuStart);
    const cpuElapsed = performance.now() - start;
    clearInterval(timer);
    diskRead(cpuElapsed);
    await sampling;
    loopDelay.disable();
    const unfinished = results.filter(result => result.pending).length;
    // The end of its connection gives an unfinished call an error that is not its cause, so the
    // attribution reads the call as it was at the end of the drain.
    const openCalls = new Set(calls.filter(entry => entry.ended === null));
    // An unfinished call ends with its connection, before the checks.
    if (unfinished) await Promise.allSettled(writers.map(close));
    await Promise.allSettled(loops);
    await release;
    if (releaseError) throw releaseError;
    if (!unfinished) await deadline(reportStatistics(writers), PREPARATION_MS, 'WAL counters after the drain');
    const countersAfter = await deadline(windowCounters(sampler), PREPARATION_MS, 'counters after the drain');
    // The WAL record of the window (item 17).
    const wal = { writers: condition.writers, before: countersBefore.wal, after: countersAfter.wal, ...await walRecord(database, countersBefore.wal, countersAfter.wal) };
    // The cause search (item 17): the late and failed calls, the class of the window, and the
    // long events with their blockers. An unfinished call counts to the end of the drain.
    const search = { shared: condition.shared, release: lockHold, end: WINDOW_MS + DRAIN_MS };
    // The attribution of the long events to the disk (RFC 0061, T4).
    const changesOfWindow = windowChanges(countersBefore, countersAfter);
    const deviceChange = reads.length ? diskChange(reads[0], reads.at(-1)) : null;
    const ownBytes = changesOfWindow.database.io_write_bytes;
    const ownShare = deviceChange?.write_bytes > 0 && typeof ownBytes === 'number' ? ownBytes / deviceChange.write_bytes : null;
    const attribution = attributeWindow(calls.map(entry => openCalls.has(entry) ? { ...entry, ended: null, error: null } : entry), samples, reads, { ...search, ownShare });
    const { fsyncs, fsync_time: fsyncMs } = changesOfWindow.wal;
    const others = countersBefore.signals && countersAfter.signals ? signalInterval(countersBefore.signals, countersAfter.signals) : null;
    const recorded = calls.filter(entry => entry.error !== null || entry.ended === null || lateCalls([entry], search).length);
    const elapsed = (Math.min(performance.now(), windowEnd) - start) / 1000;
    // Every reported successful append has exactly one committed event in its aggregate.
    for (const [index, result] of results.entries())
    {
      const { rows: [{ count }] } = await observer.query('SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  event_id = ANY ($1::NUMERIC[])\n  AND aggregate = $2;', [result.ids, writers[index].aggregate]);
      if (count !== result.ids.length) throw new Error(`the observer found ${count} committed events for ${result.ids.length} reported appends of writer ${index + 1}`);
    }
    // Nothing compiled in the window: no Ajv compiler in the backend, and the same prepared Avro type.
    for (const writer of unfinished ? [] : writers)
    {
      const same = await writer.owner.run(`(() => typeof globalThis.ajvCompiler === 'undefined' && globalThis.preparedAvroValidators?.get('${writer.aggregate}\\u001f${event}\\u001f1.0') === globalThis.benchPrepared)()`);
      if (!same) throw new Error(`a schema was compiled during the window of ${writer.aggregate}`);
    }
    const latencies = results.flatMap(result => result.latencies).sort((a, b) => a - b);
    const delays = results.flatMap(result => result.delays).sort((a, b) => a - b);
    const round = values => values.map(value => Math.round(value * 1000) / 1000);
    const sample = p => latencies.length >= LIMITS.samples_per_percentile ? percentile(latencies, p) : 'insufficient samples';
    return {
      design, engine, database,
      throughput: latencies.length / elapsed,
      successes: latencies.length,
      per_writer: results.map(result => result.latencies.length),
      latency_ms: { p50: sample(0.5), p95: sample(0.95), p99: sample(0.99), samples: latencies.length },
      drained: results.reduce((sum, result) => sum + result.drained, 0),
      late: results.reduce((sum, result) => sum + result.late, 0),
      failed: results.reduce((sum, result) => sum + result.failed, 0),
      canceled: results.reduce((sum, result) => sum + result.canceled, 0),
      errors: [...new Set(results.flatMap(result => result.errors))],
      unfinished,
      client_delay_p95_ms: percentile(delays, 0.95),
      load_generator_cpu: (cpu.user + cpu.system) / 1000 / cpuElapsed,
      lock_hold_ms: lockHold,
      lock_waiters: waited,
      zero_writer: results.some(result => result.latencies.length === 0),
      started_at: startedAt,
      late_calls: recorded,
      window_class: windowClass(calls, samples, search),
      long_events: longEvents(calls, samples, search).map(({ writer, submitted, ended, error, class: cls, blocker }) => ({ writer, submitted, ended, error, class: cls, blocker })),
      sampler: { samples: samples.length, errors: samplerErrors, pids, records: samples },
      disk: {
        limited: attribution.disk_limited, failure_limited: attribution.failure_disk_limited, events: attribution.events,
        wal_fsyncs: fsyncs, wal_fsync_ms: fsyncMs, wal_mean_fsync_ms: fsyncs > 0 && fsyncMs !== null ? fsyncMs / fsyncs : null,
        device: deviceChange, own_write_share: ownShare, reads: reads.length, read_ms: disk.read_ms,
        others: others && { ms: others.ms, writes: others.s3, cpu: others.s4 },
      },
      window_changes: { ...changesOfWindow, event_loop_delay_max_ms: loopDelay.max / 1e6 },
      wal,
      // The raw samples, in milliseconds, for each writer.
      raw: { latencies_ms: results.map(result => round(result.latencies)), client_delays_ms: results.map(result => round(result.delays)) },
    };
  }
  finally
  {
    await Promise.allSettled([holder, ...writers, observer, sampler, setup].filter(Boolean).map(close));
    if (!canceled) await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`);
  }
}

// The validity checks of one comparison. Each failed check makes it inconclusive.
function validity(measurements, ratios, condition)
{
  const reasons = [];
  const middle = median(ratios);
  if (ratios.some(ratio => !Number.isFinite(ratio)) || measurements.some(m => m.successes === 0 || m.zero_writer)) reasons.push('zero successful writes');
  else if ((Math.max(...ratios) - Math.min(...ratios)) / middle > LIMITS.paired_ratio_spread) reasons.push('paired ratio spread above 20 %');
  if (measurements.some(m => m.client_delay_p95_ms > LIMITS.client_delay_p95_ms)) reasons.push('p95 client delay above 1 ms');
  if (measurements.some(m => m.load_generator_cpu >= LIMITS.load_generator_cpu)) reasons.push('load generator at 90 % of one core or more');
  if (measurements.some(m => m.disk.limited)) reasons.push('a long event limited by the disk (RFC 0061, T4)');
  if (condition.hold)
  {
    if (measurements.some(m => Math.abs(m.lock_hold_ms - HOLD_MS) > LIMITS.lock_hold_deviation_ms)) reasons.push('lock hold more than 10 ms from 250 ms');
    for (let index = 0; index + 1 < measurements.length; index += 2)
    {
      if (Math.abs(measurements[index].lock_hold_ms - measurements[index + 1].lock_hold_ms) > LIMITS.paired_lock_hold_difference_ms) reasons.push('paired lock holds differ by more than 10 ms');
    }
  }
  return { conclusive: reasons.length === 0, reasons: [...new Set(reasons)] };
}

function checkMeasurement(m, condition)
{
  completed.push(m);
  // The cause goes with the error. A failure that the disk explains stays a failure (T5).
  if (m.failed || m.canceled || m.unfinished) throw Object.assign(new Error(`write failures in the valid workload: ${m.failed} failed, ${m.canceled} canceled, ${m.unfinished} unfinished (${m.errors.join(', ')})${m.disk.failure_limited ? ', each one limited by the disk (RFC 0061, T4)' : ''}`), { disk_limited: m.disk.failure_limited === true });
  if (condition.hold && !(m.lock_waiters > 0)) throw new Error('no writer waited for the held aggregate lock');
}

async function wholeWrites()
{
  const comparisons = [];
  for (const condition of CONDITIONS)
  {
    console.log(`Whole writes: ${condition.name}`);
    const comparison = await deadline((async () =>
    {
      const measurements = [];
      const ratios = [];
      for (const pair of PAIRS)
      {
        const done = {};
        for (const design of pair)
        {
          done[design] = await measure({ template: 'bench_ajv', condition, design, event: 'created', payload: flatPayload, engine: 'ajv' });
          checkMeasurement(done[design], condition);
          measurements.push(done[design]);
        }
        ratios.push(done.cached.throughput / done.uncached.throughput);
      }
      return { condition, measurements, paired_ratios: ratios, median_ratio: median(ratios), min_ratio: Math.min(...ratios), max_ratio: Math.max(...ratios), ...validity(measurements, ratios, condition) };
    })(), COMPARISON_MS, `comparison ${condition.name}`);
    comparisons.push(comparison);
  }
  return comparisons;
}

async function engines()
{
  const workloads = [];
  for (const condition of CONDITIONS)
  {
    console.log(`Engines: ${condition.name}`);
    const rounds = [];
    for (const order of ROUNDS)
    {
      const round = await deadline((async () =>
      {
        const done = {};
        for (const name of order)
        {
          const [engine, design] = name.split('-');
          done[name] = await measure({ template: `bench_${engine}`, condition, design, event: 'nested', payload: nestedPayload, engine });
          checkMeasurement(done[name], condition);
        }
        return done;
      })(), ENGINE_ROUND_MS, `engine round of ${condition.name}`);
      rounds.push(round);
    }
    const pairs = design => rounds.map(round => [round[`ajv-${design}`], round[`avro-${design}`]]);
    const engineRatios = pairs('cached').map(([ajv, avro]) => avro.throughput / ajv.throughput);
    const cacheRatios = engine => rounds.map(round => round[`${engine}-cached`].throughput / round[`${engine}-uncached`].throughput);
    const cached = rounds.flatMap(round => [round['ajv-cached'], round['avro-cached']]);
    workloads.push({
      condition,
      rounds,
      engine_ratios: engineRatios,
      median_engine_ratio: median(engineRatios), min_engine_ratio: Math.min(...engineRatios), max_engine_ratio: Math.max(...engineRatios),
      cache_ratios: { ajv: cacheRatios('ajv'), avro: cacheRatios('avro') },
      // The uncached controls have the same validity checks, for each engine.
      cache_validity: Object.fromEntries(['ajv', 'avro'].map(engine => [engine, validity(rounds.flatMap(round => [round[`${engine}-cached`], round[`${engine}-uncached`]]), cacheRatios(engine), condition)])),
      ...validity(cached, engineRatios, condition),
    });
  }
  return workloads;
}

const versions = async () =>
{
  const client = new pg.Client({ connectionString: uri('bench_ajv') });
  await client.connect();
  try
  {
    const row = (await client.query("SELECT\n  pg_catalog.version() AS postgresql,\n  (\n    SELECT\n      extversion\n    FROM\n      pg_extension\n    WHERE\n      extname = 'plv8'\n  ) AS plv8,\n  pg_catalog.current_setting('shared_buffers') AS shared_buffers,\n  pg_catalog.current_setting('max_connections') AS max_connections,\n  pg_catalog.current_setting('jit') AS jit;")).rows[0];
    return row;
  }
  finally
  {
    await client.end();
  }
};

const startedAt = performance.now();
// The cancel lines of the server log with their CONTEXT and STATEMENT lines, and the last 200
// checkpoint lines, for the cause search (item 17). Each read keeps its last 200 lines. A wait
// below deadlock_timeout (1 s) writes no lock line.
const serverRecord = async () =>
{
  try
  {
    const { cancels } = serverEvents(await serverLog(container, /canceling statement|lock timeout|deadlock detected|CONTEXT:|STATEMENT:|DETAIL:|^\t/u));
    const { checkpoints } = serverEvents(await serverLog(container, /checkpoint (starting|complete)/u));
    return { cancels, checkpoints };
  }
  catch (error)
  {
    return { error: error.message };
  }
};
// The environment block and its reader stay outside the try, so a failed run keeps them.
const source = () => runCommit(process.env, args => execFileSync('git', args, { encoding: 'utf8' }));
let report, checks, environmentBlock, environment, watch, signalsStart = null;
// The raw samples make the report large, so it has no indentation.
const save = () =>
{
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(report));
};
// The evidence of the class at the end of the run, and the trust block of the report (T1). The
// records of a failed run stay, but it has the class "none".
const judge = async failure =>
{
  const watched = watch ? await watch.stop() : { neighbors: null, error: 'the run stopped before the watch' };
  const block = report.environment;
  const signalsEnd = signalsStart ? readSignals() : null;
  const interval = signalsStart && signalsEnd ? signalInterval(signalsStart, signalsEnd) : null;
  const outcome = runStatus({ failure, problems: block.problems ?? [], diskLimitedWindows: completed.filter(m => m.disk.limited).length });
  report.status = outcome.status;
  report.trust = trust({
    status: outcome.status, completed: failure === null, problems: block.problems ?? null,
    isolation: block.isolation ?? null, isolation_end: block.isolation_end?.label ?? null,
    generator: block.generator ? { label: block.generator.label, shared: block.generator.shared } : null,
    neighbors: watched.neighbors, neighbors_error: watched.error, dirty: report.dirty ?? null,
    neighbor_cpu_share: block.neighbors?.neighbor_cpu_share ?? null, package_throttles_per_minute: block.neighbors?.package_throttles_per_minute ?? null,
    other_writes_per_10s: writesPer10s(interval),
    unmeasured_windows: completed.filter(m => m.disk.wal_fsync_ms === null || m.disk.device === null).length,
  });
  return outcome;
};
const printTrust = () =>
{
  const { trust: { class: cls, reasons }, status } = report;
  console.log(`Status: ${status}. Class: ${cls}${reasons.length ? ` (${reasons.join('; ')})` : ''}`);
  completed.forEach((m, index) =>
  {
    if (m.disk.limited) console.log(`DISK-LIMITED: measurement ${index + 1} (${m.engine} ${m.design}, started ${m.started_at})`);
  });
};
try
{
  if (baselineFile && resolve(baselineFile) === resolve(output)) throw new Error('the baseline is also the output file: give another OUTPUT');
  // The baseline is read once, and checked unchanged at the end.
  const baseline = baselineFile ? { file: baselineFile, sha256: hash(baselineFile), report: JSON.parse(readFileSync(baselineFile, 'utf8')) } : null;
  // The checks before the database starts (SOP 0019). A failed check writes a report with its
  // reasons, and starts no database.
  checks = await preflight(limits);
  if (checks.problems.length) throw new Error(`the checks before the start failed: ${checks.problems.join('; ')}`);
  watch = await watchNeighbors(runId);
  if (classAsked)
  {
    const { neighbors } = watch.now();
    const reasons = referenceRefusal({ isolation: checks.isolation.label, generator: generatorRecord(expand(limits.cpuset) ?? []), neighbors, dirty: source().dirty });
    if (reasons.length) throw new Error(`a reference is not possible now: ${reasons.join('; ')}. Start again when the cause is gone, or run without CLASS=reference for an upper bound`);
  }
  container = await databaseContainer('eventlog-qa-postgres:local', limits, { database: 'bench_base', username: 'bench_admin', password: 'qa-only' })
    .withLabels({ 'eventlog.qa.run': runId })
    .withStartupTimeout(120000)
    // The setting on the command line would win over ALTER SYSTEM, so pg_cron moves with ALTER SYSTEM.
    .withCommand(['postgres'])
    .withCopyDirectoriesToContainer([{ source: resolve('build/init'), target: '/qa/init' }, { source: resolve('migrations'), target: '/qa/migrations' }]).start();
  const containerRecord = await verifyDatabaseContainer(container.getId(), limits);
  await prepareTemplates();
  // The environment at the start (RFC 0061). A run whose configuration differs from the limits
  // stops before a measurement. The counters come from the host, or from the database when the
  // host files are not visible (issue #17).
  readCounters = counterReader({ id: container.getId(), cgroupParent: limits.cgroupParent, client: admin });
  const directory = cgroupDirectory(container.getId(), limits.cgroupParent);
  if (directory) device = databaseDevice(readFileSync(join(directory, 'io.stat'), 'utf8'));
  environment = async () => ({ host: hostCounters(limits), database: await readCounters() });
  const environmentStart = await environment();
  environmentBlock = { settings: hostSettings(limits), container: containerRecord, preflight: checks, isolation: checks.isolation.label, generator: generatorRecord(expand(limits.cpuset) ?? []), start: environmentStart };
  // The CPU time and the writes of the other cgroups (S3 and S4 of RFC 0065). They need the slice.
  const generatorDirectory = environmentBlock.generator.cgroup ? join(cgroupRoot(), environmentBlock.generator.cgroup) : null;
  if (limits.cpuset && limits.cgroupParent && directory && generatorDirectory) readSignals = () => signalCounters({ [limits.cpuset]: directory, [environmentBlock.generator.cpus]: generatorDirectory }, { slice: limits.cgroupParent });
  signalsStart = readSignals();
  const startProblems = environmentProblems(limits, environmentStart, environmentStart);
  if (startProblems.length) throw new Error(`the environment differs from the limits: ${startProblems.join('; ')}`);
  report = {
    // The commit, and true in dirty when the run used code that is not committed: from the
    // adapter in a runner with no git, else from git.
    ...source(),
    source_sha256: { sql: sqlFiles('sql').concat(sqlFiles('lineage')).map(file => hash(file)).reduce((all, one) => createHash('sha256').update(all + one).digest('hex'), ''), ajv_bundle: hash('build/ajv.sql'), avro_bundle: hash('build/avro.sql') },
    packages: Object.fromEntries(['ajv', 'avro-js', 'pg'].map(name => [name, JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')).version])),
    database: await versions(),
    database_limits: { ...limits, container: containerRecord },
    environment: environmentBlock,
    machine: { cpus: cpus().length, memory_gib: Math.round(totalmem() / 2 ** 30), load_start: loadavg() },
    validity_limits: LIMITS,
    workload: { window_ms: WINDOW_MS, drain_ms: DRAIN_MS, warmup_ms: WARMUP_MS, writer_statement_timeout_ms: 1000, writer_lock_timeout_ms: 750, conditions: CONDITIONS, pairs: PAIRS, engine_rounds: ROUNDS },
    // The limits of the cause search (item 17, RFC 0061), recorded before the first window.
    cause_search: { late_ms: LATE_MS, held_late_ms: HELD_LATE_MS, long_ms: LONG_MS, pass_margin_ms: PASS_MARGIN_MS, sample_interval_ms: SAMPLE_INTERVAL_MS, max_samples: MAX_SAMPLES },
    // The WAL times of pg_stat_io are counted only when this is on (item 17).
    track_wal_io_timing: walIoTiming,
    // The limits of the trust rules (RFC 0061, T1 to T4), and the device that they read.
    trust_limits: { reference: REFERENCE_LIMITS, slow_request_ms: SLOW_REQUEST_MS, own_write_share: OWN_WRITE_SHARE, min_flush_samples: MIN_FLUSH_SAMPLES, wal_timing: walTiming },
    disk_device: device,
    walinspect_error: walinspectError,
  };
  report.whole_writes = await deadline(wholeWrites(), LATENCY_FEATURE_MS, 'the whole-write rule');
  report.engines = await engines();
  // The historical Ajv results stay apart from the refreshed ones. Conclusions use the
  // interleaved pairs of this run.
  report.historical_ajv = baseline ? { file: baseline.file, sha256: baseline.sha256, results: baseline.report.engines?.map(workload => ({ condition: workload.condition.name, ajv_cached: workload.rounds.map(round => round['ajv-cached'].throughput) })) ?? baseline.report.whole_writes?.map(comparison => ({ condition: comparison.condition.name, cached: comparison.measurements.filter(m => m.design === 'cached').map(m => m.throughput) })) } : null;
  report.refreshed_ajv = report.engines.map(workload => ({ condition: workload.condition.name, ajv_cached: workload.rounds.map(round => round['ajv-cached'].throughput) }));
  if (baseline && hash(baseline.file) !== baseline.sha256) throw new Error('the baseline file changed during the run');
  report.machine.load_end = loadavg();
  report.duration_s = (performance.now() - startedAt) / 1000;
  await finishEnvironment(limits, report.environment, { read: environment, neighbors: () => otherContainers(limits, [container.getId()]) });
  finishGenerator(report.environment, limits);
  report.server_log = await serverRecord();
  const outcome = await judge(null);
  if (report.historical_ajv) report.historical_ajv.proof = comparisonProof(report.trust.class, baseline.report.trust?.class ?? null);
  save();
  for (const comparison of report.whole_writes) console.log(`whole writes ${comparison.condition.name}: cached/uncached median ${comparison.median_ratio.toFixed(3)} (${comparison.min_ratio.toFixed(3)} to ${comparison.max_ratio.toFixed(3)})${comparison.conclusive ? '' : ` inconclusive: ${comparison.reasons.join('; ')}`}`);
  for (const workload of report.engines) console.log(`engines ${workload.condition.name}: Avro/Ajv median ${workload.median_engine_ratio.toFixed(3)} (${workload.min_engine_ratio.toFixed(3)} to ${workload.max_engine_ratio.toFixed(3)})${workload.conclusive ? '' : ` inconclusive: ${workload.reasons.join('; ')}`}`);
  console.log(`Report: ${output}`);
  // The report stays, so the reader sees the cause of a problem.
  for (const problem of report.environment.problems) console.error(`ENVIRONMENT PROBLEM: ${problem}`);
  printTrust();
  if (report.historical_ajv && !report.historical_ajv.proof.proof) console.log(`The comparison with ${baseline.file} is not a proof: ${report.historical_ajv.proof.reasons.join('; ')}`);
  process.exitCode = outcome.exit;
  if (classAsked && report.trust.class !== classAsked)
  {
    console.error(`CLASS=${classAsked} was asked, and the evidence gives the class "${report.trust.class}"`);
    process.exitCode = 1;
  }
}

catch (error)
{
  console.error(`LATENCY FAIL: ${error.stack ?? error.message}`);
  process.exitCode = 1;
  // A failed run keeps a report with the start record, an end record and the error as a
  // problem (SOP 0019, step 5). The output is never the baseline file.
  if (!baselineFile || resolve(baselineFile) !== resolve(output))
  {
    report ??= { database_limits: limits, environment: environmentBlock ?? { preflight: checks, isolation: checks?.isolation.label } };
    if (!report.environment.problems) await finishEnvironment(limits, report.environment, { read: container ? environment : null, error, neighbors: container ? () => otherContainers(limits, [container.getId()]) : null });
    finishGenerator(report.environment, limits);
    Object.assign(report, { error: error.message, completed_measurements: completed, duration_s: (performance.now() - startedAt) / 1000 });
    if (container) report.server_log = await serverRecord();
    await judge({ disk_limited: error.disk_limited === true });
    save();
    printTrust();
    console.error(`Partial report: ${output}`);
  }
}
finally
{
  await watch?.stop();
  await admin?.end().catch(() => undefined);
  await container?.stop();
}
