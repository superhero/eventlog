import pg from 'pg';
import assert from 'node:assert/strict';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { cpus, availableParallelism, loadavg, release } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { postgresVersion, plv8Version } from './config.js';
import { sqlFiles } from './format.js';
import { withoutClosedCheck } from './closed-check.js';
import { aggregatePartitions, withoutAggregates } from './aggregate-partitions.js';
import { cacheVolumeName, capacityOptions, controlReference, scheduleLagLimit, disturbanceLimits, steadyState, workloads, percentiles, measuredTotals, cpuPerEvent, planNumbers, paceDelivery, lifecycleEventsQuery, lifecycleCountsQuery, holdStatsQuery, lifecycleAttempts, lifecycleReport, statsDelta, commitsBySecond, planShape, planShapes, effectiveAllocation, cpuUse, analyzeOffset, analyzeWait, queueStatisticsRows, seedStatisticsFlag } from './capacity-core.js';
import { databaseContainer, otherContainers, preflight, verifyDatabaseContainer, volumeUsers } from './database-container.js';
import { cgroupDirectory, coreCount, counterDelta, counterReader, environmentProblems, expand, finishEnvironment, finishGenerator, generatorFacts, generatorRecord, hostCounters, hostSettings, ownCgroup, signalCounters, signalInterval, volumeProblems } from './environment.js';
import { DRAIN_MS, controlRatios, controlResult, controlSeconds, fourRates, holdBudgetMs, holdReport, holdTimes, isPilot, openLoop, openRefusals, reservationFacts, queueSize, quiet, runLoop, runSweep, sampleTimes, stepCounts } from './capacity-open.js';
import { SAMPLE_MS, SEED, SLOTS, SLOW_MS, arrivalTimes, backlogSize, callEvidence, callWatch, cellValues, counterChanges, designs, judgePrefetch, judgementText, requiredWorkloads, limitsExceeded, prefetchFlags, processingTimes, roundOrder, slowCallsText, statePeaks, workerSlots } from './capacity-prefetch.js';

const options = capacityOptions(process.argv.slice(2));
const output = options.output ?? `.agents/benchmarks/capacity/${new Date().toISOString().replaceAll(':', '-')}.json`;
const deadline = Date.now() + options.maxSeconds * 1000;
const structure = [...sqlFiles('sql'), ...sqlFiles('lineage'), ...sqlFiles('migrations'), ...readdirSync('src/plv8').filter(file => file.endsWith('.js')).map(file => `src/plv8/${file}`), 'Dockerfile', 'build.js', 'src/config/lineage.js', 'src/config/render.js', 'package-lock.json', 'config.schema.json', 'config.default.json', 'build/config.build.json'];
const fingerprint = file => createHash('sha256').update(readFileSync(file)).digest('hex');
// The settings are part of the structure: build/config.build.json holds the values that the setup
// wrote (RFC 0058). Seeded databases are kept between runs (SOP 0006). Roles belong to the cluster, so each
// structure has its own cluster, in a volume named after it.
const cacheVolume = cacheVolumeName(createHash('sha256').update(structure.map(file => `${file}:${fingerprint(file)}`).join('\n')).digest('hex').slice(0, 12), options.cache);
// make bench-clean keeps the volume of the current structure.
if (options.printVolume)
{
  console.log(cacheVolume);
  process.exit(0);
}
// Version 2 records the limits in effect and the environment of the database (RFC 0061).
const report = { format_version: 2, status: 'running', profile: options.profile, started_at: new Date().toISOString(),
  scope: options.plansOnly ? 'plans of each list read filter, with no load' : 'closed-loop producer, assignment and notification capacity; no consumer acknowledgment or drain',
  plans_only: options.plansOnly, random_page_cost: options.randomPageCost, sla: null, config: options, database_limits: options.limits, measurements: [], curves: [],
  environment: { cpu_model: cpus()[0]?.model, visible_cpus: availableParallelism(), kernel: release(), shared_host_load_start: loadavg() },
  source_sha256: Object.fromEntries([...structure, 'qa/capacity.js', 'qa/capacity-core.js', 'qa/capacity-prefetch.js'].map(file => [file, fingerprint(file)])), cache: { volume: cacheVolume, templates_built: [] } };
let container, admin, client, context, readConsumers = [], stop = false;
const writers = new Set();
// Each consumer listens, confirms and finalizes on its own connection, one call at a time,
// as SOP 0010 describes.
const consumers = new Map();
// The consumer ID of each notification channel (ADR E03).
const channels = new Map();
const aggregates = Array.from({ length: 4 }, (_, i) => `capacity-${i}`);
const check = () =>
{
  if (stop || Date.now() >= deadline) throw new Error(stop ? 'capacity run canceled' : 'capacity run deadline exceeded');
};
process.on('SIGINT', () =>
{
  stop = true;
});
process.on('SIGTERM', () =>
{
  stop = true;
});
function connect(uri, writer = false)
{
  const connection = new pg.Client({ connectionString: uri, connectionTimeoutMillis: 5000,
    statement_timeout: writer ? 1000 : 30000, lock_timeout: writer ? 750 : 5000, query_timeout: writer ? 2000 : 35000 });
  connection.on('error', error =>
  {
    // A recovery workload ends a consumer on purpose.
    if (connection.expectedEnd) return;
    report.connection_error = error.message; stop = true;
  });
  return connection;
}
function receive(notice)
{
  if (!context) return;
  try
  {
    const tuple = JSON.parse(notice.payload);
    if (tuple.length !== 9 || tuple[4] !== '1.0' || Buffer.byteLength(notice.payload) >= 8000) throw new Error('invalid capacity notification tuple');
    const item = { channel: notice.channel, at: performance.now() };
    const event = context.events.get(tuple[0]);
    if (event) event.notices.push(item);
    else context.pending.set(tuple[0], [...(context.pending.get(tuple[0]) ?? []), item]);
    // A prefetch workload has its own handler, because it processes several events of one consumer
    // at the same time (RFC 0069, question 8).
    if (context.prefetch) context.prefetch.assigned(channels.get(notice.channel), tuple[0], tuple[5]);
    else for (const group of tuple[7]) progress(channels.get(notice.channel), tuple[0], group);
  }
  catch (error)
  {
    context.notification_errors.push(error.message);
  }
}
// A consumer gets new work only after it confirms its work (RFC 0023), so every consumer
// confirms each notification. In a lifecycle workload, it also finalizes the event.
function progress(id, eventId, group)
{
  const active = context;
  const consumer = consumers.get(id);
  // A recovery workload makes one consumer keep its next event in a group unconfirmed, as a
  // consumer that crashes while it handles the event.
  if (consumer.hold === group && !consumer.held)
  {
    consumer.held = { eventId, group };
    return;
  }
  active.consumer_work++;
  consumer.queue = consumer.queue.then(async () =>
  {
    try
    {
      await consumer.connection.query("CALL consumers_confirm_with_retry ($1, $2::NUMERIC, NULL);", [group, eventId]);
      if (active.lifecycle) await consumer.connection.query("CALL consumers_finalize_with_retry ($1, $2::NUMERIC, NULL);", [group, eventId]);
      // The client time at which the calls of the consumer returned. With no lifecycle no
      // "event finalized" exists, so it is not a finalization. The lifecycle report reads the
      // log, never this marker (issue #24).
      active.finalized.set(eventId, performance.now());
      active.waiters.get(eventId)?.();
    }
    catch (error)
    {
      // A call that was running when its consumer was ended is counted on its own.
      if (consumer.connection.expectedEnd) active.ended_consumer_errors++;
      else active.consumer_errors++;
      if (active.errors.length < 10) active.errors.push({ code: error.code ?? 'CLIENT', message: `consumer: ${error.message.slice(0, 240)}` });
    }
    finally
    {
      active.consumer_work--;
    }
  });
}
// The cgroup counters of the database, read on the host, or with exec in the container when
// the host files are not visible (issue #17). Each sample has its own time (at_ms), so the
// interval ends at the last sample.
let readCounters, environment;
async function sampleResources()
{
  const counters = await readCounters();
  delete counters.ancestors;
  return Number.isFinite(counters.usage_usec) ? counters : null;
}
// With distinct groups, each aggregate has its own group, so each event goes to one group.
function groupsPerEvent(test)
{
  return test.distinctGroups ? Math.min(1, test.groups) : test.groups;
}
// Aggregate, group and consumer filters, in turn: none, aggregate, group, then group and each
// consumer. The seed splits the unfinished rows between the live consumers and the closed
// consumer, so each list is read for consumers with rows and without. Waiting work has no
// consumer, so the unassigned list has no consumer filter. A quiet-filter workload reads the
// quiet aggregate and group, the quiet group's consumer with rows, a busy aggregate and group, and
// combinations of them (RFC 0033). Each filter is reported on its own.
function readFilters(test)
{
  // The statistics read takes only the number of days. The overview asks for 7.
  if (test.read === 'statistics-assignment') return [['7 days', [7]]];
  const waiting = test.read === 'unassigned';
  if (!test.quiet) return [['unfiltered', [null, null, null]], ['aggregate', ['capacity-0', null, null]], ['group', [null, 'capacity-group-0', null]], ...waiting ? [] : readConsumers.map((consumer, index) => [`consumer ${index + 1}`, [null, 'capacity-group-0', consumer]])];
  const owner = test.read === 'ongoing' ? readConsumers[0] : closedConsumerId(0);
  return [
    ['quiet aggregate', ['capacity-0', null, null]], ['quiet group', [null, 'capacity-group-0', null]], ...waiting ? [] : [['quiet consumer', [null, 'capacity-group-0', owner]]],
    ['busy aggregate', ['capacity-1', null, null]], ['busy group', [null, 'capacity-group-1', null]],
    // A busy aggregate with the quiet group matches nothing, and a busy group with the quiet
    // consumer too: each is bounded by the rows of the filter that leads.
    ['quiet aggregate and group', ['capacity-0', 'capacity-group-0', null]], ['busy aggregate, quiet group', ['capacity-1', 'capacity-group-0', null]],
    // Each group gets its own aggregate's events, so the busy aggregate and group match in full.
    ['busy aggregate and group', ['capacity-1', 'capacity-group-1', null]],
    ...waiting ? [] : [['quiet aggregate, group and consumer', ['capacity-0', 'capacity-group-0', owner]], ['quiet consumer alone', [null, null, owner]], ['busy group, quiet consumer', [null, 'capacity-group-1', owner]]],
  ];
}
// The generator does not use the values of a list, so they stay text. The conversion of four
// timestamps in each of 100 rows took more than half of the generator CPU of a read, and the
// generator was then the limit (RFC 0061, "Generator work of a list read").
const textValues = { getTypeParser: () => value => value };
function readList(connection, test, values)
{
  const list = test.read === 'statistics-assignment' ? { text: "SELECT\n  *\nFROM\n  statistics_read_assignment ($1);", values }
    : test.read === 'unassigned' ? { text: "SELECT\n  *\nFROM\n  consumer_queue_read_unassigned ($1, $2);", values: values.slice(0, 2) }
      : { text: `SELECT\n  *\nFROM\n  consumer_queue_read_${test.read.replace('-', '_')} ($1, $2, $3::NUMERIC);`, values };
  return connection.query({ ...list, types: textValues });
}
function newContext(test)
{
  return { id: randomUUID(), expectedGroups: test.consumersPerGroup ? groupsPerEvent(test) : 0, lifecycle: test.lifecycle, consumer_work: 0, consumer_errors: 0, ended_consumer_errors: 0, finalized: new Map(), waiters: new Map(), attempts: 0, body_bytes_min: Infinity, body_bytes_max: 0, errors: [], handled_errors: 0, sql_errors: 0, failures: [], reads: [], events: new Map(), pending: new Map(), notification_errors: [] };
}
async function call(connection, worker, test)
{
  const active = context;
  const token = `${worker}-${++active.attempts}`;
  const started = performance.now();
  try
  {
    if (test.read)
    {
      const filters = readFilters(test);
      const [label, filter] = filters[active.attempts % filters.length];
      await readList(connection, test, filter);
      active.reads.push({ started, finished: performance.now(), label });
      return;
    }
    const body = JSON.stringify({ phase: active.id, token, padding: 'x'.repeat(test.paddingBytes) });
    active.body_bytes_min = Math.min(active.body_bytes_min, Buffer.byteLength(body));
    active.body_bytes_max = Math.max(active.body_bytes_max, Buffer.byteLength(body));
    const aggregate = test.independent ? `capacity-${worker}` : aggregates[test.sharedAggregate ? 0 : worker];
    const sql = test.publish ? "CALL log_insert_and_queue_with_retry($1, '1', $2, '1.0', $3::JSONB, NULL)" : "CALL log_insert_with_retry($1, '1', $2, '1.0', $3::JSONB, NULL)";
    const result = (await connection.query(sql, [aggregate, test.failing ? 'without contract' : 'created', body])).rows[0];
    assert.ok(result?.event_id, 'write procedure returns event_id or raises');
    // The event is tracked as soon as it commits, so its notification is expected even if
    // its lifecycle fails later. Until the lifecycle completes, it does not count.
    const event = { id: result.event_id, started, finished: performance.now(), incomplete: test.lifecycle, notices: active.pending.get(result.event_id) ?? [] };
    active.events.set(result.event_id, event);
    active.pending.delete(result.event_id);
    if (test.lifecycle)
    {
      // The writer waits until the consumer finalizes the event.
      let timer;
      const finalized = active.finalized.get(result.event_id) ?? await new Promise(resolve =>
      {
        timer = setTimeout(resolve, 5000);
        active.waiters.set(result.event_id, () => resolve(active.finalized.get(result.event_id)));
      });
      clearTimeout(timer);
      active.waiters.delete(result.event_id);
      if (finalized === undefined) throw new Error(`event ${result.event_id} was not finalized within 5 s`);
      event.finished = finalized;
      event.incomplete = false;
    }
  }
  catch (error)
  {
    // A failing workload names an event without a contract, so each call raises this error.
    if (test.failing && error.message.startsWith('no contract for '))
    {
      active.handled_errors++;
      active.failures.push({ started, finished: performance.now() });
    }
    else active.sql_errors++;
    if (active.errors.length < 10) active.errors.push({ code: error.code ?? 'CLIENT', message: error.message.slice(0, 250) });
  }
}
// Paced work waits for the pacer, so a paced workload does not wait for every notification.
// It waits only for the consumers' calls, and requires them to succeed.
async function drainPaced()
{
  const end = Date.now() + 10000;
  while (context.consumer_work && Date.now() < end) await delay(20);
  assert.equal(context.notification_errors.length, 0, context.notification_errors.join('; '));
  assert.equal(context.consumer_errors, 0, `every confirmation succeeds: ${JSON.stringify(context.errors)}`);
  assert.equal(context.pending.size, 0, 'no notifications for unacknowledged events');
}
// The pacer job starts at each whole minute and runs for about 55 seconds (RFC 0035). A paced
// window waits until a run has the window and a margin left, so the job steps the groups
// throughout the window. False when no run had enough time left.
async function waitForPacer(needed)
{
  const until = Date.now() + 130000;
  while (Date.now() < until)
  {
    check();
    const left = (await client.query("SELECT\n  55 - EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - query_start)::FLOAT8 AS seconds\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  datname = current_database()\n  AND backend_type <> 'client backend'\n  AND query LIKE 'CALL consumer_queues_pace%'\n  AND state = 'active';")).rows[0]?.seconds;
    if (left >= needed) return true;
    await delay(250);
  }
  return false;
}
// The assignment times of each paced group, in milliseconds, from the recorded times of the stored
// "event queued" and "event assigned" events that list a consumer for it (RFC 0035).
async function pacedTimes(test)
{
  const groups = test.paces.map((_, group) => `capacity-group-${group}`);
  const rows = (await client.query("SELECT\n  a.consumer_group_name,\n  e.recorded_at AS assigned_at\nFROM\n  log AS e\n  CROSS JOIN LATERAL ROWS FROM (pg_catalog.jsonb_array_elements_text(e.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(COALESCE(e.event_body -> 'consumer_ids', '[]'::JSONB))) AS a (consumer_group_name, consumer_id)\nWHERE\n  e.aggregate = 'system consumer coordination'\n  AND e.event IN ('event queued', 'event assigned')\n  AND a.consumer_id IS NOT NULL\n  AND a.consumer_group_name = ANY ($1::TEXT[]);", [groups])).rows;
  return groups.map(group => rows.filter(row => row.consumer_group_name === group).map(row => row.assigned_at.getTime()));
}
// The lifecycle report of each consumer group of the workload, from the coordination events in
// the log since `lower` (issue #24). The period of the report is the measurement window.
async function lifecycleReports(test, lower, from, to)
{
  const groups = Array.from({ length: test.groups }, (_, group) => `capacity-group-${group}`);
  const rows = (await client.query({ query_timeout: 30000, text: lifecycleEventsQuery, values: [groups, lower] })).rows;
  const { attempts, unpaired } = lifecycleAttempts(rows);
  const reports = groups.map((group, index) => lifecycleReport(attempts, unpaired, { group, from, to, seconds: test.paces?.[index]?.[1] ?? 1, pace: test.paces?.[index] ?? null, timeline: test.timeline }));
  return { reports, finalized: attempts.filter(attempt => attempt.finalized_ms !== null).length };
}
// One query on the run database with a server-side statement timeout, so a slow read stops in
// the server and does not block the next query of the connection.
async function boundedQuery(text, values, ms)
{
  await client.query("BEGIN;");
  try
  {
    await client.query(`SET LOCAL statement_timeout = ${Number(ms)};`);
    const result = await client.query({ text, values, query_timeout: ms + 5000 });
    await client.query("COMMIT;");
    return result;
  }
  catch (error)
  {
    await client.query("ROLLBACK;").catch(() =>
    {});
    throw error;
  }
}
// The log read of an open-loop hold (RFC 0065). The two log rates come from a count in SQL for
// the held span [from, to). The full lifecycle report reads each coordination row of the hold
// into the generator, so it runs only when the rows are at most --lifecycle-rows. The read
// records its rows, its time and the memory of the generator before and after. An error of a
// read gives a flag in the hold, not a failed run.
async function openLogRead(test, lower, from, to)
{
  const groups = Array.from({ length: test.groups }, (_, group) => `capacity-group-${group}`);
  const read = { rows: null, row_limit: options.lifecycleRows, log: null, count_ms: null, report_ms: null, memory_before: null, memory_after: null, reports: null, finalized: null, error: null };
  const counted = performance.now();
  try
  {
    const row = (await boundedQuery(lifecycleCountsQuery, [groups, from, to, lower], 30000)).rows[0];
    read.rows = row.rows;
    read.log = { assignments: row.assignments, finalizations: row.finalizations };
  }
  catch (error)
  {
    read.error = `count: ${error.message.slice(0, 250)}`;
    return read;
  }
  finally
  {
    read.count_ms = performance.now() - counted;
  }
  if (read.rows > read.row_limit) return read;
  const memory = () => (({ rss, heapUsed }) => ({ rss_bytes: rss, heap_used_bytes: heapUsed }))(process.memoryUsage());
  read.memory_before = memory();
  const started = performance.now();
  try
  {
    const rows = (await boundedQuery(lifecycleEventsQuery, [groups, lower], 60000)).rows;
    const { attempts, unpaired } = lifecycleAttempts(rows);
    read.reports = groups.map((group, index) => lifecycleReport(attempts, unpaired, { group, from, to, seconds: test.paces?.[index]?.[1] ?? 1, pace: test.paces?.[index] ?? null, timeline: test.timeline }));
    read.finalized = attempts.filter(attempt => attempt.finalized_ms !== null).length;
  }
  catch (error)
  {
    read.error = `report: ${error.message.slice(0, 250)}`;
  }
  read.report_ms = performance.now() - started;
  read.memory_after = memory();
  return read;
}
// The records of the duration rule at one time of a hold (RFC 0065), on the run database. An
// error gives a record with the error, not a failed run.
async function holdStats()
{
  try
  {
    return { at: new Date().toISOString(), ...(await client.query(holdStatsQuery)).rows[0] };
  }
  catch (error)
  {
    return { at: new Date().toISOString(), error: error.message.slice(0, 250) };
  }
}
async function drainNotifications()
{
  // Waiting work is notified only after a confirmation, so the drain can take longer.
  const end = Date.now() + 10000;
  const received = () => [...context.events.values()].reduce((sum, event) => sum + event.notices.length, 0);
  const expected = context.events.size * context.expectedGroups;
  while ((received() < expected || context.consumer_work) && Date.now() < end) await delay(20);
  assert.equal(context.notification_errors.length, 0, context.notification_errors.join('; '));
  assert.equal(context.consumer_errors, 0, `every confirmation succeeds: ${JSON.stringify(context.errors)}`);
  assert.equal(context.pending.size, 0, 'no notifications for unacknowledged events');
  for (const event of context.events.values())
  {
    assert.equal(event.notices.length, context.expectedGroups, 'one notification per assigned group');
    assert.equal(new Set(event.notices.map(notice => notice.channel)).size, context.expectedGroups, 'consumer channels are unique across fixture groups');
  }
}
// The address of the database (RFC 0065, "Shared parts"): the bridge address of the container,
// so docker-proxy is not in the query path. decideDatabasePath sets it at the start. With no
// bridge address that answers, the run connects to the published port and has the flag
// proxy_in_path.
let bridgeHost = null;
function connectionUri()
{
  const uri = new URL(container.getConnectionUri());
  if (bridgeHost)
  {
    uri.hostname = bridgeHost;
    uri.port = '5432';
  }
  return uri.toString();
}
async function decideDatabasePath()
{
  const record = { path: 'proxy', address: null, flag: 'proxy_in_path', reason: null };
  try
  {
    const networks = container.getNetworkNames();
    const address = networks.length ? container.getIpAddress(networks[0]) : null;
    if (!address) throw new Error('the container has no bridge address');
    const uri = new URL(container.getConnectionUri());
    uri.hostname = address;
    uri.port = '5432';
    const probe = new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, query_timeout: 5000 });
    try
    {
      await probe.connect();
      await probe.query("SELECT\n  1;");
    }
    finally
    {
      await probe.end().catch(() =>
      {});
    }
    bridgeHost = address;
    Object.assign(record, { path: 'bridge', address: `${address}:5432`, flag: null });
  }
  catch (error)
  {
    record.reason = error.message.slice(0, 250);
  }
  return record;
}
function databaseUri(username, database)
{
  const uri = new URL(connectionUri());
  if (username) uri.username = username;
  uri.pathname = `/${database}`;
  return uri.toString();
}
function consumerId(group, consumer)
{
  // Above the event IDs of a run, so a stand-in never has the ID of an event (RFC 0056).
  return String(10_000_000_000_000 + group * 1_000_000 + consumer);
}
// The live consumers of each group. A workload with members lists, for each group, the
// consumers that it shares between groups. Otherwise each group has its own consumers.
function membersOf(test)
{
  if (test.members) return test.members.map(list => list.map(consumer => consumerId(0, consumer)));
  return Array.from({ length: test.groups }, (_, group) => Array.from({ length: test.consumersPerGroup }, (_, consumer) => consumerId(group, consumer)));
}
// A consumer whose connection closed, with its closure recorded (RFC 0026). It keeps the
// work that it confirmed.
function closedConsumerId(group)
{
  return consumerId(group, 999999);
}
// The consumers that restarts left offline in a group.
function churnConsumerId(group, consumer)
{
  return consumerId(group, 100000 + consumer);
}
// Each seed is built once as a template database. The name carries a hash of this function,
// so a changed seed builds a new template.
async function seedTemplate(test)
{
  const unfinished = test.backlog ? test.unfinished ?? Math.min(100, Math.floor(test.backlog / 10)) : 0;
  const waiting = test.read === 'unassigned';
  // A live consumer has at most one unconfirmed event in a group (RFC 0023). The
  // unconfirmed list gets one for each live consumer, unless it measures stuck work.
  const busy = test.read === 'unconfirmed' && !test.stuck;
  // Option A of RFC 0036 (OL3) is in the name, because a workload with it and a workload
  // without it can have the same other values (publish-single-group and publish-large-body).
  const statisticsRows = queueStatisticsRows(test);
  const name = `seed_${seedVersion}_${test.groups}_${test.consumersPerGroup}_${test.backlog}_${unfinished}_${test.churn}${waiting ? '_waiting' : ''}${test.stuck ? '_stuck' : ''}${busy ? '_busy' : ''}${test.members ? `_m${test.members.map(list => list.join('')).join('x')}` : ''}${test.distinctGroups ? '_distinct' : ''}${test.patterns ? `_p${test.patterns}` : ''}${test.quiet ? '_quiet' : ''}${test.paces ? `_paced${test.paces.map(pace => pace.join('per')).join('_')}` : ''}${statisticsRows ? '_stats' : ''}`;
  if ((await admin.query("SELECT\n  1\nFROM\n  pg_database\nWHERE\n  datname = $1;", [name])).rowCount) return name;
  check();
  const started = performance.now();
  await admin.query(`CREATE DATABASE ${name}_partial TEMPLATE base;`);
  const seeder = connect(databaseUri(null, `${name}_partial`));
  await seeder.connect();
  try
  {
    // The live consumers' connections are placeholders: each run points them at the real
    // consumer connections (adoption, RFC 0027).
    const placeholder = "INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)\nSELECT\n  t.id,\n  0,\n  'epoch'::TIMESTAMPTZ + ($2::BIGINT * 1000000 + $3::BIGINT + t.n) * INTERVAL '1 microsecond',\n  SESSION_USER,\n  'qa_channel_' || t.id\nFROM\n  pg_catalog.unnest($1::NUMERIC[])\n  WITH ORDINALITY AS t (id, n);";
    const members = membersOf(test);
    if (test.members) await seeder.query(placeholder, [[...new Set(members.flat())], 0, 0]);
    for (let group = 0; group < test.groups; group++)
    {
      if (!test.members) await seeder.query(placeholder, [members[group], group, 0]);
      for (const aggregate of test.distinctGroups ? [`capacity-${group}`] : aggregates) await seeder.query("INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\n  VALUES ($1, $2, 'created', '1.0');", [`capacity-group-${group}`, aggregate]);
      for (const id of members[group]) await seeder.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'consumer_id', $2::TEXT), NULL, $2::NUMERIC);", [`capacity-group-${group}`, id]);
      // A paced group starts with an empty window (RFC 0035).
      const pace = test.paces?.[group];
      if (pace) await seeder.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group paced', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'events', $2::INTEGER, 'seconds', $3::INTEGER), NULL, $4::NUMERIC);", [`capacity-group-${group}`, pace[0], pace[1], members[group][0]]);
    }
    // Subscriptions that never match, each with its own pattern and group (RFC 0038).
    for (const aggregate of test.patterns ? aggregates : []) await seeder.query("INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\nSELECT\n  'capacity-pattern-' || n,\n  $1,\n  'other-' || n,\n  '1.0'\nFROM\n  generate_series(1, $2::INTEGER) AS n;", [aggregate, test.patterns]);
    // Closed and offline consumers are written as their projections would write them (lineage
    // 0053, 0061, 0012). Triggers are off, so the checks below stand in for the foreign keys.
    await seeder.query("BEGIN;");
    await seeder.query("SET LOCAL session_replication_role = REPLICA;");
    for (let group = 0; group < test.groups; group++)
    {
      const closed = [...test.backlog ? [closedConsumerId(group)] : [], ...Array.from({ length: test.churn }, (_, consumer) => churnConsumerId(group, consumer))];
      if (!closed.length) continue;
      await seeder.query(placeholder, [closed, group, 500000]);
      await seeder.query("INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, consumer_offline, pg_session_user)\nSELECT\n  $1,\n  t.id,\n  pg_catalog.now() - INTERVAL '80 days',\n  pg_catalog.now(),\n  SESSION_USER\nFROM\n  pg_catalog.unnest($2::NUMERIC[]) AS t (id);", [`capacity-group-${group}`, closed]);
      await seeder.query("INSERT INTO connections_closed (connection_id, connection_closed)\nSELECT\n  c.consumer_id,\n  c.consumer_offline\nFROM\n  consumers AS c\nWHERE\n  c.consumer_group_name = $1\n  AND c.consumer_id = ANY ($2::NUMERIC[]);", [`capacity-group-${group}`, closed]);
    }
    await seeder.query("COMMIT;");
    const inconsistent = (await seeder.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumers AS c\n  LEFT OUTER JOIN connections AS n ON n.connection_id = c.consumer_id\n  LEFT OUTER JOIN connections_closed AS d ON d.connection_id = c.consumer_id\nWHERE\n  n.connection_id IS NULL\n  OR c.consumer_online >= c.consumer_offline\n  OR (c.consumer_offline IS NULL) <> (d.connection_id IS NULL)\n  OR c.consumer_offline <> d.connection_closed;")).rows[0].count;
    assert.equal(inconsistent, 0, 'the seeded consumers match what their projections would write');
    if (test.backlog)
    {
      const registered = membersOf(test);
      // The same synthetic history for every queue design: the live consumers share work
      // finalized evenly over the 70 days before the seed, then the unfinished rows. Half of
      // them are confirmed by the live consumers. The other half were confirmed by the closed
      // consumer before its connection closed, so they are dead letters (RFC 0029),
      // written after the closure, as the projection writes them. When the unassigned list is read, that half
      // waits for a consumer instead, and when stuck work is read, it is unconfirmed. Live
      // consumers start free, except one unconfirmed event each when the unconfirmed list is
      // read. Triggers are skipped, so the seed does not depend on the projections.
      // A quiet seed writes the aggregates capacity-0 to capacity-<groups - 1>, and the base
      // template has the partitions of capacity-0 to capacity-3 only. The seed creates the
      // missing partitions as the kernel does. The log rows of these aggregates have no
      // contract: the foreign key is a trigger, and the seed skips it.
      await seeder.query(aggregatePartitions(test.quiet ? Array.from({ length: test.groups }, (_, group) => `capacity-${group}`) : ['capacity-0']));
      await seeder.query("BEGIN;");
      await seeder.query("SET LOCAL statement_timeout = '15min';");
      await seeder.query("SET LOCAL session_replication_role = REPLICA;");
      const seed = { query_timeout: 900000 };
      await seeder.query({ ...seed, text: "INSERT INTO log (aggregate, root, event, version, event_body)\nSELECT\n  CASE WHEN $2::INTEGER > 0 AND n % 2 = 1 THEN\n    'capacity-' || (1 + n / 2 % $2::INTEGER)\n  ELSE\n    'capacity-0'\n  END,\n  n::TEXT,\n  'created',\n  '1.0',\n  jsonb_build_object('phase', 'seed', 'token', n)\nFROM\n  generate_series(1, $1::INTEGER) AS n;", values: [test.backlog, test.quiet ? test.groups - 1 : 0] });
      // Triggers are off, so project_aggregates does not run. The seed writes the rows of the
      // projection aggregates itself, in event order, so each partition is as large as in
      // production (RFC 0055).
      await seeder.query({ ...seed, text: "INSERT INTO aggregates (aggregate, root, event_id)\nSELECT\n  aggregate,\n  root,\n  event_id\nFROM\n  log\nWHERE\n  event_body ->> 'phase' = 'seed'\nORDER BY\n  event_id;" });
      // In a quiet seed, each group gets its own aggregate's events, and group 0 is the quiet one.
      // The rows go to a temporary table first, and then into the queue in event order, as
      // publications write them, so the table statistics are like production.
      const counts = !test.quiet ? {} : Object.fromEntries((await seeder.query("SELECT\n  aggregate,\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  event_body ->> 'phase' = 'seed'\nGROUP BY\n  aggregate;")).rows.map(row => [row.aggregate, row.count]));
      if (test.quiet) await seeder.query("CREATE TEMPORARY TABLE quiet_seed (LIKE consumer_queues INCLUDING DEFAULTS) ON COMMIT DROP;");
      const busyUnfinished = unfinished - 10;
      for (let group = 0; group < test.groups; group++)
      {
        const rows = test.quiet ? counts[`capacity-${group}`] : test.backlog;
        const rowsUnfinished = !test.quiet ? unfinished : group ? Math.floor(busyUnfinished / (test.groups - 1)) + (group <= busyUnfinished % (test.groups - 1) ? 1 : 0) : 10;
        assert.ok(rowsUnfinished < rows, 'each group has more history than unfinished rows');
        await seeder.query({ ...seed, text: `INSERT INTO ${test.quiet ? 'quiet_seed' : 'consumer_queues'} (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event, consumer_dead_lettered_queued_event)
SELECT
  $1,
  seeded.event_id,
  $9,
  CASE WHEN $8::BOOLEAN AND seeded.n > $4 - pg_catalog.cardinality($2::NUMERIC[]) THEN
    ($2::NUMERIC[])[1 + seeded.n % pg_catalog.cardinality($2::NUMERIC[])]
  WHEN seeded.n > $3 AND seeded.n % 2 = 1 THEN
    $5::NUMERIC
  ELSE
    ($2::NUMERIC[])[1 + seeded.n % pg_catalog.cardinality($2::NUMERIC[])]
  END,
  CASE WHEN seeded.n > $3 AND seeded.n % 2 = 1 AND $6::BOOLEAN THEN
    NULL
  ELSE
    timed.finished - INTERVAL '2 seconds'
  END,
  CASE WHEN $8::BOOLEAN AND seeded.n > $4 - pg_catalog.cardinality($2::NUMERIC[]) THEN
    NULL
  WHEN seeded.n <= $3 OR seeded.n % 2 = 0 OR NOT ($6::BOOLEAN OR $7::BOOLEAN) THEN
    timed.finished - INTERVAL '1 second'
  END,
  CASE WHEN seeded.n <= $3 THEN
    timed.finished
  END,
  CASE WHEN NOT ($8::BOOLEAN AND seeded.n > $4 - pg_catalog.cardinality($2::NUMERIC[])) AND seeded.n > $3 AND seeded.n % 2 = 1 AND NOT ($6::BOOLEAN OR $7::BOOLEAN) THEN
    pg_catalog.now() + seeded.n * INTERVAL '1 microsecond'
  END
FROM
  (
    SELECT
      event_id,
      pg_catalog.row_number() OVER (ORDER BY event_id) AS n
    FROM
      log
    WHERE
      aggregate = $9
      AND event_body ->> 'phase' = 'seed'
  ) AS seeded
  CROSS JOIN LATERAL
  (
    SELECT
      pg_catalog.now() - ($4::BIGINT - seeded.n) * INTERVAL '70 days' / $4::BIGINT AS finished
  ) AS timed;`, values: [`capacity-group-${group}`, registered[group], rows - rowsUnfinished, rows, waiting ? null : closedConsumerId(group), waiting, test.stuck, busy, test.quiet ? `capacity-${group}` : 'capacity-0'] });
      }
      if (test.quiet) await seeder.query({ ...seed, text: "INSERT INTO consumer_queues\nSELECT\n  *\nFROM\n  quiet_seed\nORDER BY\n  event_id;" });
      await seeder.query("COMMIT;");
      const unconfirmed = (await seeder.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumer_queues\nWHERE\n  consumer_id IS NOT NULL\n  AND consumer_confirmed_queued_event IS NULL\n  AND consumer_id <> ALL ($1::NUMERIC[]);", [Array.from({ length: test.groups }, (_, group) => closedConsumerId(group))])).rows[0].count;
      assert.equal(unconfirmed, busy ? test.groups * test.consumersPerGroup : 0, 'a live consumer has at most one unconfirmed event, and only when the unconfirmed list is read');
      const misfiled = (await seeder.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumer_queues\nWHERE\n  (consumer_dead_lettered_queued_event IS NOT NULL) <> (consumer_id = ANY ($1::NUMERIC[])\n    AND consumer_confirmed_queued_event IS NOT NULL\n    AND consumer_finalized_queued_event IS NULL);", [Array.from({ length: test.groups }, (_, group) => closedConsumerId(group))])).rows[0].count;
      assert.equal(misfiled, 0, 'the closed consumer\'s confirmed work is a dead letter, as its projection would write it');
      const early = (await seeder.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumer_queues AS q\n  JOIN connections_closed AS d ON d.connection_id = q.consumer_id\nWHERE\n  q.consumer_dead_lettered_queued_event < d.connection_closed;")).rows[0].count;
      assert.equal(early, 0, 'a dead letter is written after its connection closed, as its projection would write it');
    }
    await seeder.query("SET statement_timeout = '15min';");
    await seeder.query({ query_timeout: 900000, text: "VACUUM (FREEZE, ANALYZE) log,\naggregates,\nconsumer_queues,\nconsumers,\nconsumer_groups,\nconsumer_group_routes,\nconnections,\nconnections_closed;" });
    // Option A of RFC 0036 (OL3): the seed of each workload of queueStatisticsRows gets the
    // statistics of a queue with work, so the plans of a window do not change when autovacuum
    // analyzes the queue. The rows are written as a window writes them: event IDs in order, the
    // same events in each group unless each group has its own aggregate, assigned in turn and
    // confirmed. They are analyzed and removed. VACUUM keeps the column statistics, and with
    // TRUNCATE FALSE it keeps the empty pages, because the planner reads the real number of
    // pages: with 0 pages it estimates 1 row (RFC 0036, "OL3: revision of 2026-12-23, before
    // the smoke of option A"). VACUUM sets the sizes to 0, so pg_restore_relation_stats sets
    // the sizes of the ANALYZE again, for the table and each of its indexes.
    if (statisticsRows)
    {
      const groups = membersOf(test);
      await seeder.query("BEGIN;");
      await seeder.query("SET LOCAL session_replication_role = REPLICA;");
      await seeder.query("CREATE TEMPORARY TABLE statistics_events ON COMMIT DROP AS\nSELECT\n  n,\n  nextval('log_event_id')::NUMERIC AS event_id\nFROM\n  generate_series(1, $1::INTEGER) AS n;", [statisticsRows * (test.distinctGroups ? groups.length : 1)]);
      for (const [group, members] of groups.entries()) await seeder.query("INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event)\nSELECT\n  $1,\n  e.event_id,\n  ($2::TEXT[])[1 + e.n % pg_catalog.cardinality($2::TEXT[])],\n  ($3::NUMERIC[])[1 + e.n % pg_catalog.cardinality($3::NUMERIC[])],\n  pg_catalog.now() + e.n * INTERVAL '1 millisecond',\n  pg_catalog.now() + e.n * INTERVAL '1 millisecond' + INTERVAL '500 microseconds'\nFROM\n  statistics_events AS e\nWHERE\n  e.n > $4::INTEGER\n  AND e.n <= $4::INTEGER + $5::INTEGER\nORDER BY\n  e.n;", [`capacity-group-${group}`, test.distinctGroups ? [`capacity-${group}`] : aggregates, members, test.distinctGroups ? group * statisticsRows : 0, statisticsRows]);
      await seeder.query("COMMIT;");
      await seeder.query("ANALYZE consumer_queues;");
      const sizes = "SELECT\n  c.relname::TEXT AS name,\n  c.relnamespace::REGNAMESPACE::TEXT AS schema,\n  c.relpages,\n  c.reltuples,\n  (pg_catalog.pg_relation_size(c.oid) / pg_catalog.current_setting('block_size')::INTEGER)::INTEGER AS blocks\nFROM\n  pg_catalog.pg_class AS c\nWHERE\n  c.oid = 'consumer_queues'::REGCLASS\n  OR c.oid IN (\n    SELECT\n      i.indexrelid\n    FROM\n      pg_catalog.pg_index AS i\n    WHERE\n      i.indrelid = 'consumer_queues'::REGCLASS)\nORDER BY\n  c.relname;";
      const analyzed = (await seeder.query(sizes)).rows;
      await seeder.query("BEGIN;");
      await seeder.query("SET LOCAL session_replication_role = REPLICA;");
      await seeder.query("DELETE FROM consumer_queues;");
      await seeder.query("COMMIT;");
      await seeder.query("VACUUM (FREEZE, TRUNCATE FALSE) consumer_queues;");
      for (const size of analyzed) await seeder.query("SELECT\n  pg_catalog.pg_restore_relation_stats('schemaname', $1::TEXT, 'relname', $2::TEXT, 'relpages', $3::INTEGER, 'reltuples', $4::REAL);", [size.schema, size.name, size.relpages, size.reltuples]);
      const seeded = (await seeder.query(sizes)).rows;
      const rows = (await seeder.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumer_queues;")).rows[0].count;
      const columns = (await seeder.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  pg_catalog.pg_stats\nWHERE\n  tablename = 'consumer_queues';")).rows[0].count;
      const table = seeded.find(size => size.name === 'consumer_queues');
      assert.ok(rows === 0 && columns > 0 && table.reltuples > 0 && table.blocks > 0 && seeded.every((size, i) => size.name === analyzed[i].name && size.relpages === analyzed[i].relpages && size.reltuples === analyzed[i].reltuples), `the empty queue keeps its pages and the statistics of a queue with work: ${JSON.stringify({ rows, columns, analyzed, seeded })}`);
      // The removal changed 1000 rows for each group. From these counters, autovacuum analyzed
      // or vacuumed the template about a minute after its build: the analyze set reltuples to 0,
      // and the vacuum removed the empty pages (RFC 0036, OL3, item 9). Thus the counters of
      // this session are sent now, and then set to 0, so autovacuum sees no change to process.
      await seeder.query("SELECT\n  pg_catalog.pg_stat_force_next_flush();");
      await seeder.query("SELECT\n  pg_catalog.pg_stat_reset_single_table_counters('consumer_queues'::REGCLASS);");
    }
  }
  finally
  {
    await seeder.end();
  }
  await admin.query(`ALTER DATABASE ${name}_partial RENAME TO ${name};`);
  await admin.query(`ALTER DATABASE ${name} WITH IS_TEMPLATE TRUE ALLOW_CONNECTIONS FALSE;`);
  report.cache.templates_built.push({ name, seconds: (performance.now() - started) / 1000 });
  console.log(`template ${name} built in ${((performance.now() - started) / 1000).toFixed(0)} s`);
  return name;
}
const seedVersion = createHash('sha256').update(seedTemplate.toString() + aggregatePartitions.toString()).digest('hex').slice(0, 8);
async function prepare(test, connections, database)
{
  check();
  context = null;
  const registered = membersOf(test);
  // A read workload assigns nothing, so it needs no consumer connections.
  if (!test.read)
  {
    // Each consumer adopts its seeded connection before its first call (RFC 0027): the
    // owner points the seeded row at the real connection, in SQL, so the start time keeps
    // its microseconds. All consumers adopt before any registers, because a registration
    // checks the group's other consumers.
    for (const id of new Set(registered.flat()))
    {
      const connection = connect(databaseUri('capacity_consumer', database), true);
      writers.add(connection);
      await connection.connect();
      const { pid } = (await connection.query("SELECT\n  pg_catalog.pg_backend_pid () AS pid;")).rows[0];
      consumers.set(id, { connection, pid, groups: registered.flatMap((ids, group) => ids.includes(id) ? [`capacity-group-${group}`] : []), queue: Promise.resolve() });
      const adopted = await client.query("UPDATE\n  connections AS c\nSET\n  pg_backend_pid = a.pid,\n  pg_backend_start = a.backend_start\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  a.pid = $2\n  AND c.connection_id = $1;", [id, pid]);
      assert.equal(adopted.rowCount, 1, 'the seeded connection is adopted');
    }
    for (const [id, consumer] of consumers)
    {
      const { connection_id: identified, channel } = (await consumer.connection.query("CALL connections_identify (NULL);")).rows[0];
      assert.equal(identified, id, 'the consumer connection identifies as its seeded connection');
      consumer.connection.on('notification', receive);
      channels.set(channel, id);
      await consumer.connection.query(`LISTEN "${channel}"`);
    }
    for (const consumer of consumers.values()) for (const group of consumer.groups) await consumer.connection.query("CALL consumers_register_with_retry ($1, NULL);", [group]);
  }
  readConsumers = test.backlog ? [...registered[0] ?? [], closedConsumerId(0)] : registered[0] ?? [];
  context = newContext(test);
  for (let i = 0; i < connections.length; i++) await call(connections[i], i, test);
  await drainNotifications();
  assert.equal(test.failing ? context.sql_errors : context.handled_errors + context.sql_errors, 0, 'warm-up must succeed');
  await client.query("DELETE FROM consumer_queues\nWHERE event_id = ANY ($1::NUMERIC[]);", [[...context.events.keys()]]);
  // The rows of the projection aggregates go with their events (RFC 0055). The key of each
  // row comes from its event, so each delete is an index lookup.
  await client.query("DELETE FROM aggregates AS a USING log AS l\nWHERE l.event_id = ANY ($1::NUMERIC[])\n  AND a.aggregate = l.aggregate\n  AND a.root = l.root\n  AND a.event_id = l.event_id;", [[...context.events.keys()]]);
  await client.query("DELETE FROM log\nWHERE event_id = ANY ($1::NUMERIC[]);", [[...context.events.keys()]]);
  context = null;
}
// The plan of each filtered read, from auto_explain on the admin connection to the run
// database (RFC 0033). Each filter runs 21 times after the window, so it does not count in
// the rates. The median duration is the time of the read alone (ADR A09); the plan,
// buffers and removed rows are those of the first run.
async function listPlans(test)
{
  const notices = [];
  const listen = notice => notices.push(notice.message);
  client.on('notice', listen);
  try
  {
    for (const setting of ["LOAD 'auto_explain';", 'SET auto_explain.log_min_duration = 0;', 'SET auto_explain.log_nested_statements = ON;', 'SET auto_explain.log_analyze = ON;', 'SET auto_explain.log_buffers = ON;', 'SET auto_explain.log_timing = ON;', "SET auto_explain.log_level = 'notice';", "SET client_min_messages = 'notice';"]) await client.query(setting);
    const plans = {};
    for (const [label, filter] of readFilters(test))
    {
      const runs = [];
      for (let run = 0; run < 21; run++)
      {
        notices.length = 0;
        await readList(client, test, filter);
        const notice = notices.find(message => message.includes('consumer_queues'));
        assert.ok(notice, `no plan was captured for the ${label} read`);
        runs.push({ notice, ...planNumbers(notice) });
      }
      const durations = runs.map(run => run.execution_ms).sort((x, y) => x - y);
      assert.ok(runs[0].index && durations.every(Number.isFinite), `the ${label} plan has no scan or no duration`);
      const { notice, execution_ms, ...first } = runs[0];
      plans[label] = { ...first, lines: notice.split('\n').filter(line => /Scan|Sort|Filter|Index Cond|Rows Removed|Buffers/.test(line)).map(line => line.trim()),
        execution_ms: { median: durations[10], min: durations[0], max: durations[20], samples: durations.length } };
    }
    await client.query("RESET auto_explain.log_min_duration;");
    return plans;
  }
  finally
  {
    client.off('notice', listen);
  }
}
function printPlans(plans)
{
  for (const [label, plan] of Object.entries(plans ?? {})) console.log(`  ${label}: ${plan.index}${plan.sorted ? ' + sort' : ''} buffers=${plan.buffers} removed=${plan.rows_removed} rows=${plan.actual_rows} median=${plan.execution_ms.median.toFixed(3)}ms`);
}
// PLANS_ONLY=1: the plans of a read workload, with no load. Plans and buffers do not depend
// on the load, because each run reads a new copy of a frozen template. Untimed reads come
// first, so the plans do not measure a cold cache. The filters keep the shape of a window
// with no reads, so the report reads as a normal one.
async function measurePlans(test, variant, template, cloneSeconds)
{
  for (const [, filter] of readFilters(test)) for (let run = 0; run < 3; run++) await readList(client, test, filter);
  check();
  const measurement = { workload: test, variant, writers: 0, repetition: 1, window_seconds: 0, template, clone_seconds: cloneSeconds, random_page_cost: options.randomPageCost,
    filters: Object.fromEntries(readFilters(test).map(([label]) => [label, { reads_per_second: null, latency: percentiles([]) }])), plans: await listPlans(test), flags: [] };
  report.measurements.push(measurement);
  console.log(`${test.name}: plans only variant=${variant} random_page_cost=${options.randomPageCost ?? 'default'}`);
  printPlans(measurement.plans);
  check();
}

async function connectAdmin()
{
  admin = connect(connectionUri());
  await admin.connect();
  await admin.query("SET statement_timeout = '15min';");
}

// pg_cron runs in one database, read at server start (ADR A12). CREATE EXTENSION pg_cron
// works only in that database, and the launcher keeps a connection to it, which blocks the
// rename and each copy of the template. So the base is built with pg_cron in it, and the runs
// have pg_cron in the admin database, where it has no jobs. Without --jobs, the runs measure no
// job.
//
// A restart after the start record makes a new cgroup, and its counters start again from 0. So
// each such restart records the counters before and after it, and the OOM rule and the memory
// facts cover each life of the container (issue #16).
async function cronDatabase(name)
{
  if ((await admin.query("SHOW cron.database_name;")).rows[0].cron_database_name === name) return;
  await admin.query(`ALTER SYSTEM SET cron.database_name = '${name}';`);
  const before = report.environment.start && !report.environment.end ? await environment() : null;
  await admin.end();
  await container.restart();
  // Docker can give the container another bridge address at a restart, when another container
  // started or stopped since. The old address then has no server, or the server of another run.
  bridgeHost = null;
  report.environment.database_path = await decideDatabasePath();
  await connectAdmin();
  if (before) report.environment.restarts.push({ before, after: await environment() });
}

// --jobs moves pg_cron to the run database, so its jobs, such as the pacer, run during the
// measurement (ADR A12, RFC 0035). The copy keeps the jobs of the base, which name the database
// that the base was built in, so they are moved too. After the run, pg_cron goes back to the
// admin database, so the copy can be dropped. Each move restarts the server.
async function startJobs(database)
{
  await cronDatabase(database);
  const jobs = connect(databaseUri(null, database));
  await jobs.connect();
  try
  {
    await jobs.query("SELECT\n  cron.alter_job (jobid, database => current_database())\nFROM\n  cron.job;");
  }
  finally
  {
    await jobs.end();
  }
}

// The statistics of the queue tables and indexes, read before and after a window: the scans,
// the analyses of autovacuum and the size estimates of the planner (RFC 0036, OL3).
async function queueStats()
{
  const keyed = rows => Object.fromEntries(rows.map(({ name, ...row }) => [name, Object.fromEntries(Object.entries(row)
    .map(([key, value]) => [key, typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value]))]));
  const tables = (await client.query("SELECT\n  s.relname AS name,\n  s.seq_scan,\n  s.seq_tup_read,\n  COALESCE(s.idx_scan, 0) AS idx_scan,\n  s.n_tup_ins,\n  s.autoanalyze_count,\n  s.autovacuum_count,\n  s.last_autoanalyze,\n  c.reltuples,\n  c.relpages\nFROM\n  pg_catalog.pg_stat_user_tables AS s\n  INNER JOIN pg_catalog.pg_class AS c ON c.oid = s.relid\nWHERE\n  s.relname IN ('consumer_queues', 'consumers', 'log');")).rows;
  const indexes = (await client.query("SELECT\n  indexrelname AS name,\n  idx_scan,\n  idx_tup_read\nFROM\n  pg_catalog.pg_stat_user_indexes\nWHERE\n  relname = 'consumer_queues';")).rows;
  return { tables: keyed(tables), indexes: keyed(indexes) };
}

// The pages and the statistics of consumer_queues in the run database, for the use-time check
// of option A (seedStatisticsFlag).
async function seedStatistics()
{
  const row = (await client.query("SELECT\n  reltuples,\n  relpages\nFROM\n  pg_catalog.pg_class\nWHERE\n  oid = 'consumer_queues'::REGCLASS;")).rows[0];
  return { reltuples: Number(row.reltuples), relpages: Number(row.relpages) };
}

// A forced mode of the run database, set before the connections open (RFC 0036, OL3).
// The ANALYZE of analyze-at-1s or of --autoanalyze-offset-ms runs in the window.
async function applyProbe(database)
{
  if (options.probe === 'no-autovacuum')
  {
    const tables = (await client.query("SELECT\n  c.oid::REGCLASS::TEXT AS name\nFROM\n  pg_catalog.pg_class AS c\nWHERE\n  c.relkind = 'r'\n  AND c.relnamespace = 'public'::REGNAMESPACE;")).rows;
    for (const { name } of tables) await client.query(`ALTER TABLE ${name} SET (autovacuum_enabled = FALSE);`);
  }
  if (options.probe === 'force-generic-plan') await client.query(`ALTER DATABASE ${database} SET plan_cache_mode = force_generic_plan;`);
  if (options.probe === 'force-custom-plan') await client.query(`ALTER DATABASE ${database} SET plan_cache_mode = force_custom_plan;`);
}

// The explain pass: each new connection of the run database loads auto_explain, and sends the
// plan of one statement in 20, nested statements too, as a notice. No ANALYZE, so the
// statements keep their cost. The rates of this pass do not count (RFC 0036, OL3).
async function startExplain(database)
{
  for (const setting of ["session_preload_libraries = 'auto_explain'", 'auto_explain.log_min_duration = 0', 'auto_explain.log_nested_statements = ON', 'auto_explain.sample_rate = 0.05', "auto_explain.log_level = 'notice'"])
    await client.query(`ALTER DATABASE ${database} SET ${setting};`);
}

// Each measurement runs on a new copy of its template, so every window starts from the same
// contents and statistics (SOP 0006).
// The variant no-aggregates drops the trigger of the projection (RFC 0055, step 4). An
// idempotent contract reads aggregates, so its result would change: the run fails then.
async function applyVariant(variant)
{
  if (variant === 'none') await client.query(withoutClosedCheck());
  if (variant !== 'no-aggregates') return;
  const idempotent = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  contract\nWHERE\n  idempotent;")).rows[0].count;
  assert.equal(idempotent, 0, 'no-aggregates needs contracts that are not idempotent');
  await client.query(withoutAggregates());
}

// The proof of the variant: the log rows of the window, and their rows in aggregates. The
// projection has a row for each log row, and no-aggregates has none.
async function projectionRows(variant, windowStart, events)
{
  const rows = (await client.query({ query_timeout: 30000, text: "SELECT\n  COUNT(*)::INTEGER AS log_rows,\n  COUNT(a.event_id)::INTEGER AS aggregates_rows\nFROM\n  log AS l\n  LEFT JOIN aggregates AS a ON a.aggregate = l.aggregate\n    AND a.root = l.root\n    AND a.event_id = l.event_id\nWHERE\n  l.event_id >= event_id_lower_bound ($1);", values: [windowStart] })).rows[0];
  assert.equal(rows.aggregates_rows, variant === 'no-aggregates' ? 0 : rows.log_rows, `aggregates rows of variant ${variant}`);
  return { ...rows, log_rows_per_event: events ? rows.log_rows / events : null };
}

async function measure(test, count, repetition, variant)
{
  const template = await seedTemplate(test);
  const database = `run_${randomUUID().replaceAll('-', '')}`;
  const cloneStarted = performance.now();
  await admin.query({ query_timeout: 900000, text: `CREATE DATABASE ${database} TEMPLATE ${template} STRATEGY FILE_COPY;` });
  const cloneSeconds = (performance.now() - cloneStarted) / 1000;
  const connections = [];
  try
  {
    if (options.jobs) await startJobs(database);
    client = connect(databaseUri(null, database));
    await client.connect();
    await applyVariant(variant);
    // Before the other connections open, so they get it too. The number is checked in
    // capacityOptions.
    if (options.randomPageCost !== null)
    {
      await client.query(`ALTER DATABASE ${database} SET random_page_cost = ${options.randomPageCost};`);
      await client.query(`SET random_page_cost = ${options.randomPageCost};`);
    }
    if (options.probe) await applyProbe(database);
    if (options.explain) await startExplain(database);
    await recordPlv8();
    // An independent workload writes capacity-<writer>, up to 16 writers (RFC 0065). The base has
    // the contracts of the fixed aggregates only, so the run database registers the others.
    if (test.independent) for (let i = aggregates.length; i < count; i++) await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [`capacity-${i}`]);
    for (let i = 0; i < count; i++)
    {
      const connection = connect(databaseUri(test.read ? 'capacity_reader' : 'capacity_writer', database), true);
      writers.add(connection);
      connections.push(connection);
      await connection.connect();
    }
    await prepare(test, connections, database);
    check();
    if (options.plansOnly)
    {
      await measurePlans(test, variant, template, cloneSeconds);
      return;
    }
    const pacerRunning = test.paces ? await waitForPacer(options.seconds + 3) : null;
    const projectionStart = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS now;")).rows[0].now;
    const explainSamples = [];
    let explainStart = 0;
    const explained = notice =>
    {
      if (notice.message.includes('Query Text:')) explainSamples.push({ at: performance.now() - explainStart, ...planShape(notice.message) });
    };
    const explainConnections = options.explain ? [...connections, ...[...consumers.values()].map(consumer => consumer.connection)] : [];
    for (const connection of explainConnections) connection.on('notice', explained);
    await client.query("SELECT\n  pg_stat_statements_reset ();");
    const statsBefore = await queueStats();
    const resourcesBefore = await sampleResources();
    context = newContext(test);
    const cpuBefore = process.cpuUsage();
    const loopDelay = monitorEventLoopDelay({ resolution: 10 });
    loopDelay.enable();
    // The database clock bounds the paced delivery, because the assignment times come from it.
    const windowStart = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS now;")).rows[0].now.getTime();
    const start = performance.now();
    explainStart = start;
    const end = start + options.seconds * 1000;
    const offset = analyzeOffset(options);
    const analyzed = offset === null ? null : delay(offset).then(async () =>
    {
      for (let wait = analyzeWait(performance.now() - start, offset); wait > 0; wait = analyzeWait(performance.now() - start, offset)) await delay(wait);
      const at = performance.now();
      await client.query("ANALYZE consumer_queues;");
      return { offset_ms: offset, started_ms: at - start, analyze_ms: performance.now() - at };
    });
    await Promise.all(connections.map(async (connection, worker) =>
    {
      while (!stop && Date.now() < deadline && performance.now() < end) await call(connection, worker, test);
    }));
    const windowEnd = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS now;")).rows[0].now.getTime();
    const probeAnalyze = analyzed ? await analyzed : null;
    if (test.paces) await drainPaced();
    else await drainNotifications();
    loopDelay.disable();
    const cpu = process.cpuUsage(cpuBefore);
    const drained = performance.now();
    const resourcesAfter = await sampleResources();
    // Captured before the verification queries below, so only the workload's statements count.
    const statements = (await client.query("SELECT\n  LEFT (query, 200) AS query,\n  toplevel,\n  calls::INTEGER,\n  total_exec_time AS total_ms,\n  mean_exec_time AS mean_ms,\n  ROWS::INTEGER\nFROM\n  pg_stat_statements\nWHERE\n  query NOT LIKE '%pg_stat_statements%'\nORDER BY\n  total_exec_time DESC\nLIMIT 10;")).rows;
    // Each statement of the queue, also those outside the top 10, so a slow mode shows in
    // each sample (RFC 0036, OL3).
    const queueStatements = (await client.query("SELECT\n  LEFT (query, 200) AS query,\n  toplevel,\n  calls::INTEGER,\n  total_exec_time AS total_ms,\n  mean_exec_time AS mean_ms,\n  ROWS::INTEGER\nFROM\n  pg_stat_statements\nWHERE\n  query LIKE '%consumer_queues%'\n  AND query NOT LIKE '%pg_stat_statements%'\nORDER BY\n  total_exec_time DESC;")).rows;
    // A server process sends its statistics at most once a second, or later when it is idle.
    // Each writer sends them now. A consumer can still be up to 10 s late.
    const flushed = await Promise.allSettled(connections.map(connection => connection.query("SELECT\n  pg_catalog.pg_stat_force_next_flush ();")));
    const statsAfter = await queueStats();
    for (const connection of explainConnections) connection.off('notice', explained);
    const events = [...context.events.values()];
    const totals = measuredTotals(test.read ? context.reads : events.filter(event => !event.incomplete), end);
    const stored = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count,\n  COUNT(DISTINCT event_body ->> 'token')::INTEGER AS tokens\nFROM\n  log\nWHERE\n  event_body ->> 'phase' = $1;", [context.id])).rows[0];
    const queues = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count,\n  COUNT(consumer_id)::INTEGER AS assigned,\n  COUNT(consumer_finalized_queued_event)::INTEGER AS finalized\nFROM\n  consumer_queues\n  INNER JOIN log USING (event_id)\nWHERE\n  log.event_body ->> 'phase' = $1;", [context.id])).rows[0];
    assert.equal(stored.count, events.length, 'acknowledged writes match committed events');
    const projection = await projectionRows(variant, projectionStart, stored.count);
    assert.equal(stored.tokens, events.length, 'no duplicate committed input tokens');
    assert.equal(queues.count, events.length * groupsPerEvent(test));
    // Paced work waits for its window, so not every row is assigned.
    if (!test.paces) assert.equal(queues.assigned, events.length * context.expectedGroups);
    if (test.lifecycle) assert.equal(queues.finalized, events.filter(event => !event.incomplete).length, 'every completed lifecycle is finalized');
    const inWindowNotices = events.flatMap(event => event.notices.filter(notice => notice.at <= end).map(notice => notice.at - event.started));
    const generatorCores = (cpu.user + cpu.system) / 1e6 / ((drained - start) / 1000);
    const flags = [];
    // The event loop runs on one thread, so this flag keeps the denominator of one core. The
    // second flag uses all the CPUs of the generator.
    if (generatorCores / (report.environment.generator_cpu_quota ?? 1) >= 0.9) flags.push('generator_limited');
    const generatorCpus = report.environment.generator_allocation.cpu_quota ?? report.environment.generator_allocation.logical_cpus;
    if (generatorCores / generatorCpus >= 0.9) flags.push('generator_allocation_limited');
    if (!resourcesBefore || !resourcesAfter) flags.push('database_resource_counters_unavailable');
    // The plans of an explain pass cost time, so its rates do not count.
    if (options.explain) flags.push('explain_pass');
    if (seedStatisticsFlag(test, statsBefore.tables.consumer_queues)) flags.push('seed_statistics_lost');
    if (!totals.latency.p95_sufficient_samples) flags.push('insufficient_p95_samples');
    if (!totals.latency.p99_sufficient_samples) flags.push('insufficient_p99_samples');
    // Each paced group: the largest number of assignments in any window, and the fraction of
    // the pace delivered in the measurement window (RFC 0035, limits in RFC 0035 row 7).
    const paced = test.paces ? (await pacedTimes(test)).map((times, group) => ({ consumer_group_name: `capacity-group-${group}`, ...paceDelivery(times, test.paces[group], windowStart, windowEnd) })) : null;
    if (paced && pacerRunning === false) flags.push('pacer_not_running');
    if (paced?.some(group => group.above_pace)) flags.push('pace_window_exceeded');
    if (paced?.some(group => group.delivered_fraction < 0.9)) flags.push('pace_delivered_below_90_percent');
    // The stages of each group from the log (issue #24). Only an "event finalized" counts as a
    // finalization, so a workload with no lifecycle has none.
    const lifecycle = test.paces || test.lifecycle ? await lifecycleReports(test, projectionStart, windowStart, windowEnd) : null;
    if (lifecycle && !test.lifecycle) assert.ok(lifecycle.reports.every(group => group.finalization.count === 0 && group.latency.confirmation_to_finalization.samples === 0 && group.latency.assignment_to_finalization.samples === 0), 'no finalization without a lifecycle');
    if (lifecycle && test.lifecycle) assert.equal(lifecycle.finalized, queues.finalized, 'each finalized queue row has one paired "event finalized"');
    // At the CPU quota, the latency shows the throttling of the container, not the database.
    // Without a quota, there is no such flag.
    const databaseCpu = cpuUse(resourcesBefore, resourcesAfter, report.environment.allocation);
    if (databaseCpu?.cpu_quota_saturated) flags.push('cpu_quota_saturated');
    const measurement = { workload: test, variant, writers: count, repetition, window_seconds: options.seconds, template, clone_seconds: cloneSeconds,
      attempts: context.attempts, body_bytes_min: Number.isFinite(context.body_bytes_min) ? context.body_bytes_min : null, body_bytes_max: context.body_bytes_max, handled_errors: context.handled_errors, sql_errors: context.sql_errors, error_examples: context.errors,
      consumer_errors: context.consumer_errors, ...totals, committed_events_per_second: totals.in_window_commits / options.seconds,
      notification_deliveries_in_window: inWindowNotices.length, notification_latency: percentiles(inWindowNotices),
      failures_per_second: context.failures.filter(failure => failure.finished <= end).length / options.seconds,
      failure_latency: percentiles(context.failures.filter(failure => failure.finished <= end).map(failure => failure.finished - failure.started)),
      drain_milliseconds: Math.max(0, drained - end), verified_committed_events: stored.count, verified_queue_rows: queues.count, verified_assigned_rows: queues.assigned, queue_rows_start: test.backlog * (test.quiet ? 1 : test.groups), queue_rows_end: test.backlog * (test.quiet ? 1 : test.groups) + queues.count,
      database_bytes: Number((await client.query("SELECT\n  pg_database_size(current_database()) AS bytes;")).rows[0].bytes),
      generator_cpu_cores: generatorCores, generator_event_loop_p99_ms: loopDelay.percentile(99) / 1e6,
      database_cpu_usec_per_event: cpuPerEvent(resourcesBefore, resourcesAfter, stored.count),
      ...projection,
      database_resources: databaseCpu ? { ...resourcesAfter, ...databaseCpu } : null, statements, flags,
      ...paced ? { paced, pace_window_ms: windowEnd - windowStart } : {},
      ...lifecycle ? { lifecycle: lifecycle.reports } : {},
      diagnostics: { window_start: new Date(windowStart).toISOString(), window_end: new Date(windowEnd).toISOString(),
        stats_flushed_by_writers: flushed.every(result => result.status === 'fulfilled'),
        tables: statsDelta(statsBefore.tables, statsAfter.tables, windowStart, windowEnd), indexes: statsDelta(statsBefore.indexes, statsAfter.indexes, windowStart, windowEnd),
        commits_by_second: commitsBySecond(events, start, options.seconds), queue_statements: queueStatements,
        ...options.probe ? { probe: options.probe, ...probeAnalyze ? { probe_analyze: probeAnalyze } : {} } : {},
        ...options.explain ? { explain_pass: true, plan_shapes: planShapes(explainSamples) } : {} } };
    if (test.read)
    {
      measurement.filters = Object.fromEntries(readFilters(test).map(([label]) =>
      {
        const filtered = measuredTotals(context.reads.filter(read => read.label === label), end);
        return [label, { reads_per_second: filtered.in_window_commits / options.seconds, latency: filtered.latency }];
      }));
      measurement.plans = await listPlans(test);
    }
    report.measurements.push(measurement);
    const rate = test.failing ? `failures/s=${measurement.failures_per_second.toFixed(1)} p95=${measurement.failure_latency.p95_ms?.toFixed(2) ?? 'n/a'}ms` : `commits/s=${measurement.committed_events_per_second.toFixed(1)} p95=${totals.latency.p95_ms?.toFixed(2) ?? 'n/a'}ms`;
    const cpuText = measurement.database_cpu_usec_per_event === null ? 'n/a' : `${Math.round(measurement.database_cpu_usec_per_event)}us`;
    console.log(`${test.name}: variant=${variant} writers=${count} rep=${repetition} ${rate} cpu/event=${cpuText} errors=${context.handled_errors + context.sql_errors + context.consumer_errors} flags=${flags.join(',') || 'none'}`);
    printPlans(measurement.plans);
    for (const group of lifecycle?.reports ?? []) console.log(`  ${group.consumer_group_name} lifecycle: assigned=${group.assignment.count} (peak ${group.assignment.peak.count}) confirmed=${group.confirmation.count} (peak ${group.confirmation.peak.count}) finalized=${group.finalization.count} (peak ${group.finalization.peak.count}) in ${group.window_seconds} s`);
    for (const group of paced ?? []) console.log(`  ${group.consumer_group_name} (${group.events} per ${group.seconds} s): window max=${group.window_maximum} assigned=${group.assigned_in_window} expected=${group.expected_in_window.toFixed(1)} delivered=${(group.delivered_fraction * 100).toFixed(1)}%`);
    if (options.profile === 'smoke') assert.equal(context.handled_errors + context.sql_errors + context.consumer_errors, 0, 'smoke workload must have no write errors');
    check();
  }
  finally
  {
    context = null;
    await Promise.allSettled([...consumers.values()].map(consumer => consumer.queue));
    const consumerConnections = [...consumers.values()].map(consumer => consumer.connection);
    consumers.clear();
    await Promise.allSettled([...connections, ...consumerConnections, client].filter(Boolean).map(connection => connection.end()));
    for (const connection of [...connections, ...consumerConnections]) writers.delete(connection);
    client = null;
    if (options.jobs) await cronDatabase('capacity');
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`);
  }
}
// The open loop of RFC 0065. The rules are pure functions in qa/capacity-open.js: this code only
// collects the records. The pairs of S1 are the CPU lists of the database and the generator, each
// with its cgroup directory.
let openPairs = {};
const openClock = () => performance.now();
// A wait that stops at a cancel or at the deadline of the run.
const openWait = async ms =>
{
  check();
  await delay(ms);
};
// The send of the open loop: connection i writes the aggregate capacity-<i>. The connection is free
// at the commit; the consumers finalize later. A commit that returns after abandon() still counts
// in the events, so the check of the log stays exact.
function openSend(test, connections)
{
  const active = context;
  const sql = test.publish ? "CALL log_insert_and_queue_with_retry($1, '1', $2, '1.0', $3::JSONB, NULL)" : "CALL log_insert_with_retry($1, '1', $2, '1.0', $3::JSONB, NULL)";
  return (i, record, done) =>
  {
    const body = JSON.stringify({ phase: active.id, token: `open-${record.k}`, padding: 'x'.repeat(test.paddingBytes) });
    connections[i].query(sql, [`capacity-${i}`, 'created', body]).then(result =>
    {
      const id = result.rows[0]?.event_id;
      record.event_id = id;
      if (record.outcome !== null) record.late_commit = true;
      active.events.set(id, { id, started: record.sent, finished: performance.now(), incomplete: false, notices: active.pending.get(id) ?? [] });
      active.pending.delete(id);
      done(null);
    }, error =>
    {
      active.sql_errors++;
      if (active.errors.length < 10) active.errors.push({ code: error.code ?? 'CLIENT', message: error.message.slice(0, 250) });
      done(error);
    });
  };
}
// The drain condition of a lifecycle: each committed event is finalized, and the consumers have no
// open call.
// runLoop asks only when no arrival waits or is in flight, so no commit comes later: the list of
// the committed events that are not finalized is made one time, and gets shorter.
function openSettled(test, loop)
{
  const active = context;
  let open = null;
  return () =>
  {
    if (active.consumer_work) return false;
    if (!test.lifecycle) return true;
    open = (open ?? loop.records.filter(record => record.outcome === 'committed')).filter(record => !active.finalized.has(record.event_id));
    return open.length === 0;
  };
}
// A new copy of the template for a hold or a control: the contracts of the writers above
// capacity-3, the writer connections, the consumers and the warm-up calls of prepare. The caller
// gives the name and the list of connections, so its closeDatabase also ends a copy that failed
// in the setup.
const newCopy = () => ({ database: `run_${randomUUID().replaceAll('-', '')}`, connections: [] });
async function openDatabase(test, count, variant, copy)
{
  const { database } = copy;
  copy.template = await seedTemplate(test);
  const cloneStarted = performance.now();
  await admin.query({ query_timeout: 900000, text: `CREATE DATABASE ${database} TEMPLATE ${copy.template} STRATEGY FILE_COPY;` });
  copy.clone_seconds = (performance.now() - cloneStarted) / 1000;
  if (options.jobs && test.prefetch) await startJobs(database);
  // Only the sessions of this copy measure the time of their WAL writes and syncs: two reads of the
  // clock for each. The server setting stays off, so no other workload changes.
  if (test.prefetch) await admin.query(`ALTER DATABASE ${database} SET track_wal_io_timing = ON;`);
  client = connect(databaseUri(null, database));
  await client.connect();
  await applyVariant(variant);
  await recordPlv8();
  for (let i = aggregates.length; i < count; i++) await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [`capacity-${i}`]);
  for (let i = 0; i < count; i++)
  {
    const connection = connect(databaseUri('capacity_writer', database), true);
    writers.add(connection);
    copy.connections.push(connection);
    await connection.connect();
  }
  await prepare(test, copy.connections, database);
  return copy;
}
// The end of a copy: the consumers end their calls, each connection closes, and the copy is
// dropped.
async function closeDatabase(database, connections)
{
  context = null;
  await Promise.allSettled([...consumers.values()].map(consumer => consumer.queue));
  const consumerConnections = [...consumers.values()].map(consumer => consumer.connection);
  consumers.clear();
  await Promise.allSettled([...connections, ...consumerConnections, client].filter(Boolean).map(connection => connection.end()));
  for (const connection of [...connections, ...consumerConnections]) writers.delete(connection);
  client = null;
  if (options.jobs) await cronDatabase('capacity');
  await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`);
}
// One S2 control before or after a hold (RFC 0065), on its own copy, so that the work that a
// hold leaves does not change it: a closed loop of 15 s, or an open loop at a rate for 30 s.
async function openControl(test, count, variant, type, when)
{
  const copy = newCopy();
  try
  {
    await openDatabase(test, count, variant, copy);
    return await controlOn(test, copy.connections, type, when);
  }
  finally
  {
    await closeDatabase(copy.database, copy.connections);
  }
}
async function controlOn(test, connections, type, when)
{
  context = newContext(test);
  const active = context;
  const before = await sampleResources(), signalsBefore = signalCounters(openPairs, { slice: options.limits.cgroupParent });
  let events;
  if (type === 'closed')
  {
    const end = performance.now() + controlSeconds(type) * 1000;
    await Promise.all(connections.map(async (connection, worker) =>
    {
      while (performance.now() < end)
      {
        check();
        await call(connection, worker, test);
      }
    }));
    const drained = Date.now() + DRAIN_MS;
    while (active.consumer_work && Date.now() < drained) await delay(20);
    events = [...active.events.values()].filter(event => !event.incomplete).length;
  }
  else
  {
    const t0 = openClock() + 10;
    const loop = openLoop({ rate: type, writers: connections.length, queue: options.queue ?? queueSize(type), t0, clock: openClock, send: openSend(test, connections), stopAt: t0 + controlSeconds(type) * 1000 });
    await runLoop(loop, { clock: openClock, wait: openWait, stopAt: t0 + controlSeconds(type) * 1000, settled: openSettled(test, loop) });
    events = active.events.size;
  }
  const after = await sampleResources(), signalsAfter = signalCounters(openPairs, { slice: options.limits.cgroupParent });
  context = null;
  return controlResult({ type, when, usecBefore: before?.usage_usec, usecAfter: after?.usage_usec, events, reference: controlReference.type === type ? controlReference.cpu_per_event : null,
    quiet: quiet(signalInterval(signalsBefore, signalsAfter)) });
}
// One hold (RFC 0065): the controls before, each on its own copy; then a new copy of the template,
// the warm-up calls, the warm-up span, the held span with the S1 to S4 intervals of 10 s, the
// stop, the drain, the check of the log; then the controls after. The report of the hold goes into
// the measurements at once, so a later failure keeps it.
async function openHold(test, count, variant, next, times, applies)
{
  const controls = [];
  for (const type of options.control) controls.push(await openControl(test, count, variant, type, 'before'));
  const copy = newCopy();
  try
  {
    await openDatabase(test, count, variant, copy);
    const { template, connections, clone_seconds: cloneSeconds } = copy;
    const seedStart = await seedStatistics();
    const seedLost = seedStatisticsFlag(test, seedStart);
    const lower = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS now;")).rows[0].now;
    context = newContext(test);
    const active = context;
    const queue = options.queue ?? queueSize(next.rate);
    const t0 = openClock() + 10, from = t0 + times.warm_seconds * 1000, to = from + times.hold_seconds * 1000;
    const loop = openLoop({ rate: next.rate, writers: count, queue, t0, clock: openClock, send: openSend(test, connections), stopAt: to });
    // The intervals of 10 s in the held span, the CPU time of the database and of the generator.
    const span = {};
    // The samples are at fixed times (sampleTimes); a timer can fire early, so each wait loops.
    const sampler = (async () =>
    {
      const at = sampleTimes(from, to);
      const until = async time =>
      {
        while (openClock() < time) await openWait(Math.max(1, Math.min(1000, time - openClock())));
      };
      await until(at[0]);
      const samples = [signalCounters(openPairs, { slice: options.limits.cgroupParent })];
      const cpu = process.cpuUsage();
      span.database_before = await sampleResources();
      span.stats_before = await holdStats();
      for (const time of at.slice(1))
      {
        await until(time);
        samples.push(signalCounters(openPairs, { slice: options.limits.cgroupParent }));
      }
      await until(to);
      span.database_after = await sampleResources();
      span.stats_after = await holdStats();
      const used = process.cpuUsage(cpu);
      span.generator_cores = (used.user + used.system) / 1e6 / ((to - from) / 1000);
      span.intervals = samples.slice(1).map((sample, index) => signalInterval(samples[index], sample));
    })();
    // A cancel ends the loop and the sampler: the error of the loop is the one that counts.
    sampler.catch(() =>
    {});
    const drain = await runLoop(loop, { clock: openClock, wait: openWait, stopAt: to, settled: openSettled(test, loop) });
    await sampler;
    for (const record of loop.records) if (record.event_id && active.finalized.has(record.event_id)) record.finalized = active.finalized.get(record.event_id);
    // The check of the log: each committed event is stored one time.
    const stored = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count,\n  COUNT(DISTINCT event_body ->> 'token')::INTEGER AS tokens\nFROM\n  log\nWHERE\n  event_body ->> 'phase' = $1;", [active.id])).rows[0];
    const queues = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count,\n  COUNT(consumer_finalized_queued_event)::INTEGER AS finalized\nFROM\n  consumer_queues\n  INNER JOIN log USING (event_id)\nWHERE\n  log.event_body ->> 'phase' = $1;", [active.id])).rows[0];
    assert.equal(stored.tokens, stored.count, 'no duplicate committed input tokens');
    // The clocks of the log are wall times: performance.timeOrigin moves a time of the records.
    const wall = time => performance.timeOrigin + time;
    const logRead = test.publish && test.groups ? await openLogRead(test, lower, wall(from), wall(to)) : null;
    const notices = [...active.events.values()].flatMap(event => event.notices.map(notice => notice.at));
    context = null;
    await closeDatabase(copy.database, copy.connections);
    copy.connections = [];
    for (const type of options.control) controls.push(await openControl(test, count, variant, type, 'after'));
    const databaseCpu = cpuUse(span.database_before, span.database_after, report.environment.allocation);
    const hold = holdReport({ records: loop.records, from, to, rate: next.rate, lifecycle: test.lifecycle, criteria: steadyState, applies, intervals: span.intervals, controls: controlRatios(controls, controlReference),
      limits: disturbanceLimits, generator: { cores: span.generator_cores, quota: report.environment.generator_cpu_quota }, database: { cores: databaseCpu?.cpu_seconds_per_second ?? null, cpus: report.environment.allocation.logical_cpus }, lagLimit: scheduleLagLimit,
      invalid: [...stored.count !== active.events.size ? ['log_count_differs'] : [], ...seedLost ? [seedLost] : []] });
    const flags = [...hold.flags];
    if (report.environment.database_path?.flag) flags.push('proxy_in_path');
    const reserved = report.environment.reservation_start.flags;
    if (reserved.includes('no_cpuset')) flags.push('no_cpuset');
    if (reserved.includes('generator_not_reserved')) flags.push('generator_not_reserved');
    if (reserved.includes('generator_list_changed')) flags.push('generator_list_changed');
    if (logRead?.error && logRead.log) flags.push('lifecycle_report_failed');
    if (logRead?.error && !logRead.log) flags.push('lifecycle_count_failed');
    if (stored.count !== active.events.size) flags.push('log_count_differs');
    if (drain.abandoned) flags.push('drain_abandoned');
    if (seedLost) flags.push('seed_statistics_lost');
    if (!span.database_before || !span.database_after) flags.push('database_resource_counters_unavailable');
    const measurement = { ...hold, flags, workload: test, variant, writers: count, repetition: 1, reason: next.reason, queue, times, template, clone_seconds: cloneSeconds, seed_statistics: seedStart,
      rates: fourRates({ records: loop.records, from, to, log: logRead ? logRead.log ?? { assignments: null, finalizations: null } : null, notices }),
      duration: { stats_before: span.stats_before ?? null, stats_after: span.stats_after ?? null,
        commits_per_10s: stepCounts(loop.records.filter(record => record.outcome === 'committed').map(record => record.done), t0, to),
        finalizations_per_10s: stepCounts(loop.records.map(record => record.finalized), t0, to) }, drain, controls, generator_cpu_cores: span.generator_cores, database_resources: databaseCpu,
      verified: { stored: stored.count, events: active.events.size, queue_rows: queues.count, finalized: queues.finalized, late_commits: loop.records.filter(record => record.late_commit).length },
      lifecycle: logRead, error_examples: active.errors, consumer_errors: active.consumer_errors, intervals: span.intervals,
      diagnostics: { held_from: new Date(wall(from)).toISOString(), held_to: new Date(wall(to)).toISOString() } };
    report.measurements.push(measurement);
    const { counts, rates } = measurement;
    console.log(`${test.name}: open rate=${next.rate} (${next.reason}) writers=${count} result=${hold.result}${hold.limit ? ` limit=${hold.limit}` : ''} offered=${counts.offered} committed=${counts.committed} dropped=${counts.dropped} rejected=${counts.rejected} failed=${counts.failed} commits/s=${rates.commits.toFixed(1)} finalizations/s=${rates.finalizations?.toFixed(1) ?? 'n/a'} p99=${hold.latency.from_arrival.p99_ms?.toFixed(1) ?? 'n/a'}ms disturbed=${hold.disturbed} flags=${flags.join(',') || 'none'}`);
    return { result: hold.result, limit: hold.limit };
  }
  finally
  {
    await closeDatabase(copy.database, copy.connections);
  }
}
// The open-loop run of one workload (RFC 0065): the holds of sweep, with one writer count and one
// variant. The last hold must end 60 s before the deadline of the run, so the end record fits.
async function measureOpen(test)
{
  const count = options.writers[0], variant = options.variants[0];
  const times = holdTimes({ warmSeconds: options.warmSeconds, holdSeconds: options.holdSeconds, settings: report.environment.steady_state_settings.seconds });
  const pilot = isPilot(steadyState);
  // An append workload has no finalization, so its verdict leaves that criterion out.
  const applies = Object.keys(steadyState).filter(name => test.lifecycle || name !== 'finalization_p99_ms');
  const swept = await runSweep({ rates: options.rates, pilot, deadline: deadline - 60000, holdMs: holdBudgetMs(times, options.control), clock: Date.now, hold: next => openHold(test, count, variant, next, times, applies) });
  const summary = { workload: test.name, writers: count, variant, pilot, times, holds: swept.holds.map(({ rate, reason, result, limit }) => ({ rate, reason, result, limit })),
    limit: swept.limit, lower_bound: swept.lower_bound, lower_bound_reason: swept.lower_bound_reason };
  report.open.runs.push(summary);
  console.log(`${test.name}: open loop ${pilot ? 'pilot' : 'sweep'} end: limit=${swept.limit} lower_bound=${swept.lower_bound ?? 'none'}${swept.lower_bound_reason ? ` (${swept.lower_bound_reason})` : ''}`);
}
// The two rounds of one repetition of a prefetch workload (RFC 0069, question 8), one in the smoke
// form. Each round runs each design one time.
async function measurePrefetch(test, repetition)
{
  const { rounds, designs: names } = test.prefetch;
  for (let round = (repetition - 1) * rounds; round < repetition * rounds; round++)
  {
    for (const design of roundOrder(names, round)) await prefetchCell(test, design, round);
  }
}
// The waits of the server processes during a slow call (RFC 0069, "Slow calls"): the processes
// of the calls in each state, and each other process that works or waits for its work. The holders of
// a lock are read only for a process that waits for a heavyweight lock.
async function sampleWaits(pids)
{
  return (await client.query({ query_timeout: 5000, text: "SELECT\n  a.pid,\n  a.backend_type,\n  a.state,\n  a.wait_event_type || ':' || a.wait_event AS wait,\n  CASE WHEN a.wait_event_type = 'Lock' THEN\n    pg_catalog.pg_blocking_pids(a.pid)\n  END AS blocked_by\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  a.pid <> pg_catalog.pg_backend_pid()\n  AND (a.pid = ANY ($1::INTEGER[])\n    OR a.state = 'active'\n    OR (a.state IS NULL\n      AND a.wait_event_type IS DISTINCT FROM 'Activity'));", values: [pids] })).rows;
}
// The counters of the WAL, the checkpoints and the queue tables, outside the window. Each
// connection of the cell sends its statistics first, because a server process can keep them for
// up to 10 s.
async function waitCounters(connections)
{
  await Promise.all([client, ...connections].map(connection => connection.query("SELECT\n  pg_catalog.pg_stat_force_next_flush ();")));
  const io = "COALESCE(SUM(s.writes), 0)::FLOAT8 AS writes,\n  COALESCE(SUM(s.write_time), 0)::FLOAT8 AS write_ms,\n  COALESCE(SUM(s.fsyncs), 0)::FLOAT8 AS syncs,\n  COALESCE(SUM(s.fsync_time), 0)::FLOAT8 AS sync_ms";
  const own = (await client.query(`SELECT
  p.pid::TEXT AS name,
  ${io}
FROM
  pg_catalog.unnest($1::INTEGER[]) AS p (pid)
  CROSS JOIN LATERAL pg_catalog.pg_stat_get_backend_io (p.pid) AS s
WHERE
  s.object = 'wal'
GROUP BY
  p.pid;`, [connections.map(connection => connection.processID)])).rows;
  const all = (await client.query(`SELECT
  s.backend_type AS name,
  ${io}
FROM
  pg_catalog.pg_stat_io AS s
WHERE
  s.object = 'wal'
GROUP BY
  s.backend_type
HAVING
  SUM(s.writes) + SUM(s.fsyncs) > 0;`)).rows;
  const server = (await client.query("SELECT\n  w.wal_bytes::FLOAT8 AS wal_bytes,\n  w.wal_fpi::FLOAT8 AS wal_full_page_images,\n  c.num_timed::FLOAT8 AS checkpoints_timed,\n  c.num_requested::FLOAT8 AS checkpoints_requested,\n  c.num_done::FLOAT8 AS checkpoints_done,\n  c.write_time AS checkpoint_write_ms,\n  c.sync_time AS checkpoint_sync_ms\nFROM\n  pg_catalog.pg_stat_wal AS w\n  CROSS JOIN pg_catalog.pg_stat_checkpointer AS c;")).rows[0];
  const keyed = rows => Object.fromEntries(rows.map(({ name, ...row }) => [name, row]));
  return { own: keyed(own), all: keyed(all), server: { server }, tables: (await queueStats()).tables };
}
// The statements of the cell that took SLOW_MS or more at least one time, nested statements too,
// and the pauses of the retries. pg_stat_statements replaces the constants, so the search for a
// pause uses its variable. The commit is not a part of a statement, so a slow call with no slow
// statement waited in its commit or in the client.
async function slowStatements()
{
  const rows = (await client.query("SELECT\n  LEFT (query, 200) AS query,\n  toplevel,\n  calls::INTEGER,\n  mean_exec_time AS mean_ms,\n  max_exec_time AS max_ms,\n  query LIKE '%pg_sleep%attempt%' AS retry\nFROM\n  pg_stat_statements\nWHERE\n  query NOT LIKE '%pg_stat_statements%'\n  AND (max_exec_time >= $1::FLOAT8 OR query LIKE '%pg_sleep%attempt%')\nORDER BY\n  max_exec_time DESC;", [SLOW_MS])).rows;
  return { retries: rows.filter(row => row.retry).reduce((sum, row) => sum + row.calls, 0), statements: rows.filter(row => !row.retry).slice(0, 10).map(({ retry, ...row }) => row) };
}
// One design in one round, on a new copy of the seed. The rules are pure functions in
// qa/capacity-prefetch.js: this code only sends the calls and collects the records.
async function prefetchCell(test, design, round)
{
  const { processing, load, rate, warm_seconds: warm, window_seconds: window } = test.prefetch;
  const group = 'capacity-group-0', drain = load === 'drain', pace = test.paces?.[0] ?? null;
  const seed = SEED + round;
  const arrivals = drain ? null : arrivalTimes(rate, (warm + window) * 1000, seed);
  const published = drain ? backlogSize(processing, test.consumersPerGroup, warm + window, pace) : arrivals.length;
  const times = processingTimes(processing, published, seed + 1_000_000);
  const copy = newCopy();
  try
  {
    await openDatabase(test, drain ? 1 : 2, 'check', copy);
    const { limits, most } = designs[design];
    const lower = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS now;")).rows[0].now;
    if (limits) await client.query("CALL log_insert_with_retry ('system consumer coordination', $1, 'consumer group limited', '1.0', $2::JSONB, NULL);", [group, JSON.stringify({ consumer_group_name: group, ...limits })]);
    context = newContext(test);
    const active = context;
    const pools = new Map([...consumers.keys()].map(id => [id, workerSlots()]));
    const work = new Set(), numbers = new Map();
    let running = false;
    const watched = [...copy.connections, ...[...consumers.values()].map(consumer => consumer.connection)];
    const pids = watched.map(connection => connection.processID);
    const watch = callWatch({ clock: () => performance.now(), sample: () => sampleWaits(pids), wait: delay });
    // The calls of one consumer go one after the other on its connection (SOP 0010).
    const send = (id, kind, text, event) =>
    {
      const consumer = consumers.get(id), queued = performance.now();
      const call = consumer.queue.then(() => watch.call({ kind, event, pid: consumer.connection.processID, queued }, () => consumer.connection.query(text, [group, event])));
      consumer.queue = call.catch(() =>
      {});
      return call;
    };
    const handle = async (id, event) =>
    {
      const pool = pools.get(id);
      try
      {
        await send(id, 'confirm', 'CALL consumers_confirm_with_retry ($1, $2::NUMERIC, NULL);', event);
      }
      catch (error)
      {
        // The client confirms only with a free slot, so a refusal is an error of the run. It gets
        // the flag confirmation_refused, and the event is confirmed again after a pause.
        if (error.code !== '53400') throw error;
        pool.refused(event);
        await delay(100);
        return;
      }
      const k = numbers.get(event);
      pool.started(event, times[k], performance.now());
      await delay(times[k]);
      pool.ended(event, performance.now());
      await send(id, 'finalize', 'CALL consumers_finalize_with_retry ($1, $2::NUMERIC, NULL);', event);
      pool.finalized(event, performance.now());
    };
    const pump = id =>
    {
      const pool = pools.get(id);
      for (let event = running ? pool.admit() : null; event !== null; event = pool.admit())
      {
        const handled = handle(id, event).catch(error =>
        {
          active.consumer_errors++;
          if (active.errors.length < 10) active.errors.push({ code: error.code ?? 'CLIENT', message: `consumer: ${error.message.slice(0, 240)}` });
        }).finally(() =>
        {
          work.delete(handled);
          pump(id);
        });
        work.add(handled);
      }
    };
    active.prefetch = { assigned: (id, event, body) =>
    {
      numbers.set(event, body.k);
      pools.get(id).assigned(event, body.k, performance.now());
      pump(id);
    } };
    const bodyOf = k => JSON.stringify({ phase: active.id, k, padding: 'x'.repeat(test.paddingBytes) });
    if (drain)
    {
      for (let first = 0; first < published; first += 100)
      {
        check();
        const batch = Array.from({ length: Math.min(100, published - first) }, (_, index) => first + index);
        await client.query("CALL log_insert_and_queue_batch_with_retry ($1, $2::TEXT[], 'created', '1.0', $3::JSONB[], NULL);", [aggregates[0], batch.map(String), batch.map(bodyOf)]);
      }
      await client.query("VACUUM (ANALYZE) log,\naggregates,\nconsumer_queues;");
    }
    await client.query("SELECT\n  pg_stat_statements_reset ();");
    const countersBefore = await waitCounters(watched), clockBefore = Date.now();
    const pacerRunning = pace ? await waitForPacer(warm + window + 5) : null;
    const t0 = performance.now(), from = t0 + warm * 1000, to = from + window * 1000;
    const until = async time =>
    {
      while (performance.now() < time)
      {
        check();
        await delay(Math.max(1, Math.min(250, time - performance.now())));
      }
    };
    running = true;
    for (const id of pools.keys()) pump(id);
    // The open loop: each arrival goes to a free writer, or waits for one, in its order.
    const late = [];
    const publish = async () =>
    {
      const free = copy.connections.map((connection, index) => ({ connection, index })), queue = [], sent = new Set();
      const start = (k, writer) =>
      {
        const call = watch.call({ kind: 'publish', event: k, pid: writer.connection.processID }, () => writer.connection.query("CALL log_insert_and_queue_with_retry ($1, $2, 'created', '1.0', $3::JSONB, NULL);", [aggregates[writer.index], String(k), bodyOf(k)])).catch(error =>
        {
          active.sql_errors++;
          if (active.errors.length < 10) active.errors.push({ code: error.code ?? 'CLIENT', message: error.message.slice(0, 250) });
        }).finally(() =>
        {
          sent.delete(call);
          if (queue.length) start(queue.shift(), writer);
          else free.push(writer);
        });
        sent.add(call);
      };
      for (let k = 0; k < arrivals.length;)
      {
        for (const now = performance.now(); k < arrivals.length && t0 + arrivals[k] <= now; k++)
        {
          late.push(now - t0 - arrivals[k]);
          if (free.length) start(k, free.shift());
          else queue.push(k);
        }
        check();
        await delay(1);
      }
      while (sent.size) await delay(1);
    };
    const publishing = drain ? null : publish();
    // An error of the loop stops the cell below, where it is awaited.
    publishing?.catch(() =>
    {});
    const sample = async () => ({ resources: await sampleResources(), cpu: process.cpuUsage(), at: performance.now() });
    const signals = () => signalCounters({}, { slice: options.limits.cgroupParent });
    await until(from);
    const signalsBefore = signals(), before = await sample();
    await until(to);
    const after = await sample(), signalsAfter = signals();
    // A backlog stays, so only the open work ends. An open loop ends all its work.
    if (drain) for (const pool of pools.values()) pool.stop();
    await publishing;
    const all = () => [...pools.values()].flatMap(pool => pool.records());
    const settled = () => !work.size && (drain || all().filter(record => record.finalized !== null).length === published);
    for (const end = performance.now() + DRAIN_MS; !settled() && performance.now() < end;) await delay(10);
    active.prefetch = { assigned: () =>
    {} };
    await watch.stop();
    // Before the checks below, so only the statements of the cell count. A call that is still open
    // keeps its connection, so its counters are not read.
    const slow = await slowStatements();
    const countersAfter = settled() ? await waitCounters(watched) : null, clockAfter = Date.now();
    const records = all();
    // A failed call and work that did not end make only this cell not valid, so a long run goes on.
    const errors = active.consumer_errors + active.sql_errors + active.notification_errors.length, ended = settled();
    const queues = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count,\n  COUNT(consumer_finalized_queued_event)::INTEGER AS finalized\nFROM\n  consumer_queues;")).rows[0];
    if (!errors && ended) assert.deepEqual(queues, { count: published, finalized: records.filter(record => record.finalized !== null).length }, 'the log has each event one time, and each finalization of the client');
    const rows = (await client.query({ query_timeout: 30000, text: lifecycleEventsQuery, values: [[group], lower] })).rows;
    const { attempts, unpaired } = lifecycleAttempts(rows);
    const wall = time => performance.timeOrigin + time;
    const lifecycle = lifecycleReport(attempts, unpaired, { group, from: wall(from), to: wall(to), seconds: pace?.[1] ?? 1, pace });
    const peaks = statePeaks(rows);
    const databaseCpu = cpuUse(before.resources, after.resources, report.environment.allocation);
    const cpuUsec = databaseCpu ? after.resources.usage_usec - before.resources.usage_usec : null;
    const measured = cellValues({ records, arrivals: arrivals?.map(at => t0 + at) ?? null, from, to, slots: SLOTS * pools.size, finalizedFrom: before.at, finalizedTo: after.at, cpuUsec });
    for (const pool of pools.values()) assert.ok(cellValues({ records: pool.records(), from, to, slots: SLOTS }).slot_peak <= SLOTS, 'a consumer never has more work than slots');
    const generatorCores = (after.cpu.user + after.cpu.system - before.cpu.user - before.cpu.system) / 1000 / (after.at - before.at);
    const paced = pace ? paceDelivery((await pacedTimes(test))[0], pace, wall(from), wall(to)) : null;
    const refusals = [...pools.values()].reduce((sum, pool) => sum + pool.refusals(), 0);
    const flags = prefetchFlags({ load, paced: Boolean(pace), most, peaks, started: records.filter(record => record.started !== null).length, published, timerLateP99: measured.timer_late.p99_ms,
      arrivalLateP99: drain ? null : percentiles(late).p99_ms, delays: measured.queue_delay?.samples ?? null, generatorCores, databaseCpu, refusals, errors, ended });
    if (pacerRunning === false) flags.push('pacer_not_running');
    const changes = name => countersAfter && counterChanges(countersBefore[name], countersAfter[name]);
    const waits = { ...callEvidence({ ...watch, from, to }), slow_ms: SLOW_MS, sample_ms: SAMPLE_MS, window_start: new Date(wall(from)).toISOString(), ...slow,
      wal_by_connection: changes('own'), wal_by_process: changes('all'), server: changes('server')?.server ?? null, tables: countersAfter && statsDelta(countersBefore.tables, countersAfter.tables, clockBefore, clockAfter),
      window: { ...Object.fromEntries(['io_writes', 'io_write_bytes', 'io_pressure_some_us', 'cpu_pressure_some_us'].map(key => [key, counterDelta(before.resources, after.resources, key)])), other_writes: signalInterval(signalsBefore, signalsAfter).s3 } };
    const measurement = { kind: 'prefetch', workload: test, design, limits, round, seed, variant: 'check', writers: copy.connections.length, window_seconds: window, warm_seconds: warm, slots: SLOTS, published, template: copy.template, clone_seconds: copy.clone_seconds,
      ...measured, arrival_late: drain ? null : percentiles(late), peaks, limits_exceeded: limitsExceeded(limits, peaks), refusals, paced, flags, generator_cpu_cores: generatorCores, database_resources: databaseCpu, sql_errors: active.sql_errors, consumer_errors: active.consumer_errors, error_examples: [...active.errors, ...active.notification_errors.slice(0, 10)], lifecycle: [lifecycle], waits };
    report.measurements.push(measurement);
    const number = (value, digits = 1) => value === null ? 'n/a' : value.toFixed(digits);
    console.log(`${test.name}: design=${design} round=${round} use=${number(measured.worker_use * 100)}% finalized/s=${number(measured.finalized_per_second)} delay p50/p95/p99=${number(measured.queue_delay?.p50_ms ?? null)}/${number(measured.queue_delay_p95_ms)}/${number(measured.queue_delay?.p99_ms ?? null)}ms cpu/event=${number(measured.database_cpu_usec_per_event, 0)}us peaks=${peaks.consumer.unconfirmed}+${peaks.consumer.ongoing}, unfinished ${peaks.consumer.unfinished}${paced ? ` window max=${paced.window_maximum} delivered=${number(paced.delivered_fraction * 100)}%` : ''} exceeded=${measurement.limits_exceeded.join(',') || 'none'} flags=${flags.join(',') || 'none'}`);
    const slowText = slowCallsText(waits);
    if (slowText) console.log(slowText);
    check();
  }
  catch (error)
  {
    // The cleanup can fail for the same cause, and its error would hide this one.
    console.error(`${test.name}: design=${design} round=${round} failed: ${error.stack}`);
    throw error;
  }
  finally
  {
    await closeDatabase(copy.database, copy.connections);
  }
}
// The plv8 version of the run, once, from the first run database. A run of recovery workloads
// alone also records it, so its report has each condition (issue #14).
async function recordPlv8()
{
  if (report.environment.plv8) return;
  report.environment.plv8 = (await client.query("SELECT\n  extversion\nFROM\n  pg_extension\nWHERE\n  extname = 'plv8';")).rows[0].extversion;
  assert.equal(report.environment.plv8, plv8Version);
}
// A consumer process ends while it holds an unconfirmed event (RFC 0027). The writer
// publishes in a closed loop before and after, and the report gives the time until another
// consumer finalizes the held event. In the quiet-group workload, the held event is in a
// group that gets no publications after the end.
async function measureRecovery(test, repetition, variant)
{
  const template = await seedTemplate(test);
  const database = `run_${randomUUID().replaceAll('-', '')}`;
  await admin.query({ query_timeout: 900000, text: `CREATE DATABASE ${database} TEMPLATE ${template} STRATEGY FILE_COPY;` });
  let writer;
  try
  {
    if (options.jobs) await startJobs(database);
    client = connect(databaseUri(null, database));
    await client.connect();
    await applyVariant(variant);
    await recordPlv8();
    const seedStart = await seedStatistics();
    const flags = [];
    if (seedStatisticsFlag(test, seedStart)) flags.push('seed_statistics_lost');
    writer = connect(databaseUri('capacity_writer', database), true);
    writers.add(writer);
    await writer.connect();
    await prepare(test, [writer], database);
    context = newContext(test);
    const victim = consumers.get(membersOf(test)[0][0]);
    const heldGroup = `capacity-group-${test.recover === 'quiet' ? 1 : 0}`;
    const heldAggregate = aggregates[test.recover === 'quiet' ? 1 : 0];
    const window = async () =>
    {
      const end = performance.now() + options.seconds * 1000;
      while (!stop && Date.now() < deadline && performance.now() < end) await call(writer, 0, test);
    };
    const finalizedBetween = (from, to) => [...context.finalized.values()].filter(at => at >= from && at <= to).length;
    const before = performance.now();
    await window();
    const beforeEnd = performance.now();
    // The held event is published outside the closed loop, because no one finalizes it
    // until the recovery.
    victim.hold = heldGroup;
    for (let attempt = 0; !victim.held && attempt < 50; attempt++)
    {
      const body = JSON.stringify({ phase: context.id, token: `hold-${attempt}`, padding: 'x'.repeat(test.paddingBytes) });
      const { event_id: eventId } = (await writer.query("CALL log_insert_and_queue_with_retry($1, '1', $2, '1.0', $3::JSONB, NULL)", [heldAggregate, 'created', body])).rows[0];
      context.events.set(eventId, { id: eventId, started: performance.now(), finished: performance.now(), incomplete: true, notices: context.pending.get(eventId) ?? [] });
      context.pending.delete(eventId);
      const waitUntil = Date.now() + 1000;
      while (!victim.held && context.finalized.get(eventId) === undefined && Date.now() < waitUntil) await delay(5);
    }
    assert.ok(victim.held, 'the ended consumer holds an unconfirmed event');
    victim.connection.expectedEnd = true;
    const ended = performance.now();
    if (test.ending === 'terminate') assert.equal((await client.query("SELECT\n  pg_catalog.pg_terminate_backend($1, 5000) AS ended;", [victim.pid])).rows[0].ended, true);
    else victim.connection.connection.stream.destroy();
    const gone = Date.now() + 5000;
    while ((await client.query("SELECT\n  1\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [victim.pid])).rowCount && Date.now() < gone) await delay(5);
    const backendGone = performance.now();
    const after = performance.now();
    await window();
    const afterEnd = performance.now();
    const recoveredBy = Date.now() + 10000;
    while (context.finalized.get(victim.held.eventId) === undefined && Date.now() < recoveredBy) await delay(20);
    const recovered = context.finalized.get(victim.held.eventId);
    const unfinished = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  consumer_queues\n  INNER JOIN log USING (event_id)\nWHERE\n  log.event_body ->> 'phase' = $1\n  AND consumer_queues.consumer_finalized_queued_event IS NULL;", [context.id])).rows[0].count;
    const measurement = { kind: 'recovery', workload: test, variant, writers: 1, repetition, window_seconds: options.seconds, template, seed_statistics: seedStart, flags,
      ending: test.ending, backend_gone_ms: backendGone - ended, recovered: recovered !== undefined, recovery_ms: recovered === undefined ? null : recovered - ended,
      finalized_per_second_before: finalizedBetween(before, beforeEnd) / ((beforeEnd - before) / 1000),
      finalized_per_second_after: finalizedBetween(after, afterEnd) / ((afterEnd - after) / 1000),
      unfinished_events: unfinished, consumer_errors: context.consumer_errors, ended_consumer_errors: context.ended_consumer_errors,
      handled_errors: context.handled_errors, sql_errors: context.sql_errors, error_examples: context.errors };
    report.measurements.push(measurement);
    console.log(`${test.name}: variant=${variant} rep=${repetition} recovered=${measurement.recovered} recovery=${measurement.recovery_ms?.toFixed(1) ?? 'none'}ms backend_gone=${measurement.backend_gone_ms.toFixed(1)}ms finalized/s before=${measurement.finalized_per_second_before.toFixed(1)} after=${measurement.finalized_per_second_after.toFixed(1)} unfinished=${unfinished} errors=${context.consumer_errors + context.handled_errors + context.sql_errors}`);
    if (options.profile === 'smoke') assert.equal(context.consumer_errors + context.handled_errors + context.sql_errors, 0, 'smoke workload must have no errors');
    check();
  }
  finally
  {
    context = null;
    await Promise.allSettled([...consumers.values()].map(consumer => consumer.queue));
    const consumerConnections = [...consumers.values()].map(consumer => consumer.connection);
    consumers.clear();
    // The ended consumer's connection is already closed.
    await Promise.allSettled([writer, ...consumerConnections, client].filter(connection => connection && !connection.expectedEnd).map(connection => connection.end()));
    for (const connection of [writer, ...consumerConnections]) writers.delete(connection);
    client = null;
    if (options.jobs) await cronDatabase('capacity');
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`);
  }
}
try
{
  // The CPUs of the load generator, from its own cgroup. generator_cpu_quota is at most one
  // core, for the generator_limited flag. generator_allocation has the real quota, or no quota
  // (null), and the logical CPUs that the process can use.
  let ownQuota = null;
  try
  {
    const [quota, period] = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(' ');
    ownQuota = quota === 'max' ? null : Number(quota) / Number(period);
  }
  catch
  {
    ownQuota = null;
  }
  report.environment.generator_cpu_quota = ownQuota === null ? null : Math.min(1, ownQuota);
  report.environment.generator_allocation = { cpu_quota: ownQuota, logical_cpus: availableParallelism() };
  // The CPU list of the generator and its CPU time (item 17, RFC 0061, R3), not strict.
  report.environment.generator = generatorRecord(expand(options.limits.cpuset) ?? []);
  // The checks before the database starts (SOP 0019). The report keeps their result.
  // An open-loop run with a limit that it cannot judge stops before the database starts: also a
  // run whose CPU pairs, profile or slice do not match the committed limits (item 22).
  // A measured run needs CPUSET and a reserved generator; a pilot only flags each hold.
  const reservation = options.rates ? reservationFacts({ pilot: isPilot(steadyState), cpuset: options.limits.cpuset, start: report.environment.generator }) : { refusals: [], flags: [] };
  report.environment.reservation_start = reservation;
  const refusals = options.rates ? [...openRefusals({ limits: disturbanceLimits, reference: controlReference, control: options.control, run: { cpuset: options.limits.cpuset, generator: report.environment.generator?.cpus ?? null, cpu: options.limits.cpu, memoryGiB: options.limits.memoryGiB, cgroupParent: options.limits.cgroupParent } }), ...reservation.refusals] : [];
  if (refusals.length) throw new Error(`the open loop: ${refusals.join('; ')}`);
  report.environment.preflight = await preflight(options.limits);
  report.environment.isolation = report.environment.preflight.isolation.label;
  if (report.environment.preflight.problems.length) throw new Error(`the checks before the start failed: ${report.environment.preflight.problems.join('; ')}`);
  // The common database container (RFC 0061): no swap, 4096 PIDs, and no health check after the
  // start. Each plv8 backend has 1 + min(max(CPUs - 1, 1), 16) tasks for the CPUs of the host
  // (RFC 0068), so the PID limit must hold 100 connections on a host with many CPUs.
  // One server for each data directory (RFC 0065): the container has the name of its cache
  // volume, so Docker refuses a second container on the same volume, also in a race.
  const volumeProblem = volumeProblems(await volumeUsers(cacheVolume), cacheVolume);
  if (volumeProblem.length) throw new Error(volumeProblem[0]);
  container = await databaseContainer('eventlog-qa-postgres:local', options.limits, { database: 'capacity', username: 'capacity_admin', password: 'qa-only' })
    .withName(`${cacheVolume}-server`)
    .withLabels({ 'eventlog.qa.run': process.env.QA_RUN_ID ?? 'capacity' })
    .withStartupTimeout(120000)
    .withBindMounts([{ source: cacheVolume, target: '/var/lib/postgresql' }])
    .withCopyDirectoriesToContainer([{ source: resolve('build/init'), target: '/qa/init' }, { source: resolve('migrations'), target: '/qa/migrations' }]).start()
    .catch(error =>
    {
      if (/already in use|Conflict/u.test(error.message)) throw new Error(`the cache volume ${cacheVolume} is in use: the container ${cacheVolume}-server exists. Give this run its own volume with BENCH_CACHE, or remove a stopped container of that name`);
      throw error;
    });
  report.database_limits = await verifyDatabaseContainer(container.getId(), options.limits);
  report.environment.database_path = await decideDatabasePath();
  console.log(`Database path: ${report.environment.database_path.path}${report.environment.database_path.address ? ` (${report.environment.database_path.address})` : ''}${report.environment.database_path.reason ? `: ${report.environment.database_path.reason}` : ''}`);
  console.log(`Benchmark cache: volume ${cacheVolume}`);
  await connectAdmin();
  // Copies from a stopped run.
  for (const { datname } of (await admin.query("SELECT\n  datname\nFROM\n  pg_database\nWHERE\n  datname LIKE 'run\\_%'\n  OR datname LIKE 'seed\\_%\\_partial';")).rows) await admin.query(`DROP DATABASE ${datname} WITH (FORCE);`);
  // Templates of an older seed are never used again.
  for (const { datname } of (await admin.query("SELECT\n  datname\nFROM\n  pg_database\nWHERE\n  datname LIKE 'seed\\_%'\n  AND datname NOT LIKE $1;", [`seed\\_${seedVersion}\\_%`])).rows)
  {
    await admin.query(`ALTER DATABASE ${datname} IS_TEMPLATE FALSE;`);
    await admin.query(`DROP DATABASE ${datname} WITH (FORCE);`);
  }
  // The structure is built once in each volume, as the template that every seed starts from.
  if (!(await admin.query("SELECT\n  1\nFROM\n  pg_database\nWHERE\n  datname = 'base';")).rowCount)
  {
    // A stopped run can leave base_partial and the cluster roles that its build made. A new build
    // stops on those roles, and bench-clean keeps the volume of the current structure, so only
    // ALL=1 repairs it. BENCH_VOLUMES limits ALL=1 to this volume, so the other caches stay.
    if ((await admin.query("SELECT\n  1\nFROM\n  pg_database\nWHERE\n  datname = 'base_partial';")).rowCount)
    {
      throw new Error(`incomplete benchmark cache in ${cacheVolume}: a run stopped while it built the structure. To repair it, run: make bench-clean ALL=1 EXACT=1 BENCH_VOLUMES=${cacheVolume}`);
    }
    await admin.query("CREATE DATABASE base_partial;");
    await cronDatabase('base_partial');
    for (const [directory, target] of [['build/init', 'init'], ['migrations', 'migrations']])
    {
      for (const file of sqlFiles(directory))
      {
        check();
        const result = await container.exec(['env', 'PGOPTIONS=-c statement_timeout=30000 -c lock_timeout=5000', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'capacity_admin', '-d', 'base_partial', '-f', `/qa/${target}/${file.slice(directory.length + 1)}`]);
        if (result.exitCode) throw new Error(`${file}: ${result.output}`);
      }
    }
    const base = connect(databaseUri(null, 'base_partial'));
    await base.connect();
    try
    {
      await base.query("CREATE ROLE capacity_writer LOGIN PASSWORD 'qa-only' IN ROLE writer_log,\npublisher_log;");
      await base.query("CREATE ROLE capacity_reader LOGIN PASSWORD 'qa-only' IN ROLE reader_consumer_queue,\nreader_statistics;");
      for (const aggregate of aggregates) await base.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [aggregate]);
    }
    finally
    {
      await base.end();
    }
    await cronDatabase('capacity');
    await admin.query("ALTER DATABASE base_partial RENAME TO base;");
    await admin.query("ALTER DATABASE base WITH IS_TEMPLATE TRUE ALLOW_CONNECTIONS FALSE;");
  }
  else await cronDatabase('capacity');
  // A role belongs to the cluster, so a volume that an older harness built gets the read of
  // the statistics here. The grant does nothing when the role has it.
  await admin.query("GRANT reader_statistics TO capacity_reader;");
  // The environment at the start (RFC 0061), after the restarts of the setup: a restart makes a
  // new cgroup, and its counters start again from 0. A run whose configuration differs from the
  // limits stops before a measurement.
  readCounters = counterReader({ id: container.getId(), cgroupParent: options.limits.cgroupParent, container });
  environment = async () => ({ host: hostCounters(options.limits), database: await readCounters() });
  report.environment.host_settings = hostSettings(options.limits);
  report.environment.restarts = [];
  report.environment.start = await environment();
  report.environment.allocation = effectiveAllocation(report.environment.start.database, options.limits);
  report.environment.allocation.cores = coreCount(report.environment.allocation.cpus);
  report.cache.seed_version = seedVersion;
  const startProblems = environmentProblems(options.limits, report.environment.start, report.environment.start);
  if (startProblems.length) throw new Error(`the environment differs from the limits: ${startProblems.join('; ')}`);
  // Roles belong to the cluster, so a volume built before this role existed gets it here.
  await admin.query("DO $$\nBEGIN\n  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'capacity_consumer') THEN\n    CREATE ROLE capacity_consumer LOGIN PASSWORD 'qa-only' IN ROLE writer_log;\n  END IF;\nEND;\n$$;");
  report.environment.postgres = (await admin.query("SHOW server_version;")).rows[0].server_version.split(' ')[0];
  assert.equal(report.environment.postgres, postgresVersion);
  report.environment.settings = (await admin.query("SELECT\n  name,\n  setting,\n  unit\nFROM\n  pg_settings\nWHERE\n  name IN ('shared_buffers', 'max_connections', 'synchronous_commit', 'fsync', 'full_page_writes', 'wal_level', 'server_encoding', 'default_transaction_isolation')\nORDER BY\n  name;")).rows;
  // The settings that give the times of an open-loop hold (RFC 0065), in a field of their own.
  const timing = (await admin.query("SELECT\n  name,\n  setting,\n  unit\nFROM\n  pg_settings\nWHERE\n  name IN ('autovacuum_naptime', 'checkpoint_timeout', 'max_wal_size')\nORDER BY\n  name;")).rows;
  report.environment.steady_state_settings = { rows: timing, seconds: Object.fromEntries(timing.filter(row => row.unit === 's').map(row => [row.name, Number(row.setting)])) };
  if (options.rates)
  {
    // The generator must not use a CPU of the database or a sibling (RFC 0065). S1 reads the pair of
    // the database and the pair of the generator, each with its cgroup directory.
    report.scope = 'open-loop holds (RFC 0065): offered arrivals at fixed rates, the four rates, the steady-state criteria and the disturbance of each hold';
    // The record of the generator (item 17) stays; this check is strict.
    const generatorCheck = generatorFacts(expand(options.limits.cpuset) ?? [], { strict: true });
    if (generatorCheck.problems.length) throw new Error(`the CPUs of the generator: ${generatorCheck.problems.join('; ')}`);
    openPairs = Object.fromEntries([[options.limits.cpuset, cgroupDirectory(container.getId(), options.limits.cgroupParent)], [generatorCheck.cpus, ownCgroup()]].filter(([cpus]) => cpus));
    report.open = { pilot: isPilot(steadyState), criteria: steadyState, limits: disturbanceLimits, schedule_lag_limit: scheduleLagLimit, control_reference: controlReference, control: options.control, queue: options.queue, runs: [] };
    for (const test of workloads(options.profile, options.only)) await measureOpen(test);
  }
  else for (let repetition = 1; repetition <= (options.plansOnly ? 1 : options.repetitions); repetition++)
  {
    for (const test of workloads(options.profile, options.only))
    {
      // One cell for each read workload, with no reader connections: the plans need no load.
      if (options.plansOnly)
      {
        if (test.read) await measure(test, 0, 1, options.variants[0]);
        else console.log(`${test.name}: skipped, PLANS_ONLY=1 measures only the read workloads`);
        continue;
      }
      const levels = repetition % 2 ? options.writers : [...options.writers].reverse();
      const variants = repetition % 2 ? options.variants : [...options.variants].reverse();
      if (repetition > test.repetitions) continue;
      if (test.prefetch) await measurePrefetch(test, repetition);
      else if (test.recover) for (const variant of variants) await measureRecovery(test, repetition, variant);
      else for (const count of levels) for (const variant of variants) await measure(test, count, repetition, variant);
    }
  }
  // The rules of the prefetch workloads (RFC 0069, question 8). The decision needs each workload
  // with no pace, so a part of them gives none.
  const prefetched = report.measurements.filter(row => row.kind === 'prefetch');
  if (prefetched.length)
  {
    report.scope = 'consumers that process 4 events at the same time, with a backlog or with random arrivals (RFC 0069, question 8)';
    report.prefetch = judgePrefetch(prefetched, requiredWorkloads());
    for (const line of judgementText(report.prefetch)) console.log(line);
  }
  // The CPU list of the generator again at the end (RFC 0065): a change refuses a measured run,
  // and flags each hold of a pilot.
  const reservationEnd = options.rates ? reservationFacts({ pilot: isPilot(steadyState), cpuset: options.limits.cpuset, start: report.environment.generator, end: generatorFacts(expand(options.limits.cpuset) ?? []) }) : null;
  report.environment.reservation_end = reservationEnd;
  if (reservationEnd?.flags.includes('generator_list_changed')) for (const measurement of report.measurements) if (measurement.kind === 'open') measurement.flags.push('generator_list_changed');
  // The report stays, so the reader sees the cause of a problem. A run with a problem is not
  // complete, so make bench-compare refuses it.
  await finishEnvironment(options.limits, report.environment, { read: environment, neighbors: () => otherContainers(options.limits, [container.getId()]) });
  if (reservationEnd?.refusals.length) report.environment.problems.push(`the reservation of the generator at the end: ${reservationEnd.refusals.join(', ')}`);
  finishGenerator(report.environment, options.limits);
  if (report.environment.problems.length) throw new Error(`the environment differs from the limits: ${report.environment.problems.join('; ')}`);
  report.status = 'complete';
}
catch (error)
{
  report.status = 'failed';
  report.error = error.stack;
  process.exitCode = 1;
  console.error(error.stack);
  // A failed run keeps the start record, an end record and the error as a problem (SOP 0019,
  // step 5). A run that has its end record already keeps its problems.
  if (!report.environment.problems) await finishEnvironment(options.limits, report.environment, { read: container && environment, error, neighbors: container ? () => otherContainers(options.limits, [container.getId()]) : null });
  finishGenerator(report.environment, options.limits);
}
finally
{
  context = null;
  await Promise.allSettled([...writers].map(connection => connection.end()));
  for (const connection of [client, admin]) if (connection) await connection.end().catch(() =>
  {});
  if (container) await container.stop().catch(error =>
  {
    report.cleanup_error = error.message; report.status = 'failed'; process.exitCode = 1;
  });
  report.environment.shared_host_load_end = loadavg();
  report.completed_at = new Date().toISOString();
  report.curves = options.plansOnly || options.rates ? [] : workloads(options.profile, options.only).filter(test => !test.recover && !test.prefetch).flatMap(test => options.variants.map(variant => ({ workload: test.name, variant, points: options.writers.map(count =>
  {
    const samples = report.measurements.filter(row => row.workload.name === test.name && row.variant === variant && row.writers === count);
    const rates = samples.map(row => row.committed_events_per_second);
    return { writers: count, repetitions: samples.length, median_committed_events_per_second: percentiles(rates).p50_ms,
      minimum_committed_events_per_second: rates.length ? Math.min(...rates) : null, maximum_committed_events_per_second: rates.length ? Math.max(...rates) : null,
      median_p95_call_ms: percentiles(samples.map(row => row.latency.p95_ms).filter(value => value !== null)).p50_ms,
      errors: samples.reduce((sum, row) => sum + row.handled_errors + row.sql_errors, 0), flags: [...new Set(samples.flatMap(row => row.flags))] };
  }) })));
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(`Capacity ${report.status}; curves only, no SLA. Report: ${output}`);
}
