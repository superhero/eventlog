import pg from 'pg';
import { pauseWatcher } from './watcher.js';

// The probe of the first commit after an idle span (item 17, RFC 0061, "Rule of the probe of the
// first commit after an idle span"). One writer appends as in qa/latency.js. Each round: a pause
// of 250 ms with no other work, one append (the idle commit), then 10 appends one after the
// other. The tenth is the steady commit. The pure functions give the outcome of the rule.

export const ROUNDS = 200;
export const IDLE_MS = 250;
export const STEADY_CALLS = 10;
export const WARMUP_CALLS = 20;
export const LATE_MS = 20;

// A value at a fraction of the sorted values: the value at the index floor(fraction * (n - 1)).
export const at = (values, fraction) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))] : null;

// The facts of one side: the p50, the p95, the largest value and the share above 20 ms.
export function sideFacts(times)
{
  return { count: times.length, p50_ms: at(times, 0.5), p95_ms: at(times, 0.95), max_ms: times.length ? Math.max(...times) : null,
    late_share: times.length ? times.filter(time => time > LATE_MS).length / times.length : null };
}

// The outcome of the rule from the pairs { idle_ms, steady_ms }. The difference of a pair is idle
// less steady. The outcome is slower after idle when the p25 of the differences is above 0, and
// not slower when their p75 is 0 or less. It is inconclusive in each other case, with fewer than
// ROUNDS pairs, or after a failed call.
export function idleOutcome(pairs, { failed = 0, rounds = ROUNDS } = {})
{
  const differences = pairs.map(pair => pair.idle_ms - pair.steady_ms);
  const p25 = at(differences, 0.25), p75 = at(differences, 0.75);
  let outcome = 'inconclusive';
  if (pairs.length >= rounds && !failed)
  {
    if (p25 > 0) outcome = 'slower after idle';
    else if (p75 <= 0) outcome = 'not slower';
  }
  return { outcome, pairs: pairs.length, failed, difference_p25_ms: p25, difference_p50_ms: at(differences, 0.5), difference_p75_ms: p75 };
}

const delay = ms => new Promise(done => setTimeout(done, ms));
// The WAL counters of the cluster. They are approximate: a backend reports to pg_stat_wal and
// pg_stat_io with a delay, so the last appends before a read can be missing. A record, not a
// measure of the rule.
const WAL = "SELECT\n  pg_catalog.json_build_object('wal', (\n      SELECT\n        pg_catalog.row_to_json(w)\n      FROM\n        pg_catalog.pg_stat_wal AS w), 'io', (\n      SELECT\n        pg_catalog.json_agg(pg_catalog.row_to_json(i))\n      FROM\n        pg_catalog.pg_stat_io AS i\n      WHERE\n        i.object = 'wal')) AS counters;";

// The step: client is the owner session of the micro server.
export async function idleCommitStep({ client, container, limits })
{
  if (!limits.cpuset) throw new Error('idle-commit: the step needs CPUSET');
  await client.query("CREATE ROLE qa_idle_writer LOGIN PASSWORD 'qa-only' IN ROLE writer_log;");
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-idle\",\"event\":\"created\",\"schema\":{\"type\":\"object\",\"required\":[\"order_id\"],\"properties\":{\"order_id\":{\"type\":\"integer\"}}}}'::JSONB);");
  const address = new URL(container.getConnectionUri());
  address.username = 'qa_idle_writer';
  address.password = 'qa-only';
  const writer = new pg.Client({ connectionString: address.toString(), statement_timeout: 10_000 });
  writer.on('error', () =>
  {});
  await writer.connect();
  const jobs = [];
  const pairs = [];
  let failed = 0;
  let n = 0;
  const append = async () =>
  {
    const start = performance.now();
    await writer.query("CALL log_insert_with_retry ('qa-idle', '1', 'created', '1.0', $1::JSONB, NULL);", [JSON.stringify({ order_id: n++ })]);
    return performance.now() - start;
  };
  const startedAt = new Date().toISOString();
  let before, after;
  try
  {
    await pauseWatcher(client);
    for (const { jobid } of (await client.query("SELECT\n  j.jobid\nFROM\n  cron.job AS j\nWHERE\n  j.active;")).rows)
    {
      await client.query("SELECT\n  cron.alter_job ($1, active => FALSE);", [jobid]);
      jobs.push(jobid);
    }
    for (let call = 0; call < WARMUP_CALLS; call++) await append();
    before = (await client.query(WAL)).rows[0].counters;
    for (let round = 0; round < ROUNDS; round++)
    {
      try
      {
        await delay(IDLE_MS);
        const idle = await append();
        let steady = null;
        for (let call = 0; call < STEADY_CALLS; call++) steady = await append();
        pairs.push({ idle_ms: idle, steady_ms: steady });
      }
      catch (error)
      {
        failed++;
        console.error(`idle-commit round ${round}: ${error.code ?? error.message}`);
      }
    }
    after = (await client.query(WAL)).rows[0].counters;
  }
  finally
  {
    await writer.end().catch(() =>
    {});
    for (const jobid of jobs) await client.query("SELECT\n  cron.alter_job ($1, active => TRUE);", [jobid]);
    await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
  }
  const result = idleOutcome(pairs, { failed });
  console.log(`idle-commit: ${result.outcome}; differences p25 ${result.difference_p25_ms?.toFixed(3)} ms, p50 ${result.difference_p50_ms?.toFixed(3)} ms, p75 ${result.difference_p75_ms?.toFixed(3)} ms`);
  return { started_at: startedAt, rounds: ROUNDS, idle_ms: IDLE_MS, steady_calls: STEADY_CALLS, warmup_calls: WARMUP_CALLS, ...result,
    idle: sideFacts(pairs.map(pair => pair.idle_ms)), steady: sideFacts(pairs.map(pair => pair.steady_ms)), wal_before: before ?? null, wal_after: after ?? null, raw: pairs };
}

// The probe of 4 writers after a held lock (RFC 0061, "Rule of the probe of 4 writers after a
// held lock"): the shared-4-held pattern of qa/latency.js.
export const HELD_ROUNDS = 100;
export const HELD_WRITERS = 4;
export const LONG_MS = 100;

// The outcome of the second rule from the rounds { held_ms, steady_ms, waiters }. A round with
// fewer than HELD_WRITERS waiters before the release did not test the hold, so it counts as a
// failed round. The two explains_ values are null when rounds are missing or a round failed:
// the rule does not define them for such a run.
export function heldOutcome(rounds, { failed = 0 } = {})
{
  const short = rounds.filter(round => !(round.waiters >= HELD_WRITERS)).length;
  const failures = failed + short;
  const base = idleOutcome(rounds.map(round => ({ idle_ms: round.held_ms, steady_ms: round.steady_ms })), { failed: failures, rounds: HELD_ROUNDS });
  const outcome = { 'slower after idle': 'slower after the hold', 'not slower': 'not slower', 'inconclusive': 'inconclusive' }[base.outcome];
  const held = rounds.map(round => round.held_ms);
  const lateShare = held.length ? held.filter(time => time > LATE_MS).length / held.length : null;
  const complete = rounds.length >= HELD_ROUNDS && failures === 0;
  return { ...base, outcome, short_rounds: short, late_share: lateShare, explains_late_calls: complete ? lateShare >= 0.1 : null, explains_long_event: complete ? held.some(time => time > LONG_MS) : null };
}

// The count of the writer sessions that wait for an advisory lock.
const WAITERS = "SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  pg_catalog.pg_locks\nWHERE\n  locktype = 'advisory'\n  AND NOT granted\n  AND pid = ANY ($1);";

// The step: client is the owner session of the micro server.
export async function heldCommitStep({ client, container, limits })
{
  if (!limits.cpuset) throw new Error('idle-commit-4: the step needs CPUSET');
  await client.query("CREATE ROLE qa_held_writer LOGIN PASSWORD 'qa-only' IN ROLE writer_log;");
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-held\",\"event\":\"created\",\"schema\":{\"type\":\"object\",\"required\":[\"order_id\"],\"properties\":{\"order_id\":{\"type\":\"integer\"}}}}'::JSONB);");
  const address = new URL(container.getConnectionUri());
  const holder = new pg.Client({ connectionString: address.toString(), statement_timeout: 10_000 });
  address.username = 'qa_held_writer';
  address.password = 'qa-only';
  const writers = Array.from({ length: HELD_WRITERS }, () => new pg.Client({ connectionString: address.toString(), statement_timeout: 10_000 }));
  for (const session of [holder, ...writers]) session.on('error', () =>
  {});
  await Promise.all([holder, ...writers].map(session => session.connect()));
  const jobs = [];
  const rounds = [];
  let failed = 0;
  let n = 0;
  const append = async writer =>
  {
    const start = performance.now();
    await writer.query("CALL log_insert_with_retry ('qa-held', '1', 'created', '1.0', $1::JSONB, NULL);", [JSON.stringify({ order_id: n++ })]);
    return { start, end: performance.now() };
  };
  const startedAt = new Date().toISOString();
  let before, after;
  try
  {
    await pauseWatcher(client);
    for (const { jobid } of (await client.query("SELECT\n  j.jobid\nFROM\n  cron.job AS j\nWHERE\n  j.active;")).rows)
    {
      await client.query("SELECT\n  cron.alter_job ($1, active => FALSE);", [jobid]);
      jobs.push(jobid);
    }
    for (const writer of writers) for (let call = 0; call < WARMUP_CALLS; call++) await append(writer);
    before = (await client.query(WAL)).rows[0].counters;
    const pids = writers.map(writer => writer.processID);
    for (let round = 0; round < HELD_ROUNDS; round++)
    {
      let first = [];
      try
      {
        await holder.query('BEGIN;');
        await holder.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('qa-held', 0));");
        first = writers.map(writer => append(writer));
        await delay(IDLE_MS);
        // The writers that wait for the lock, read before the release (as qa/latency.js does).
        const waiters = (await client.query(WAITERS, [pids])).rows[0].count;
        await holder.query('ROLLBACK;');
        const released = performance.now();
        const ends = await Promise.all(first);
        const held = Math.max(...ends.map(call => call.end)) - released;
        const tenth = await Promise.all(writers.map(async writer =>
        {
          let last = null;
          for (let call = 0; call < STEADY_CALLS; call++) last = await append(writer);
          return last.end - last.start;
        }));
        rounds.push({ held_ms: held, steady_ms: Math.max(...tenth), waiters });
        if (waiters < HELD_WRITERS) console.error(`idle-commit-4 round ${round}: ${waiters} of ${HELD_WRITERS} writers waited for the lock`);
      }
      catch (error)
      {
        failed++;
        // The release first, so the open appends end and their errors have a handler.
        await holder.query('ROLLBACK;').catch(() =>
        {});
        await Promise.allSettled(first);
        console.error(`idle-commit-4 round ${round}: ${error.code ?? error.message}`);
      }
    }
    after = (await client.query(WAL)).rows[0].counters;
  }
  finally
  {
    await Promise.all([holder, ...writers].map(session => session.end().catch(() =>
    {})));
    for (const jobid of jobs) await client.query("SELECT\n  cron.alter_job ($1, active => TRUE);", [jobid]);
    await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
  }
  const result = heldOutcome(rounds, { failed });
  console.log(`idle-commit-4: ${result.outcome}; late share ${result.late_share}; explains late calls ${result.explains_late_calls}; explains a long event ${result.explains_long_event}`);
  return { started_at: startedAt, rounds: HELD_ROUNDS, writers: HELD_WRITERS, hold_ms: IDLE_MS, steady_calls: STEADY_CALLS, warmup_calls: WARMUP_CALLS, ...result,
    held: sideFacts(rounds.map(round => round.held_ms)), steady: sideFacts(rounds.map(round => round.steady_ms)), wal_before: before ?? null, wal_after: after ?? null, raw: rounds };
}
