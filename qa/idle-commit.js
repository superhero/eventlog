import pg from 'pg';
import { pauseWatcher } from './watcher.js';

// The probe of the first commit after an idle span (item 17, RFC 0061, "Rule of the probe of the
// first commit after an idle span"). One writer appends as in qa/latency.js. Each round: a pause
// of 250 ms with no other work, one append (the idle commit), then 10 appends one after the
// other; the tenth is the steady commit. The pure functions give the outcome of the rule.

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

// The outcome of the rule from the pairs { idle_ms, steady_ms }: slower after idle when the p25
// of the differences (idle less steady) is above 0, not slower when their p75 is 0 or less, and
// inconclusive in each other case, with fewer than ROUNDS pairs, or after a failed call.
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
