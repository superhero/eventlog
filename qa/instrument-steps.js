import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { counterReader, spanCounters, spanDelta, withSiblings } from './environment.js';
import { databaseContainer, preflight, verifyDatabaseContainer } from './database-container.js';
import { pauseWatcher } from './watcher.js';
import { STATES, changedRow, controlValid, disturbed, memoryGrowth, outcome, pairedDifferences, spread } from './instrument-cost.js';

// The steps instrument-idle and instrument-busy of make bench-micro (RFC 0072). Each step is one
// cell. Each row has one window of each state in a balanced order: none, control (none again),
// and K reads of the host, sql or exec collector, or of the span counters. The meter is the
// same in each state: one host read and one span read at each edge of each window.

// The settings of each cell, set by the pilots of 2026-12-23 (RFC 0072, "Rules of stage 2").
// The idle cell keeps its window and K. The control of the quiet rows of the busy cell was not in
// its band, so the busy cell has a window of 8 s (pilot rule 4). With K = 40 its control was not
// in the band either. The control has no reads, so more reads in the same window make its
// difference for each read smaller: K = 160, one read each 50 ms, above the longest exec read of
// 48 ms (RFC 0072, "Control of the busy cell").
export const CELLS = {
  idle: { windowMs: 20000, reads: 20, rows: 12, sets: 1 },
  busy: { windowMs: 8000, reads: 160, rows: 30, sets: 2 },
};
// The thresholds of a changed row in each cell (pilot rule 1). The mean frequency failed rule 1
// in both cells, so it is not used (null).
export const THRESHOLDS = {
  idle: { neighbor_share: 0.05, mean_frequency_khz: null },
  busy: { neighbor_share: 0.09, mean_frequency_khz: null },
};
const NO_THRESHOLDS = { neighbor_share: null, mean_frequency_khz: null };
// The modes of the synthetic neighbor of the pilot: the load off, on in the whole row, or on
// only in the control window.
export const NEIGHBOR_MODES = ['quiet', 'steady', 'on-control'];
// The number of rows of one balanced set of the six states.
const SET = STATES.length;

// The number of measured rows of a pilot of quiet rows only (make bench-micro SIZES=...), or null
// for the rows of the cell. Only whole balanced sets are valid: the position of a window in its
// row changes its work time, and only a whole set gives each state each position one time
// (RFC 0072, "Control of the busy cell").
export function quietRows(sizes, neighbor)
{
  if (sizes === null) return null;
  if (neighbor) throw new Error('--sizes: the rows of a pilot with a neighbor are fixed');
  if (sizes.length !== 1 || sizes[0] % SET !== 0) throw new Error(`--sizes: the instrument steps take one number of rows, a multiple of ${SET}`);
  return sizes[0];
}

// The modes of the measured rows, after one row of warm-up: without a neighbor, the given number
// of rows, or the rows of the cell; with a neighbor, whole balanced sets of each mode.
export function rowModes(cell, neighbor, quiet = null)
{
  const settings = CELLS[cell];
  if (!neighbor) return Array.from({ length: quiet ?? settings.rows }, () => null);
  return Array.from({ length: settings.sets }).flatMap(() => NEIGHBOR_MODES.flatMap(mode => Array.from({ length: SET }, () => mode)));
}

// The summary of the rows of one mode: for each unit, the paired differences of each state,
// their spread and outcome, the control, the changed rows and the disturbed rule.
export function cellSummary(rows, units, reads, thresholds = NO_THRESHOLDS)
{
  const changed = rows.map(row => changedRow(STATES.map(state => row[state]), thresholds));
  return Object.fromEntries(Object.entries(units).map(([unit, key]) =>
  {
    const measure = window => window[key];
    const control = pairedDifferences(rows, 'control', measure, reads);
    const valid = controlValid(control);
    const states = Object.fromEntries(['host', 'sql', 'exec', 'span'].map(state =>
    {
      const differences = pairedDifferences(rows, state, measure);
      return [state, { ...spread(differences), outcome: outcome(differences, valid) }];
    }));
    return [unit, { control: { ...spread(control), valid }, states, changed_rows: changed.filter(Boolean).length, disturbed: disturbed(valid, changed) }];
  }));
}

// The plv8 functions of the busy cell: count calls of contract_validate with the cached validator
// on one body, the work of the validation step with no write. qa_micro_instrument_busy returns
// the time of the call on the database clock, in microseconds. Each execution of a prepared
// statement with its 4 arguments from plv8 keeps about 1.2 kB until the caller returns: one call
// of 250,000 held about 290 MB. So qa_micro_instrument_chunk does at most BUSY_CHUNK executions,
// and frees that memory when it returns. This limits the memory of one call. It does not stop
// the growth of the session. plv8 keeps about 32 bytes for each execution of a statement that
// calls a plv8 routine, until the session ends. So each row uses a new session (RFC 0072, "Cause
// of the OOM kill").
const BUSY_CHUNK = 10000;
const busyFunctions = `CREATE FUNCTION qa_micro_instrument_chunk (count INTEGER)
  RETURNS INTEGER
  LANGUAGE plv8
  AS $micro$const body = { order_id: 1, customer: 'qa', padding: 'x'.repeat(100) };
const validate = plv8.prepare('CALL contract_validate ($1, $2, $3, $4)', ['text', 'text', 'text', 'jsonb']);
try
{
  for (let i = 0; i < count; i++) validate.execute(['qa-micro', 'created', '1.0', body]);
}
finally
{
  validate.free();
}
return count;$micro$;
CREATE FUNCTION qa_micro_instrument_busy (count INTEGER)
  RETURNS DOUBLE PRECISION
  LANGUAGE plv8
  AS $micro$const chunk = plv8.prepare('SELECT qa_micro_instrument_chunk ($1)', ['int4']);
const clock = plv8.prepare("SELECT (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp ()) * 1000000)::BIGINT AS at", []);
try
{
  chunk.execute([1]);
  const start = Number(clock.execute([])[0].at);
  for (let done = 0; done < count; done += ${BUSY_CHUNK}) chunk.execute([Math.min(${BUSY_CHUNK}, count - done)]);
  return Number(clock.execute([])[0].at) - start;
}
finally
{
  chunk.free();
  clock.free();
}$micro$;`;

// The synthetic neighbor of the pilot (RFC 0072, stage 2): a second database container on the
// CPUs of the neighbor, in the slice, with the label and the limits. Its load: 2 sessions that
// scan a table of about 256 MB, 1 session that commits one row, and one exec of true each
// 100 ms. set(true) starts the load, and set(false) stops it after the statements in flight.
async function startNeighbor(limits, cpuset)
{
  const neighborLimits = { ...limits, cpuset };
  const checks = await preflight(neighborLimits);
  if (checks.problems.length) throw new Error(`the checks before the start of the neighbor failed: ${checks.problems.join('; ')}`);
  const server = await databaseContainer('eventlog-qa-postgres:local', neighborLimits, { database: 'neighbor', username: 'neighbor_admin', password: 'qa-only' })
    .withLabels({ 'eventlog.qa.run': `${process.env.QA_RUN_ID ?? 'micro'}-neighbor` })
    .withStartupTimeout(120000).start();
  const record = { cpuset, container: await verifyDatabaseContainer(server.getId(), neighborLimits), preflight: checks, load_errors: [] };
  const sessions = [];
  let on = false, stopped = false;
  const loops = [];
  try
  {
    for (let index = 0; index < 3; index++)
    {
      const session = new pg.Client({ connectionString: server.getConnectionUri() });
      session.on('error', () =>
      {});
      await session.connect();
      sessions.push(session);
    }
    await sessions[0].query("CREATE TABLE qa_neighbor_scan AS\nSELECT\n  n,\n  pg_catalog.repeat('x', 200) AS pad\nFROM\n  pg_catalog.generate_series(1, 1000000) AS n;");
    await sessions[0].query("CREATE TABLE qa_neighbor_commit (n BIGINT);");
    record.scan_bytes = Number((await sessions[0].query("SELECT\n  pg_catalog.pg_total_relation_size('qa_neighbor_scan') AS bytes;")).rows[0].bytes);
  }
  catch (error)
  {
    for (const session of sessions) await session.end().catch(() =>
    {});
    await server.stop();
    throw error;
  }
  const loop = async step =>
  {
    while (!stopped)
    {
      if (!on)
      {
        await delay(20);
        continue;
      }
      try
      {
        await step();
      }
      catch (error)
      {
        if (record.load_errors.length < 10) record.load_errors.push(error.message);
        await delay(100);
      }
    }
  };
  loops.push(loop(() => sessions[0].query("SELECT\n  pg_catalog.count(*)\nFROM\n  qa_neighbor_scan;")));
  loops.push(loop(() => sessions[1].query("SELECT\n  pg_catalog.count(*)\nFROM\n  qa_neighbor_scan;")));
  loops.push(loop(() => sessions[2].query("INSERT INTO qa_neighbor_commit (n)\nVALUES\n  (1);")));
  loops.push(loop(async () =>
  {
    await server.exec(['true']);
    await delay(100);
  }));
  return {
    record,
    set: value =>
    {
      on = value;
    },
    stop: async () =>
    {
      stopped = true;
      await Promise.all(loops);
      for (const session of sessions) await session.end().catch(() =>
      {});
      await server.stop();
    },
  };
}

// A session of the database, with the statement limit of the main session.
async function openSession(container)
{
  const session = new pg.Client({ connectionString: container.getConnectionUri(), statement_timeout: 600_000 });
  // A lost connection also rejects the query, so the step reports it.
  session.on('error', () =>
  {});
  await session.connect();
  return session;
}

// Waits until a time of performance.now().
const until = at => delay(Math.max(0, at - performance.now()));

// Runs one cell (RFC 0072). client is the session of the main database, and the step opens a
// second session for the sql collector. The watcher and each other job are paused in the cell.
// budget stops the cell after the row in progress (minutes, or null). quiet is the number of rows
// of a pilot of quiet rows only, or null. balanced gives the order of the states of a row.
export async function instrumentStep({ cell, client, container, limits, neighbor = null, budget = null, quiet = null, balanced })
{
  const settings = CELLS[cell];
  if (!limits.cpuset) throw new Error(`instrument-${cell}: the step needs CPUSET, for the span counters of the run CPUs`);
  const id = container.getId();
  // The meter and the host reader. Without the host files, the forced host collector throws.
  let meterHost;
  try
  {
    meterHost = counterReader({ id, cgroupParent: limits.cgroupParent, collector: 'host' });
  }
  catch (error)
  {
    throw new Error(`instrument-${cell}: the step needs the host files of the container (QA_CGROUP_ROOT): ${error.message}`);
  }
  const cpus = withSiblings(limits.cpuset);
  const span = () => spanCounters(cpus, { cgroupParent: limits.cgroupParent ?? null });
  const sqlSession = new pg.Client({ connectionString: container.getConnectionUri(), statement_timeout: 600_000 });
  sqlSession.on('error', () =>
  {});
  await sqlSession.connect();
  const readers = { host: counterReader({ id, cgroupParent: limits.cgroupParent, collector: 'host' }), sql: counterReader({ id, client: sqlSession, collector: 'sql' }),
    exec: counterReader({ id, container, collector: 'exec' }), span: async () => span() };
  const deadline = budget === null ? null : performance.now() + budget * 60000;
  const startedAt = new Date().toISOString();
  const interval = settings.windowMs / settings.reads;
  let neighborLoad = null, count = null, busySession = null;
  const jobs = [];
  const rows = [];
  let stoppedByBudget = false;
  try
  {
    await pauseWatcher(client);
    for (const { jobid } of (await client.query("SELECT\n  j.jobid\nFROM\n  cron.job AS j\nWHERE\n  j.active;")).rows)
    {
      await client.query("SELECT\n  cron.alter_job ($1, active => FALSE);", [jobid]);
      jobs.push(jobid);
    }
    if (cell === 'busy')
    {
      await client.query(busyFunctions);
      // The lowest of 3 warm-up calls sets the count for a call of the window length.
      const probe = 1000;
      const times = [];
      for (let call = 0; call < 3; call++) times.push(Number((await client.query("SELECT\n  qa_micro_instrument_busy ($1) AS microseconds;", [probe])).rows[0].microseconds));
      count = Math.max(1, Math.round(settings.windowMs * 1000 / (Math.min(...times) / probe)));
    }
    if (neighbor) neighborLoad = await startNeighbor(limits, neighbor);
    const modes = [null, ...rowModes(cell, neighbor, quiet)];
    for (let index = 0; index < modes.length; index++)
    {
      const mode = neighbor ? modes[index] ?? 'quiet' : null;
      const row = { index, warmup: index === 0, mode };
      if (cell === 'busy')
      {
        // A new session for each row. plv8 keeps about 32 bytes for each CALL of
        // contract_validate until the session ends (RFC 0072, "Cause of the OOM kill"). The six
        // windows of a row use the same session. One call that is not timed warms the session
        // before the first window.
        if (busySession) await busySession.end();
        busySession = await openSession(container);
        row.session_warmup_us = Number((await busySession.query("SELECT\n  qa_micro_instrument_busy ($1) AS microseconds;", [count])).rows[0].microseconds);
      }
      for (const state of balanced(STATES, index))
      {
        neighborLoad?.set(mode === 'steady' || mode === 'on-control' && state === 'control');
        const reader = ['host', 'sql', 'exec', 'span'].includes(state) ? readers[state] : null;
        const readMs = [];
        const before = { host: await meterHost(), span: span() };
        const start = performance.now();
        let workUs = null;
        if (cell === 'idle')
        {
          for (let k = 0; k < settings.reads && reader; k++)
          {
            await until(start + (k + 0.5) * interval);
            const readStart = performance.now();
            await reader();
            readMs.push(performance.now() - readStart);
          }
          await until(start + settings.windowMs);
        }
        else
        {
          let finished = false;
          const call = busySession.query("SELECT\n  qa_micro_instrument_busy ($1) AS microseconds;", [count]).finally(() =>
          {
            finished = true;
          });
          for (let k = 1; k <= settings.reads && reader; k++)
          {
            await until(start + k * interval);
            if (finished) break;
            const readStart = performance.now();
            await reader();
            readMs.push(performance.now() - readStart);
          }
          workUs = Number((await call).rows[0].microseconds);
        }
        const after = { host: await meterHost(), span: span() };
        const usage = typeof before.host.usage_usec === 'number' && typeof after.host.usage_usec === 'number' ? after.host.usage_usec - before.host.usage_usec : null;
        const facts = spanDelta(before.span, after.span, usage);
        const stall = typeof before.host.io_pressure_some_us === 'number' && typeof after.host.io_pressure_some_us === 'number' ? after.host.io_pressure_some_us - before.host.io_pressure_some_us : null;
        // anon_bytes is the anon memory of the database at the end of the window. The record
        // thus shows an increase of the memory from row to row (RFC 0072, "Cause of the OOM
        // kill").
        row[state] = { usage_usec: usage, work_us: workUs, reads: readMs.length, read_ms: readMs, ms: facts?.ms ?? null, neighbor_usec: facts?.neighbor_usec ?? null,
          mean_frequency_khz: facts?.mean_frequency_khz ?? null, core_throttle_count: facts?.core_throttle_count ?? null, package_throttle_count: facts?.package_throttle_count ?? null,
          other_work_usec: facts?.other_work_usec ?? null, io_stall_us: stall,
          anon_bytes: typeof after.host.anon === 'number' ? after.host.anon : null };
      }
      neighborLoad?.set(false);
      rows.push(row);
      console.log(`instrument-${cell} row ${index}${mode ? ` (${mode})` : ''}: ${STATES.map(state => `${state} ${row[state].usage_usec} µs/${row[state].reads}`).join(', ')}`);
      if (deadline !== null && performance.now() >= deadline && index < modes.length - 1)
      {
        stoppedByBudget = true;
        break;
      }
    }
  }
  finally
  {
    if (neighborLoad) await neighborLoad.stop();
    await busySession?.end().catch(() =>
    {});
    await sqlSession.end().catch(() =>
    {});
    if (cell === 'busy') await client.query("DROP FUNCTION IF EXISTS qa_micro_instrument_busy (INTEGER), qa_micro_instrument_chunk (INTEGER);");
    for (const jobid of jobs) await client.query("SELECT\n  cron.alter_job ($1, active => TRUE);", [jobid]);
    await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
  }
  const units = cell === 'busy' ? { cpu: 'usage_usec', work: 'work_us' } : { cpu: 'usage_usec' };
  const measured = rows.filter(row => !row.warmup);
  const groups = neighbor ? NEIGHBOR_MODES.map(mode => [mode, measured.filter(row => row.mode === mode)]) : [['all', measured]];
  return {
    cell, started_at: startedAt, window_ms: settings.windowMs, reads: settings.reads, interval_ms: interval, count, rows_planned: 1 + rowModes(cell, neighbor, quiet).length,
    rows_done: rows.length, stopped_by_budget: stoppedByBudget, thresholds: THRESHOLDS[cell], neighbor: neighborLoad?.record ?? null, memory: memoryGrowth(rows),
    summary: Object.fromEntries(groups.map(([name, group]) => [name, cellSummary(group, units, settings.reads, THRESHOLDS[cell])])), rows,
  };
}
