import pg from 'pg';
import { pauseWatcher } from './watcher.js';

// The plan of the idempotent probe (RFC 0057, "Method for the custom plans of the probe"). The
// default plan_cache_mode against a forced generic plan and against a statement form with a small
// estimate, through the real function, with one transaction for each call. A generic plan takes a
// lock on the partition of each aggregate, so the number of aggregates is a part of each cell.

const FUNCTION = 'aggregate_root_event_id(TEXT,TEXT,TEXT)';
const AGGREGATE = 'qa-plan';
const LARGE = 60000;
const WARMUP_ROUNDS = 5;
const WARMUP = 50;
const OPERATIONS = 1000;
const KINDS = ['probe_hit', 'probe_miss', 'append_hit'];
const ROOTS = { probe_hit: 'p-hit-15', probe_miss: 'p-miss-15' };

const at = (values, fraction) => [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];

const edited = (text, from, to) =>
{
  if (text.split(from).length !== 2) throw new Error(`aggregate_root_event_id changed: update the step idempotent-probe-plan (${from.trim()})`);
  return text.replace(from, to);
};

// The designs, from the definition of the kernel, each with one change. `custom` is the kernel
// (RFC 0074). `today` is the kernel before RFC 0074, with no setting, so the ratios compare with
// the runs of RFC 0057. `set_only` sets the default value, so it has only the cost of the SET
// clause in each call. `bounded` adds conditions that are always true: they only decrease the
// estimate of the rows of a root, so the default mode selects the generic plan while the number of
// aggregates is small.
export function probeDesigns(custom)
{
  const definition = edited(custom, " SET plan_cache_mode TO 'force_custom_plan'\n", '');
  const setting = mode => edited(definition, 'AS $function$', `SET plan_cache_mode = ${mode}\nAS $function$`);
  return {
    today: definition,
    control: definition,
    custom,
    set_only: setting('auto'),
    generic: setting('force_generic_plan'),
    bounded: edited(definition, 'AND a.root = $2', "AND a.root = $2\n    AND a.root >= $2\n    AND a.root <= $2\n    AND a.event_id >= (SELECT 0::NUMERIC)\n    AND a.event_id <= (SELECT 'Infinity'::NUMERIC)"),
  };
}

const callProcedure = `CREATE PROCEDURE qa_micro_probe_plan (kind TEXT, warmup INTEGER, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  found NUMERIC;
BEGIN
  FOR operation IN 1 .. warmup + operations LOOP
    IF operation = warmup + 1 THEN
      started := pg_catalog.clock_timestamp();
    END IF;
    found := NULL;
    CASE kind
    WHEN 'probe_hit' THEN
      found := aggregate_root_event_id ('${AGGREGATE}', '${ROOTS.probe_hit}', 'once');
    WHEN 'probe_miss' THEN
      found := aggregate_root_event_id ('${AGGREGATE}', '${ROOTS.probe_miss}', 'once');
    WHEN 'append_hit' THEN
      CALL log_insert_with_retry ('${AGGREGATE}', '${ROOTS.probe_hit}', 'once', '1.0', '{}'::JSONB, found);
    END CASE;
    COMMIT;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
END;
$micro$;`;

const register = (client, aggregate, event, idempotent = false) => client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', pg_catalog.jsonb_build_object('aggregate', $1::TEXT, 'event', $2::TEXT, 'idempotent', $3::BOOLEAN, 'schema', '{\"type\":\"object\"}'::JSONB));", [aggregate, event, idempotent]);

// Rows for the log and the projection, with the triggers off. The query gives root, event and n.
async function seed(client, aggregate, rows)
{
  await client.query("BEGIN;");
  await client.query("SET LOCAL session_replication_role = REPLICA;");
  await client.query(`WITH seeded AS
(
  INSERT INTO log (aggregate, root, event, version, event_body)
  SELECT
    $1,
    r.root,
    r.event,
    '1.0',
    '{}'::JSONB
  FROM (${rows}) AS r (root, event, n)
  ORDER BY
  r.n
  RETURNING
  event_id,
  aggregate,
  root
)
  INSERT INTO aggregates (aggregate, root, event_id)
  SELECT
    aggregate,
    root,
    event_id
  FROM
    seeded;`, [aggregate]);
  await client.query("COMMIT;");
}

async function unseed(client, aggregates)
{
  await client.query("BEGIN;");
  await client.query("SET LOCAL session_replication_role = REPLICA;");
  for (const table of ['aggregates', 'log']) await client.query(`DELETE FROM ${table}
WHERE aggregate = ANY ($1);`, [aggregates]);
  await client.query("COMMIT;");
}

const vacuum = async client =>
{
  for (const table of ['log', 'aggregates']) await client.query(`VACUUM ANALYZE ${table};`);
};

const largeRoot = `SELECT\n  'large',\n  'plain',\n  n\nFROM\n  pg_catalog.generate_series(1, ${LARGE}) AS n`;
const smallRoots = roots => `SELECT\n  'r' || (n / 10),\n  CASE WHEN n % 10 = 3 THEN 'once' ELSE 'plain' END,\n  n\nFROM\n  pg_catalog.generate_series(0, ${roots * 10 - 1}) AS n`;

const probe = async (client, aggregate, root) => (await client.query("SELECT\n  aggregate_root_event_id ($1, $2, 'once')::TEXT AS found;", [aggregate, root])).rows[0].found;

const firstEvent = async (client, aggregate, root) => (await client.query("SELECT\n  MIN(l.event_id)::TEXT AS found\nFROM\n  log AS l\nWHERE\n  l.aggregate = $1\n  AND l.root = $2\n  AND l.event = 'once';", [aggregate, root])).rows[0].found;

// The scans of the whole partition and their rows, the scans of the whole log, and the index
// entries of the partition, in this transaction.
const reads = async (client, aggregate) => (await client.query("SELECT\n  pg_catalog.pg_stat_get_xact_numscans(p.oid)::INTEGER AS partition_scans,\n  pg_catalog.pg_stat_get_xact_tuples_returned(p.oid)::INTEGER AS partition_scan_rows,\n  pg_catalog.pg_stat_get_xact_numscans('log'::REGCLASS)::INTEGER AS log_scans,\n  (\n    SELECT\n      SUM(pg_catalog.pg_stat_get_xact_tuples_returned(i.indexrelid))\n    FROM\n      pg_catalog.pg_index AS i\n    WHERE\n      i.indrelid = p.oid\n  )::INTEGER AS partition_entries\nFROM\n  pg_catalog.pg_class AS p\nWHERE\n  p.oid = ('aggregate_partitions.' || pg_catalog.quote_ident(aggregate_partition_name ($1)))::REGCLASS;", [aggregate])).rows[0];

const locks = async client => (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS held\nFROM\n  pg_catalog.pg_locks AS k\nWHERE\n  k.pid = pg_catalog.pg_backend_pid()\n  AND k.locktype = 'relation';")).rows[0].held;

async function inSession(connect, step)
{
  const client = await connect();
  try
  {
    return await step(client);
  }
  finally
  {
    await client.end();
  }
}

// 20 calls in one transaction, after the plan cache made its selection.
async function countedCalls(client, aggregate, root, expected, size)
{
  await client.query("BEGIN;");
  const before = await reads(client, aggregate);
  const wrong = [];
  for (let call = 0; call < 20; call++)
  {
    const found = await probe(client, aggregate, root);
    if (found !== expected) wrong.push(found);
  }
  const after = await reads(client, aggregate);
  await client.query("ROLLBACK;");
  const counted = { partition_scans: after.partition_scans - before.partition_scans, partition_scan_rows: after.partition_scan_rows - before.partition_scan_rows, log_scans: after.log_scans - before.log_scans, entries_per_call: (after.partition_entries - before.partition_entries) / 20 };
  // A plan can read one entry after the last one of the root. A scan of an empty partition reads
  // no row and does no harm, so the rule counts the rows.
  return { root, ...counted, wrong_results: wrong.length, passed: !wrong.length && !counted.partition_scan_rows && !counted.log_scans && counted.entries_per_call <= size + 1 };
}

// The correctness conditions: a large root in the aggregate of the probe itself, and a session
// that keeps its plans from an empty analyzed partition to 60,000 rows with no analyze.
async function correctness(client, connect, designs, install)
{
  const skewed = 'qa-plan-skew';
  await register(client, skewed, 'plain');
  await register(client, skewed, 'once', true);
  await seed(client, skewed, smallRoots(2000));
  await seed(client, skewed, largeRoot);
  await seed(client, skewed, "SELECT\n  'miss',\n  'plain',\n  n\nFROM\n  pg_catalog.generate_series(1, 15) AS n");
  await vacuum(client);
  const report = {}, used = [skewed];
  for (const name of Object.keys(designs).filter(design => design !== 'control'))
  {
    const grown = `qa-plan-grown-${name}`;
    used.push(grown);
    await register(client, grown, 'plain');
    await register(client, grown, 'once', true);
    const { rows: [{ partition }] } = await client.query("SELECT\n  pg_catalog.quote_ident(aggregate_partition_name ($1)) AS PARTITION;", [grown]);
    await client.query(`ALTER TABLE aggregate_partitions.${partition} SET (autovacuum_enabled = OFF);`);
    await client.query("ANALYZE aggregates;");
    await install(name);
    report[name] = await inSession(connect, async session =>
    {
      const cells = {};
      // The large root is read first and last, so the plan of the session also serves it.
      for (let call = 0; call < 3; call++) await probe(session, skewed, 'large');
      for (let call = 0; call < 10; call++) await probe(session, skewed, 'r5');
      cells.skewed_hit = await countedCalls(session, skewed, 'r5', await firstEvent(client, skewed, 'r5'), 10);
      cells.skewed_miss = await countedCalls(session, skewed, 'miss', null, 15);
      cells.skewed_no_root = await countedCalls(session, skewed, 'none', null, 0);
      cells.skewed_large = await countedCalls(session, skewed, 'large', null, LARGE);
      return cells;
    });
    // Its own session, so its first plan is a plan of the empty partition.
    Object.assign(report[name], await inSession(connect, async session =>
    {
      const cells = {};
      for (let call = 0; call < 10; call++) await probe(session, grown, 'r5');
      cells.empty = await countedCalls(session, grown, 'r5', null, 0);
      await seed(client, grown, smallRoots(LARGE / 10));
      cells.grown_hit = await countedCalls(session, grown, 'r5', await firstEvent(client, grown, 'r5'), 10);
      cells.grown_no_root = await countedCalls(session, grown, 'none', null, 0);
      return cells;
    }));
    report[name].passed = Object.values(report[name]).every(cell => cell.passed);
  }
  await unseed(client, used);
  await vacuum(client);
  return report;
}

// The plan that a session keeps, and the locks on relations that one transaction holds: after the
// selection of the plan cache, and in the transaction that has the first seven calls.
async function planFacts(connect)
{
  const facts = await inSession(connect, async session =>
  {
    for (let call = 0; call < 20; call++) await probe(session, AGGREGATE, ROOTS.probe_hit);
    const held = async statement =>
    {
      await session.query("BEGIN;");
      await session.query(statement);
      const count = await locks(session);
      await session.query("ROLLBACK;");
      return count;
    };
    const locks_probe = await held(`SELECT\n  aggregate_root_event_id ('${AGGREGATE}', '${ROOTS.probe_hit}', 'once');`);
    const append = `CALL log_insert_with_retry ('${AGGREGATE}', '${ROOTS.probe_hit}', 'once', '1.0', '{}'::JSONB, NULL);`;
    for (let call = 0; call < 20; call++) await session.query(append);
    const locks_append = await held(append);
    const notices = [];
    session.on('notice', notice => notices.push(notice.message));
    for (const setting of ["LOAD 'auto_explain';", 'SET auto_explain.log_min_duration = 0;', 'SET auto_explain.log_nested_statements = ON;', "SET auto_explain.log_level = 'notice';", "SET client_min_messages = 'notice';"]) await session.query(setting);
    await probe(session, AGGREGATE, ROOTS.probe_hit);
    const plan = notices.find(notice => /_pkey on/.test(notice) && /log_pkey/.test(notice)) ?? null;
    if (!plan) throw new Error('idempotent-probe-plan: auto_explain gave no plan of the probe');
    return { plan_kind: /Index Cond: .*\$2/.test(plan) ? 'generic' : 'custom', locks_probe, locks_append, plan: plan.split('\n').slice(0, 60) };
  });
  return { ...facts, locks_first_seven: await inSession(connect, async session =>
  {
    await session.query("BEGIN;");
    for (let call = 0; call < 7; call++) await probe(session, AGGREGATE, ROOTS.probe_hit);
    return locks(session);
  }) };
}

// The step: client is the owner session of the micro server, uri connects the sessions of the
// evidence, and sizes are the numbers of other aggregates, in ascending order, from 0.
export async function idempotentProbePlanStep({ client, uri, sizes, rounds, balanced })
{
  const connect = async () =>
  {
    const session = new pg.Client({ connectionString: uri, statement_timeout: 600_000 });
    await session.connect();
    return session;
  };
  await pauseWatcher(client);
  await register(client, AGGREGATE, 'plain');
  await register(client, AGGREGATE, 'once', true);
  await register(client, 'qa-plan-large', 'plain');
  const definition = (await client.query("SELECT\n  pg_catalog.pg_get_functiondef($1::REGPROCEDURE) AS definition;", [FUNCTION])).rows[0].definition;
  const designs = probeDesigns(definition);
  const install = name => client.query(designs[name]);
  await client.query("ALTER TABLE log SET (autovacuum_enabled = OFF);");
  const report = { sizes, large_root: LARGE, warmup: WARMUP, operations: OPERATIONS, correctness: await correctness(client, connect, designs, install), cells: {} };
  // 100,000 events in 10,000 roots of 10 events, and the two roots of 15 events of the probes.
  await seed(client, AGGREGATE, smallRoots(10000));
  await seed(client, AGGREGATE, `SELECT\n  '${ROOTS.probe_hit}',\n  CASE WHEN n = 0 THEN 'once' ELSE 'plain' END,\n  n\nFROM\n  pg_catalog.generate_series(0, 14) AS n`);
  await seed(client, AGGREGATE, `SELECT\n  '${ROOTS.probe_miss}',\n  'plain',\n  n\nFROM\n  pg_catalog.generate_series(0, 14) AS n`);
  await client.query("CALL connections_identify (NULL);");
  await client.query(callProcedure);
  await client.query("REVOKE ALL ON PROCEDURE qa_micro_probe_plan FROM PUBLIC;");
  const names = Object.keys(designs);
  let registered = 0;
  for (const size of sizes)
  {
    for (; registered < size; registered++) await register(client, `qa-plan-other-${registered}`, 'plain');
    for (const large of [false, true])
    {
      if (large) await seed(client, 'qa-plan-large', largeRoot);
      await vacuum(client);
      const times = Object.fromEntries(KINDS.map(kind => [kind, Object.fromEntries(names.map(name => [name, []]))]));
      for (let round = 0; round < WARMUP_ROUNDS + rounds; round++)
      {
        for (const name of balanced(names, round))
        {
          await install(name);
          for (const kind of KINDS)
          {
            await client.query("SELECT\n  pg_catalog.pg_sleep(0.1);");
            const { microseconds } = (await client.query("CALL qa_micro_probe_plan ($1, $2, $3, NULL);", [kind, WARMUP, OPERATIONS])).rows[0];
            if (round >= WARMUP_ROUNDS) times[kind][name].push(microseconds);
          }
        }
      }
      const facts = {};
      for (const name of names.filter(design => design !== 'control'))
      {
        await install(name);
        facts[name] = await planFacts(connect);
      }
      const partitions = (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS partitions\nFROM\n  pg_catalog.pg_inherits AS i\nWHERE\n  i.inhparent = 'aggregates'::REGCLASS;")).rows[0].partitions;
      const cell = `${size}_${large ? 'large' : 'none'}`;
      report.cells[cell] = { partitions, facts, ...Object.fromEntries(KINDS.map(kind =>
      {
        const ratios = name => times[kind][name].map((value, round) => value / times[kind].today[round]);
        const designsOf = Object.fromEntries(names.map(name => [name, { median_us: at(times[kind][name], 0.5), over_today: { p25: at(ratios(name), 0.25), median: at(ratios(name), 0.5), p75: at(ratios(name), 0.75) } }]));
        const control = designsOf.control.over_today.median;
        return [kind, { control_valid: control >= 0.98 && control <= 1.02, designs: designsOf }];
      })), raw: times };
      console.error(`idempotent-probe-plan ${cell} (${partitions} partitions): ${KINDS.map(kind => `${kind} ${names.map(name => `${name} ${report.cells[cell][kind].designs[name].median_us.toFixed(1)}`).join(', ')}`).join('; ')}; plans ${Object.entries(facts).map(([name, fact]) => `${name} ${fact.plan_kind} ${fact.locks_probe} locks`).join(', ')}`);
    }
    await unseed(client, ['qa-plan-large']);
  }
  await client.query(definition);
  await client.query("DROP PROCEDURE qa_micro_probe_plan;");
  await client.query("ALTER TABLE log RESET (autovacuum_enabled);");
  return report;
}
