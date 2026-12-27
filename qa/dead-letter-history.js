import { medianInterval } from './pace-window.js';
import { pauseWatcher } from './watcher.js';

// The history of the handled dead letters of all groups (RFC 0053, "Benchmark plan of stage 1").
// The step compares the built read with designs that give one list of all groups in the order of
// the dead-lettered time. The functions before the step are pure, so a test proves them.

export const GROUPS = Array.from({ length: 10 }, (_, index) => `qa-dl-g${index}`);
export const AGGREGATES = Array.from({ length: 20 }, (_, index) => `qa-dl-a${index}`);
export const ROW_LIMIT = 1001;
const TIE_RANK = 1000;
const ROUND_MS = 1200;
const LEAST_ROUNDS = 28;
// The most calls in a round. A read of 0.36 ms needs about 3,300 calls for a round (RFC 0053).
const MOST_CALLS = 5000;
// The limits of RFC 0053. They are set before the runs: never change them after one.
export const LIMITS = { controlLow: 0.98, controlHigh: 1.02, intervalWidth: 0.04, referenceRoundMs: 800, recordedMs: 57.8, recordedSize: 10 };

export const INDEX_2 = 'qa_micro_dl_handled_time_2';
export const INDEX_3 = 'qa_micro_dl_handled_time_3';
const HANDLED = 'consumer_queues_dead_letters_handled';
export const BENCH_INDEXES = {
  [INDEX_2]: `CREATE INDEX ${INDEX_2} ON consumer_queues (consumer_dead_lettered_queued_event, event_id)
WHERE
  consumer_handled_queued_event IS NOT NULL AND consumer_dead_lettered_queued_event IS NOT NULL;`,
  [INDEX_3]: `CREATE INDEX ${INDEX_3} ON consumer_queues (consumer_dead_lettered_queued_event, event_id, consumer_group_name)
WHERE
  consumer_handled_queued_event IS NOT NULL AND consumer_confirmed_queued_event IS NOT NULL;`,
};

// The cells (S4). A cell with `ties` gets tie rows. A cell with `accepted` can give the limit.
const [LARGE_GROUP, SMALL_GROUP] = [GROUPS[0], GROUPS[9]];
const [LARGE_AGGREGATE, SMALL_AGGREGATE] = AGGREGATES;
export const CELLS = {
  open_none: { handled: false, aggregate: null, group: null, ties: true, accepted: true },
  open_large_group: { handled: false, aggregate: null, group: LARGE_GROUP, accepted: true },
  open_small_group: { handled: false, aggregate: null, group: SMALL_GROUP, accepted: true },
  open_large_aggregate: { handled: false, aggregate: LARGE_AGGREGATE, group: null, ties: true, accepted: true },
  handled_none: { handled: true, aggregate: null, group: null, ties: true },
  handled_large_group: { handled: true, aggregate: null, group: LARGE_GROUP, accepted: true },
  handled_small_group: { handled: true, aggregate: null, group: SMALL_GROUP, accepted: true },
  handled_large_aggregate: { handled: true, aggregate: LARGE_AGGREGATE, group: null, ties: true },
  handled_small_aggregate: { handled: true, aggregate: SMALL_AGGREGATE, group: null, ties: true },
  handled_large_group_large_aggregate: { handled: true, aggregate: LARGE_AGGREGATE, group: LARGE_GROUP },
  handled_small_group_small_aggregate: { handled: true, aggregate: SMALL_AGGREGATE, group: SMALL_GROUP },
};

// The designs (S5): the routine that each one calls, its direction, and if its order has the
// group key.
const BUILT = 'consumer_queue_read_dead_letters';
export const DESIGNS = {
  dead_lettered: { routine: BUILT },
  control: { routine: BUILT },
  dead_lettered_desc: { routine: BUILT, descending: true },
  dead_lettered_serial: { routine: 'qa_micro_history_serial' },
  dead_lettered_desc_serial: { routine: 'qa_micro_history_serial', descending: true },
  total_incremental: { routine: 'qa_micro_history_total', total: true },
  total_incremental_desc: { routine: 'qa_micro_history_total', total: true, descending: true },
  index2_ties: { routine: 'qa_micro_history_index2_ties' },
  index2_incremental: { routine: 'qa_micro_history_index2', total: true },
  index2_incremental_desc: { routine: 'qa_micro_history_index2', total: true, descending: true },
  index3: { routine: 'qa_micro_history_index3', total: true },
  index3_desc: { routine: 'qa_micro_history_index3', total: true, descending: true },
  index3_serial: { routine: 'qa_micro_history_index3_serial', total: true },
  index3_desc_serial: { routine: 'qa_micro_history_index3_serial', total: true, descending: true },
  merge: { routine: 'qa_micro_history_merge', total: true },
  merge_desc: { routine: 'qa_micro_history_merge', total: true, descending: true },
};
const BUILT_DESIGNS = ['dead_lettered', 'control', 'dead_lettered_desc', 'dead_lettered_serial', 'dead_lettered_desc_serial'];

export function designsOf(cell)
{
  if (!cell.handled) return [...BUILT_DESIGNS, 'total_incremental', 'total_incremental_desc'];
  if (cell.group !== null) return [...BUILT_DESIGNS, 'index3'];
  return ['dead_lettered', 'control', 'index2_ties', 'index2_incremental', 'index2_incremental_desc', 'index3', 'index3_desc', 'index3_serial', 'index3_desc_serial', 'merge', 'merge_desc'];
}

// The designs of a cell that get timed rounds. In the small aggregate with no group, a call reads 280
// to 680 MB at size 10, so the ties and the merge have only the row check and the plan there.
export function timedOf(cell)
{
  const designs = designsOf(cell);
  return cell.handled && cell.group === null && cell.aggregate === SMALL_AGGREGATE ? designs.filter(name => name !== 'index2_ties' && !name.startsWith('merge')) : designs;
}

// The rounds of a cell: whole sets of the balanced order, at least 28 rounds. A set has one row for
// each design, or two with an odd number of designs (`balancedOrders` in qa/microbench.js).
export function roundsOf(designs, least = LEAST_ROUNDS)
{
  const set = designs % 2 ? 2 * designs : designs;
  return Math.ceil(least / set) * set;
}

const edited = (text, from, to) =>
{
  const parts = text.split(from);
  if (parts.length !== 2) throw new Error(`dead-letter-history: the lineage routine changed; update its copies (${from.trim()})`);
  return parts.join(to);
};

// The copies of the built routine, each with one change (S5). `source` is the text of lineage/0083
// with its build settings.
export function historyRoutines(source)
{
  const start = source.indexOf(`CREATE FUNCTION ${BUILT}`), end = source.lastIndexOf('$$;');
  if (start < 0 || end < start) throw new Error('dead-letter-history: the lineage has no routine to copy');
  const built = source.slice(start, end + 3);
  const incrementalOff = '  SET enable_incremental_sort = OFF\n';
  const named = (text, name) => edited(text, `CREATE FUNCTION ${BUILT} `, `CREATE FUNCTION ${name} `);
  const serial = text => edited(text, '  SET enable_sort = OFF\n', '  SET enable_sort = OFF\n  SET max_parallel_workers_per_gather = 0\n');
  const incremental = text => edited(text, incrementalOff, '  SET enable_incremental_sort = ON\n');
  // The last statements of the branch of the dead-lettered time.
  const timeBranch = (text, statements) => edited(text, '\n  ELSE\n    -- The rows are sorted in memory.', `\n${statements}\n  ELSE\n    -- The rows are sorted in memory.`);
  const handled = "state_predicate := 'q.consumer_handled_queued_event IS NOT NULL";
  const term = (text, column) => edited(text, `${handled}';`, `${handled} AND q.${column} IS NOT NULL';`);
  const order = "'q.consumer_dead_lettered_queued_event' || direction || ', q.event_id' || direction";
  const groupKey = " || ', q.consumer_group_name' || direction";
  // With no group filter, the aggregate is an equality, so an index on the time gives the order.
  const timeOrder = total => `    IF group_filter IS NULL AND consumer_filter IS NULL THEN
      filters := CASE WHEN aggregate_filter IS NULL THEN '' ELSE ' AND q.aggregate = $1' END;
      ordering := ${order}${total ? groupKey : ''};
    END IF;`;
  // The first rows of each group from the index of lineage/0147, and one sort that merges them. The
  // groups come from the same index, one lookup for each group.
  const merge = `    IF group_filter IS NULL AND consumer_filter IS NULL THEN
      filters := '';
      ordering := ${order}${groupKey};
      source := '(WITH RECURSIVE found AS ((SELECT h.consumer_group_name FROM consumer_queues AS h WHERE h.consumer_handled_queued_event IS NOT NULL ORDER BY h.consumer_group_name LIMIT 1) UNION ALL SELECT (SELECT h.consumer_group_name FROM consumer_queues AS h WHERE h.consumer_handled_queued_event IS NOT NULL AND h.consumer_group_name > f.consumer_group_name ORDER BY h.consumer_group_name LIMIT 1) FROM found AS f WHERE f.consumer_group_name IS NOT NULL) SELECT q.* FROM found AS f CROSS JOIN LATERAL (SELECT q.* FROM consumer_queues AS q WHERE q.consumer_group_name = f.consumer_group_name AND ' || state_predicate || CASE WHEN aggregate_filter IS NULL THEN '' ELSE ' AND q.aggregate = $1' END || ' ORDER BY ' || ${order} || ' LIMIT $4) AS q ORDER BY ' || ordering || ' LIMIT $4) AS q';
    END IF;`;
  const index2 = total => timeBranch(term(built, 'consumer_dead_lettered_queued_event'), timeOrder(total));
  const index3 = timeBranch(term(built, 'consumer_confirmed_queued_event'), timeOrder(true));
  const routines = {
    qa_micro_history_serial: serial(built),
    qa_micro_history_total: incremental(timeBranch(built, `    ordering := ordering${groupKey};`)),
    qa_micro_history_index2_ties: index2(false),
    qa_micro_history_index2: incremental(index2(true)),
    qa_micro_history_index3: index3,
    qa_micro_history_index3_serial: serial(index3),
    qa_micro_history_merge: timeBranch(built, merge),
  };
  return Object.fromEntries(Object.entries(routines).map(([name, text]) => [name, named(text, name)]));
}

// The indexes of the queue, the sorts, the workers and the time of the JIT compiler of a plan of
// auto_explain (S7). `jit_ms` is null when the plan does not use the compiler.
export function planFacts(notice)
{
  const lines = notice.split('\n').map(line => line.trim());
  const names = lines.flatMap(line => /Index (?:Only )?Scan (?:Backward )?using (\S+)/u.exec(line)?.[1] ?? /Bitmap Index Scan on (\S+)/u.exec(line)?.[1] ?? []);
  return { queue_indexes: [...new Set(names)].filter(name => /^(?:consumer_queues|qa_micro)_/u.test(name)).sort(),
    sort: lines.some(line => /^(?:->\s+)?Sort\s+\(/u.test(line)), incremental_sort: lines.some(line => /^(?:->\s+)?Incremental Sort\s+\(/u.test(line)),
    workers_launched: Number(/Workers Launched: (\d+)/u.exec(notice)?.[1] ?? 0), jit_ms: lines.includes('JIT:') ? Number(/Timing: .*\bTotal ([\d.]+) ms/u.exec(notice)?.[1] ?? Number.NaN) : null };
}

// The ranks of the ties of a cell with `count` rows (S2): rank 1000 in each direction, or the middle
// rank, which serves the two directions.
export function tieRanks(count)
{
  return count < 2 * TIE_RANK ? [{ rank: Math.ceil(count / 2), descending: false }] : [{ rank: TIE_RANK, descending: false }, { rank: TIE_RANK, descending: true }];
}

// The two groups of a tie, from the groups 1 to 8 with no row of the event, in descending order.
export function tieGroups(present)
{
  return GROUPS.slice(1, 9).filter(group => !present.includes(group)).reverse().slice(0, 2);
}

// The mean of the two middle values with an even number of values.
export function median(values)
{
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
const at = (values, fraction) => [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];

const samePlan = (a, b) => JSON.stringify([a.queue_indexes, a.sort, a.incremental_sort]) === JSON.stringify([b.queue_indexes, b.sort, b.incremental_sort]);

// The facts and the validity of a cell (S8), from the rounds of each design: the times, the real
// time of each round, the quota pause of each round (null when it is not known) and the plans.
export function judgeCell({ times, roundMs, throttledUs, plans })
{
  const designs = Object.fromEntries(Object.keys(times).map(name =>
  {
    const ratios = times[name].map((value, round) => value / times.dead_lettered[round]);
    const throttled = throttledUs[name].some(value => value === null) ? null : throttledUs[name].filter(value => value > 0).length;
    return [name, { median_ms: median(times[name]), p25_ms: at(times[name], 0.25), p75_ms: at(times[name], 0.75), min_ms: Math.min(...times[name]), max_ms: Math.max(...times[name]),
      over_reference_median: median(ratios), over_reference_p25: at(ratios, 0.25), over_reference_p75: at(ratios, 0.75),
      round_ms_min: Math.min(...roundMs[name]), round_ms_median: median(roundMs[name]), throttled_rounds: throttled, plan: plans[name] }];
  }));
  const interval = medianInterval(times.control.map((value, round) => value / times.dead_lettered[round]));
  const ratio = designs.control.over_reference_median;
  const problems = [];
  if (!(ratio >= LIMITS.controlLow && ratio <= LIMITS.controlHigh)) problems.push(`the control is ${ratio.toFixed(4)}`);
  if (!interval || interval.high - interval.low > LIMITS.intervalWidth) problems.push(`the interval of the control is ${interval ? `${interval.low.toFixed(4)} to ${interval.high.toFixed(4)}` : 'not known'}`);
  for (const name of ['dead_lettered', 'control'])
  {
    if (designs[name].throttled_rounds !== 0) problems.push(`${name} has ${designs[name].throttled_rounds ?? 'an unknown number of'} throttled rounds`);
  }
  if (!samePlan(plans.control, plans.dead_lettered)) problems.push('the control has another plan than the reference');
  return { valid: problems.length === 0, problems, control_interval: interval, designs };
}

// The upper limit of a run, and the verdicts of each design against it and against the recorded limit
// (RFC 0053, "Upper limit"). Only a valid cell gives the limit or a verdict. `cells` has the name of
// each cell of CELLS with its judged facts. A throttled design has no verdict.
export function judgeRun(cells, size)
{
  const accepted = Object.keys(cells).filter(name => CELLS[name].accepted);
  const valid = accepted.filter(name => cells[name].valid);
  const longest = valid.length ? Math.max(...valid.map(name => cells[name].designs.dead_lettered.median_ms)) : null;
  const limits = { longest_accepted_ms: longest, upper_limit_ms: longest === null ? null : 2 * longest, recorded_limit_ms: size === LIMITS.recordedSize ? LIMITS.recordedMs : null,
    accepted_cells: accepted, invalid_accepted_cells: accepted.filter(name => !cells[name].valid) };
  const verdicts = Object.fromEntries(Object.entries(cells).map(([name, cell]) => [name, Object.fromEntries(Object.entries(cell.designs).map(([design, facts]) =>
  {
    const below = limit => limit === null || !cell.valid || facts.throttled_rounds !== 0 ? null : facts.median_ms < limit;
    const own = below(limits.upper_limit_ms), recorded = below(limits.recorded_limit_ms);
    return [design, { below_run_limit: own, below_recorded_limit: recorded, fit: own === null ? null : own && recorded !== false,
      limit_in_p25_p75: [limits.upper_limit_ms, limits.recorded_limit_ms].some(limit => limit !== null && facts.p25_ms <= limit && facts.p75_ms >= limit) }];
  }))]));
  return { limits, verdicts };
}

// The plan that gate lines 3 and 4 ask of a design: an index that it must read, and the sorts. A
// field that is null is not asked.
export function expectedPlan(cellName, design)
{
  const cell = CELLS[cellName], grouped = cell.group !== null;
  const ask = (index, sort, incremental) => ({ index, sort, incremental });
  if (BUILT_DESIGNS.includes(design))
  {
    if (grouped && cell.aggregate !== null || cell.aggregate === SMALL_AGGREGATE) return ask(null, null, null);
    if (cell.handled) return ask(HANDLED, !grouped, false);
    return ask(`consumer_queues_dead_letters${grouped ? '_group' : cell.aggregate !== null ? '_aggregate' : ''}`, false, false);
  }
  if (design.startsWith('total_incremental')) return ask(null, false, !grouped);
  if (design.startsWith('merge')) return ask(HANDLED, null, null);
  if (design === 'index2_ties') return ask(INDEX_2, false, false);
  if (design.startsWith('index2')) return ask(INDEX_2, false, true);
  return ask(grouped ? HANDLED : INDEX_3, false, false);
}

// The problems of gate lines 1 to 4 (S9). `untimed` has the plans of the designs with no rounds. An
// empty list is a pass. Line 5 is the time of the run.
export function gateProblems(cells)
{
  const problems = [];
  for (const [name, cell] of Object.entries(cells))
  {
    for (const problem of cell.problems) problems.push(`line 1: ${name}: ${problem}`);
    const shortest = cell.designs.dead_lettered.round_ms_min;
    if (!(shortest >= LIMITS.referenceRoundMs)) problems.push(`line 2: ${name}: a round of the reference took ${shortest.toFixed(0)} ms`);
    for (const [design, { plan }] of Object.entries({ ...cell.designs, ...cell.untimed }))
    {
      const line = BUILT_DESIGNS.includes(design) ? 3 : 4;
      const expected = expectedPlan(name, design);
      const other = plan.queue_indexes.filter(index => [INDEX_2, INDEX_3].includes(index) && index !== expected.index);
      if (other.length) problems.push(`line ${line}: ${name}: ${design} reads ${other.join(', ')}`);
      if (expected.index !== null && !plan.queue_indexes.includes(expected.index)) problems.push(`line ${line}: ${name}: ${design} reads ${plan.queue_indexes.join(', ') || 'no index'}, not ${expected.index}`);
      if (expected.sort !== null && plan.sort !== expected.sort) problems.push(`line ${line}: ${name}: ${design} has ${plan.sort ? 'a' : 'no'} Sort`);
      if (expected.incremental !== null && plan.incremental_sort !== expected.incremental) problems.push(`line ${line}: ${name}: ${design} has ${plan.incremental_sort ? 'an' : 'no'} Incremental Sort`);
    }
  }
  return problems;
}

const literal = value => value === null ? 'NULL' : `'${value}'`;
const readOf = (cell, design) => `SELECT
  *
FROM
  ${DESIGNS[design].routine} (aggregate_filter => ${literal(cell.aggregate)}, group_filter => ${literal(cell.group)}, row_limit => ${ROW_LIMIT}, handled_filter => ${cell.handled}, sort_column => 'dead lettered', descending => ${Boolean(DESIGNS[design].descending)})`;
const whereOf = cell => [cell.handled ? 'q.consumer_handled_queued_event IS NOT NULL' : 'q.consumer_dead_lettered_queued_event IS NOT NULL\n  AND q.consumer_handled_queued_event IS NULL',
  ...cell.aggregate === null ? [] : [`q.aggregate = ${literal(cell.aggregate)}`], ...cell.group === null ? [] : [`q.consumer_group_name = ${literal(cell.group)}`]].join('\n  AND ');

// The rows of a cell in the total order: the time, the event ID and the group.
async function totalOrder(client, cell, descending, limit, offset = 0)
{
  const direction = descending ? ' DESC' : '';
  return (await client.query(`SELECT
  q.event_id,
  q.consumer_group_name
FROM
  consumer_queues AS q
WHERE
  ${whereOf(cell)}
ORDER BY
  q.consumer_dead_lettered_queued_event${direction},
  q.event_id${direction},
  q.consumer_group_name${direction}
LIMIT ${limit} OFFSET ${offset};`)).rows;
}
const countOf = async (client, cell) => Number((await client.query(`SELECT
  pg_catalog.count(*) AS count
FROM
  consumer_queues AS q
WHERE
  ${whereOf(cell)};`)).rows[0].count);
const isTie = rows => rows.length === 3 && new Set(rows.map(row => row.event_id)).size === 1;

// The tie rows (S2), from the widest filter to the narrowest: the order of CELLS.
async function seedTies(client)
{
  const ties = [];
  for (const [name, cell] of Object.entries(CELLS).filter(([, { ties: wanted }]) => wanted))
  {
    for (const { rank, descending } of tieRanks(await countOf(client, cell)))
    {
      const rows = await totalOrder(client, cell, descending, 3, rank - 1);
      const tie = { cell: name, handled: cell.handled, rank, descending, event_id: rows[0].event_id, groups: [] };
      ties.push(tie);
      if (isTie(rows)) continue;
      const present = (await client.query("SELECT\n  q.consumer_group_name\nFROM\n  consumer_queues AS q\nWHERE\n  q.event_id = $1;", [tie.event_id])).rows.map(row => row.consumer_group_name);
      tie.groups = tieGroups(present);
      await client.query("BEGIN;");
      await client.query("SET LOCAL session_replication_role = REPLICA;");
      for (const group of tie.groups) await client.query(`INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event, consumer_dead_lettered_queued_event, consumer_handled_queued_event)
SELECT
  $1,
  q.event_id,
  q.aggregate,
  q.consumer_id,
  q.consumer_assigned_queued_event,
  q.consumer_confirmed_queued_event,
  q.consumer_finalized_queued_event,
  q.consumer_dead_lettered_queued_event,
  q.consumer_handled_queued_event
FROM
  consumer_queues AS q
WHERE
  q.consumer_group_name = $2
  AND q.event_id = $3;`, [group, rows[0].consumer_group_name, tie.event_id]);
      await client.query("COMMIT;");
    }
  }
  for (const { cell, rank, descending } of ties)
  {
    const rows = await totalOrder(client, CELLS[cell], descending, 3, rank - 1);
    if (!isTie(rows)) throw new Error(`dead-letter-history: the ranks ${rank} to ${rank + 2} of ${cell}${descending ? ' descending' : ''} are no tie: ${JSON.stringify(rows)}`);
  }
  return ties;
}

// Waits until no other session of the database has a snapshot, so the vacuum can mark each page
// all-visible. A run of a paused job goes on until the end of its minute.
async function waitForSnapshots(client)
{
  for (let attempt = 0; attempt < 180; attempt++)
  {
    const { rows: [{ held }] } = await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS held\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  a.pid <> pg_catalog.pg_backend_pid()\n  AND a.datname = pg_catalog.current_database()\n  AND (a.backend_xmin IS NOT NULL OR a.backend_xid IS NOT NULL);");
    if (!held) return;
    await client.query("SELECT\n  pg_catalog.pg_sleep(1);");
  }
  throw new Error('dead-letter-history: another session kept a snapshot for 3 minutes');
}

// The checks of the seed (S2): the counts, the state of the handled rows, and the pages.
async function checkSeed(client, size, ties)
{
  const { rows: [counts] } = await client.query(`SELECT
  pg_catalog.count(*)::INTEGER AS rows,
  pg_catalog.count(*) FILTER (WHERE q.consumer_dead_lettered_queued_event IS NOT NULL
    AND q.consumer_handled_queued_event IS NULL)::INTEGER AS open,
  pg_catalog.count(*) FILTER (WHERE q.consumer_handled_queued_event IS NOT NULL)::INTEGER AS handled,
  pg_catalog.count(*) FILTER (WHERE q.consumer_handled_queued_event IS NOT NULL
    AND (q.consumer_confirmed_queued_event IS NULL
    OR q.consumer_dead_lettered_queued_event IS NULL
    OR q.consumer_finalized_queued_event IS NOT NULL))::INTEGER AS wrong_handled
FROM
  consumer_queues AS q;`);
  const added = handled => ties.filter(tie => tie.handled === handled).reduce((sum, tie) => sum + tie.groups.length, 0);
  const events = size * 1000000;
  const expected = { rows: events + added(false) + added(true), open: events / 200 + added(false), handled: events / 100 + added(true), wrong_handled: 0 };
  if (JSON.stringify(counts) !== JSON.stringify(expected)) throw new Error(`dead-letter-history: the seed has ${JSON.stringify(counts)}, expected ${JSON.stringify(expected)}`);
  const pages = (await client.query("SELECT\n  c.relname AS name,\n  c.relpages AS pages,\n  c.relallvisible AS all_visible\nFROM\n  pg_catalog.pg_class AS c\nWHERE\n  c.oid IN ('log'::REGCLASS, 'consumer_queues'::REGCLASS)\nORDER BY\n  c.relname;")).rows;
  if (pages.some(table => table.pages !== table.all_visible)) throw new Error(`dead-letter-history: a page is not all-visible after the vacuum: ${JSON.stringify(pages)}`);
  return { counts, pages };
}

// Each design returns the rows of a plain query (S6). A design with the group key must have its
// total order. Another design must have its event IDs, and the report tells if its order is total.
async function checkRows(client, name, cell, designs)
{
  const expected = {};
  for (const descending of [false, true]) expected[descending] = await totalOrder(client, cell, descending, ROW_LIMIT);
  const checked = {};
  for (const design of designs)
  {
    const wanted = expected[Boolean(DESIGNS[design].descending)];
    const actual = (await client.query(`${readOf(cell, design)};`)).rows;
    const equal = keys => JSON.stringify(actual.map(keys)) === JSON.stringify(wanted.map(keys));
    const total = equal(row => [row.event_id, row.consumer_group_name]);
    if (DESIGNS[design].total ? !total : !equal(row => row.event_id)) throw new Error(`dead-letter-history: ${name} ${design} does not return the rows of the plain query`);
    checked[design] = { rows: actual.length, total_order_equal: total };
  }
  return checked;
}

async function capturePlans(client, name, cell, designs, planNumbers)
{
  const plans = {}, notices = [];
  const listen = notice => notices.push(notice.message);
  client.on('notice', listen);
  try
  {
    for (const setting of ["LOAD 'auto_explain';", 'SET auto_explain.log_min_duration = 0;', 'SET auto_explain.log_nested_statements = ON;', 'SET auto_explain.log_analyze = ON;', 'SET auto_explain.log_buffers = ON;', "SET auto_explain.log_level = 'notice';", "SET client_min_messages = 'notice';"]) await client.query(setting);
    for (const design of designs)
    {
      notices.length = 0;
      await client.query(`${readOf(cell, design)};`);
      const notice = notices.find(message => message.includes('consumer_queues') && message.includes('Limit'));
      if (!notice) throw new Error(`dead-letter-history: no plan was captured for ${name} ${design}`);
      const { execution_ms: duration, ...numbers } = planNumbers(notice);
      plans[design] = { ...planFacts(notice), ...numbers, plan_call_ms: duration, lines: notice.split('\n').filter(line => /Scan|Sort|Filter|Index Cond|Rows Removed|Buffers|Join|Loop|Gather|Workers|Limit|Hash|Memoize|JIT|Timing/u.test(line)).map(line => line.trim()) };
    }
  }
  finally
  {
    await client.query("RESET auto_explain.log_min_duration;");
    await client.query("RESET client_min_messages;");
    client.off('notice', listen);
  }
  return plans;
}

// The rounds of a cell (S8). The minimum of three calls gives a first number of calls, one trial
// round corrects it, and the control has the calls of the reference (RFC 0053, "Change after
// smoke 3"). The counters are read outside of the timed calls.
async function timeCell({ client, cell, designs, rounds, roundMs: target, balanced, throttledUsec })
{
  const time = async (design, calls) => at((await client.query("SELECT\n  qa_micro_roots_read ($1, $2) AS times;", [readOf(cell, design), calls])).rows[0].times, 0.5);
  const bounded = value => Math.max(3, Math.min(MOST_CALLS, Math.ceil(value)));
  const warm = Object.fromEntries(designs.map(name => [name, Infinity]));
  for (let round = 0; round < 3; round++) for (const design of balanced(designs, round)) warm[design] = Math.min(warm[design], await time(design, 1));
  const calls = {};
  for (const design of balanced(designs, 3))
  {
    const first = bounded(target / Math.max(warm[design], 0.01));
    const started = performance.now();
    await time(design, first);
    calls[design] = bounded(first * target / Math.max(performance.now() - started, 0.01));
  }
  calls.control = calls.dead_lettered;
  const empty = () => Object.fromEntries(designs.map(name => [name, []]));
  const raw = { times: empty(), roundMs: empty(), throttledUs: empty() };
  for (let round = 0; round < rounds; round++)
  {
    for (const design of balanced(designs, round))
    {
      const throttled = await throttledUsec();
      const started = performance.now();
      raw.times[design].push(await time(design, calls[design]));
      raw.roundMs[design].push(performance.now() - started);
      raw.throttledUs[design].push(await throttled());
    }
  }
  return { calls, raw };
}

// The step. `client` is the owner session of the micro server, and `size` is in millions of events.
// `seed` writes the seed of dead-letter-sort, `throttledUsec` starts a read of the quota pause and
// gives a function that ends it, and `checkpoint` gets the report after each cell.
export async function deadLetterHistoryStep({ client, size, source, seed, planNumbers, balanced, throttledUsec, checkpoint, least = LEAST_ROUNDS, roundMs = ROUND_MS })
{
  const begin = performance.now();
  const seconds = started => (performance.now() - started) / 1000;
  const routines = historyRoutines(source);
  await client.query("SET statement_timeout = 0;");
  await pauseWatcher(client);
  const jobs = (await client.query("SELECT\n  j.jobid\nFROM\n  cron.job AS j\nWHERE\n  j.active;")).rows.map(row => row.jobid);
  for (const jobid of jobs) await client.query("SELECT\n  cron.alter_job ($1, active => FALSE);", [jobid]);
  for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} SET (autovacuum_enabled = OFF);`);
  for (const routine of Object.values(routines)) await client.query(routine);
  const report = { size_millions: size, limits_of_method: LIMITS, seconds: {}, cells: {} }, raw = {};
  let started = performance.now();
  await seed(size * 1000000);
  report.seconds.seed = seconds(started);
  started = performance.now();
  report.ties = await seedTies(client);
  report.seconds.ties = seconds(started);
  for (const [name, statement] of Object.entries(BENCH_INDEXES))
  {
    started = performance.now();
    await client.query(statement);
    report.seconds[name] = seconds(started);
  }
  started = performance.now();
  await waitForSnapshots(client);
  await client.query("VACUUM (FREEZE, ANALYZE) log,\nconsumer_queues;");
  report.seconds.vacuum = seconds(started);
  Object.assign(report, await checkSeed(client, size, report.ties));
  report.settings = (await client.query("SELECT\n  pg_catalog.current_setting('work_mem') AS work_mem,\n  pg_catalog.current_setting('shared_buffers') AS shared_buffers,\n  pg_catalog.current_setting('random_page_cost') AS random_page_cost,\n  pg_catalog.current_setting('jit') AS jit,\n  pg_catalog.current_setting('io_method') AS io_method,\n  pg_catalog.current_setting('io_workers') AS io_workers,\n  pg_catalog.current_setting('max_parallel_workers_per_gather') AS max_parallel_workers_per_gather;")).rows[0];
  report.index_bytes = Object.fromEntries((await client.query("SELECT\n  c.relname AS name,\n  pg_catalog.pg_relation_size(c.oid)::INTEGER AS bytes\nFROM\n  pg_catalog.pg_class AS c\nWHERE\n  c.relname = ANY ($1);", [[HANDLED, INDEX_2, INDEX_3]])).rows.map(row => [row.name, row.bytes]));
  for (const [name, cell] of Object.entries(CELLS))
  {
    started = performance.now();
    const designs = designsOf(cell), timed = timedOf(cell), rounds = roundsOf(timed.length, least);
    const matching = await countOf(client, cell);
    const checked = await checkRows(client, name, cell, designs);
    const plans = await capturePlans(client, name, cell, designs, planNumbers);
    const measured = await timeCell({ client, cell, designs: timed, rounds, roundMs, balanced, throttledUsec });
    raw[name] = measured.raw;
    report.cells[name] = { ...cell, matching_rows: matching, rows_checked: checked, calls: measured.calls, rounds, ...judgeCell({ ...measured.raw, plans }),
      untimed: Object.fromEntries(designs.filter(design => !timed.includes(design)).map(design => [design, { plan: plans[design] }])) };
    report.seconds[name] = seconds(started);
    checkpoint(report, raw);
    console.error(`dead-letter-history ${name}: ${report.cells[name].valid ? 'valid' : `NOT VALID (${report.cells[name].problems.join('; ')})`}, ${report.seconds[name].toFixed(0)} s, ${JSON.stringify(Object.fromEntries(Object.entries(report.cells[name].designs).map(([design, facts]) => [design, Number(facts.median_ms.toFixed(2))])))}`);
  }
  Object.assign(report, judgeRun(report.cells, size));
  report.gate = gateProblems(report.cells);
  console.error(`dead-letter-history gate, lines 1 to 4: ${report.gate.length ? `FAIL\n- ${report.gate.join('\n- ')}` : 'PASS'}`);
  for (const name of Object.keys(BENCH_INDEXES)) await client.query(`DROP INDEX ${name};`);
  for (const name of Object.keys(routines)) await client.query(`DROP FUNCTION ${name};`);
  for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} RESET (autovacuum_enabled);`);
  for (const jobid of jobs) await client.query("SELECT\n  cron.alter_job ($1, active => TRUE);", [jobid]);
  await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
  await client.query("RESET statement_timeout;");
  report.seconds.step = seconds(begin);
  return { report, raw };
}
