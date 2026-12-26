import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CELLS, DESIGNS, INDEX_2, INDEX_3, LIMITS, designsOf, expectedPlan, gateProblems, historyRoutines, judgeCell, judgeRun, median, planFacts, roundsOf, tieGroups, tieRanks, timedOf } from './dead-letter-history.js';

// The rules of RFC 0053, "Benchmark plan of stage 1", with synthetic input (SOP 0021, step 7).

const lineage = readFileSync(new URL('../lineage/0083-consumer-queue-read-dead-letters.sql', import.meta.url), 'utf8');

test('the cells have the designs of the plan', () =>
{
  assert.equal(Object.keys(CELLS).length, 11);
  const counts = Object.values(CELLS).map(cell => designsOf(cell).length);
  assert.deepEqual(counts, [7, 7, 7, 7, 11, 6, 6, 11, 11, 6, 6]);
  for (const cell of Object.values(CELLS)) for (const design of designsOf(cell)) assert.ok(DESIGNS[design], design);
  assert.equal(Object.values(CELLS).filter(cell => cell.accepted).length, 6);
});

test('only the small aggregate with no group has designs with no rounds, and the gate reads their plans', () =>
{
  const untimed = Object.fromEntries(Object.entries(CELLS).map(([name, cell]) => [name, designsOf(cell).filter(design => !timedOf(cell).includes(design))]).filter(([, names]) => names.length));
  assert.deepEqual(untimed, { handled_small_aggregate: ['index2_ties', 'merge', 'merge_desc'] });
  const cells = run();
  cells.handled_small_aggregate.untimed = { merge: { plan: planOf(INDEX_3) } };
  assert.match(gateProblems(cells).join(), /^line 4: handled_small_aggregate: merge reads/u);
});

test('the rounds are whole sets of the balanced order, at least 28', () =>
{
  assert.deepEqual([11, 8, 7, 6].map(count => roundsOf(count)), [44, 32, 28, 30]);
  assert.equal(roundsOf(6, 1), 6);
});

test('each routine is a copy of the lineage with its one change', () =>
{
  const routines = historyRoutines(lineage);
  const names = new Set(Object.values(DESIGNS).map(design => design.routine));
  names.delete('consumer_queue_read_dead_letters');
  assert.deepEqual(new Set(Object.keys(routines)), names);
  for (const [name, text] of Object.entries(routines))
  {
    assert.ok(text.startsWith(`CREATE FUNCTION ${name} (aggregate_filter`), name);
    assert.equal(text.includes('max_parallel_workers_per_gather = 0'), name.endsWith('_serial'), name);
    assert.equal(text.includes('SET enable_incremental_sort = ON'), ['qa_micro_history_total', 'qa_micro_history_index2'].includes(name), name);
    assert.ok(text.includes('SET enable_sort = OFF'), name);
  }
  assert.ok(routines.qa_micro_history_index3.includes("NOT NULL AND q.consumer_confirmed_queued_event IS NOT NULL'"));
  assert.ok(routines.qa_micro_history_index2.includes("NOT NULL AND q.consumer_dead_lettered_queued_event IS NOT NULL'"));
  assert.ok(!routines.qa_micro_history_index2_ties.includes("', q.consumer_group_name' || direction"));
  assert.ok(routines.qa_micro_history_merge.includes('CROSS JOIN LATERAL'));
});

test('a changed lineage text stops the step', () =>
{
  assert.throws(() => historyRoutines(lineage.replace('SET enable_incremental_sort = OFF', 'SET enable_incremental_sort = ON')), /the lineage routine changed/u);
  assert.throws(() => historyRoutines(lineage.replace('-- The rows are sorted in memory.', '-- Sorted.')), /the lineage routine changed/u);
  assert.throws(() => historyRoutines('SELECT 1;'), /no routine/u);
});

test('the plan facts tell a Sort from an Incremental Sort, and leave out the indexes of the log', () =>
{
  const plan = lines => planFacts(lines.join('\n'));
  const incremental = plan(['Limit  (cost=1..2)', '  ->  Incremental Sort  (cost=1..2)', '        Sort Key: q.a', `        ->  Index Scan Backward using ${INDEX_2} on consumer_queues q  (cost=1..2)`, '        ->  Index Scan using log_pkey on log e  (cost=1..2)']);
  assert.deepEqual(incremental, { queue_indexes: [INDEX_2], sort: false, incremental_sort: true, workers_launched: 0, jit_ms: null });
  const full = plan(['Gather Merge  (cost=1..2)', '  Workers Launched: 2', '  ->  Sort  (cost=1..2)', '        ->  Bitmap Index Scan on consumer_queues_dead_letters_handled  (cost=1..2)', 'JIT:', '  Functions: 30', '  Timing: Generation 2.1 ms (Deform 1.0 ms), Inlining 0.0 ms, Optimization 1.4 ms, Emission 20.0 ms, Total 23.5 ms']);
  assert.deepEqual(full, { queue_indexes: ['consumer_queues_dead_letters_handled'], sort: true, incremental_sort: false, workers_launched: 2, jit_ms: 23.5 });
});

test('the ties are at rank 1000 in each direction, or one at the middle rank below 2000 rows', () =>
{
  assert.deepEqual(tieRanks(2000), [{ rank: 1000, descending: false }, { rank: 1000, descending: true }]);
  assert.deepEqual(tieRanks(1999), [{ rank: 1000, descending: false }]);
  assert.deepEqual(tieRanks(315), [{ rank: 158, descending: false }]);
});

test('a tie gets two groups with no row of the event, in descending order, and never the large or the small group', () =>
{
  assert.deepEqual(tieGroups(['qa-dl-g0']), ['qa-dl-g8', 'qa-dl-g7']);
  assert.deepEqual(tieGroups(['qa-dl-g8', 'qa-dl-g9']), ['qa-dl-g7', 'qa-dl-g6']);
});

test('the median of an even number of values is the mean of the two middle values', () =>
{
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([3, 1, 2]), 2);
});

const handledIndex = 'consumer_queues_dead_letters_handled';
const planOf = (index, sort = false, incremental = false) => ({ queue_indexes: index ? [index] : [], sort, incremental_sort: incremental });
// The rounds of a cell in which each design takes its time and each control round has the ratio of
// `control`, with the plans that the gate asks.
function rounds(name, { times = {}, control = () => 1, throttled = {}, plans = {}, roundMs = 1200 } = {})
{
  const designs = timedOf(CELLS[name]), count = roundsOf(designs.length);
  const each = value => Object.fromEntries(designs.map(design => [design, Array.from({ length: count }, (_, round) => value(design, round))]));
  return { times: each((design, round) => design === 'control' ? (times.dead_lettered ?? 10) * control(round) : times[design] ?? 10), roundMs: each(() => roundMs),
    throttledUs: each((design, round) => design in throttled && round === 0 ? throttled[design] : 0),
    plans: Object.fromEntries(designs.map(design =>
    {
      const { index, sort, incremental } = expectedPlan(name, design);
      return [design, plans[design] ?? planOf(index ?? handledIndex, sort ?? false, incremental ?? false)];
    })) };
}
const cellOf = (name, options) => judgeCell(rounds(name, options));

test('a control on each side of its range', () =>
{
  assert.equal(cellOf('open_none', { control: () => 1.0199 }).valid, true);
  assert.equal(cellOf('open_none', { control: () => 0.9801 }).valid, true);
  assert.equal(cellOf('open_none', { control: () => 1.021 }).valid, false);
  assert.equal(cellOf('open_none', { control: () => 0.979 }).valid, false);
});

test('a control in its range with a wide interval is not valid', () =>
{
  const wide = cellOf('open_none', { control: round => round % 2 ? 1.03 : 0.97 });
  assert.ok(Math.abs(wide.designs.control.over_reference_median - 1) < 1e-9);
  assert.equal(wide.valid, false);
  assert.match(wide.problems.join(), /interval/u);
  assert.equal(cellOf('open_none', { control: round => round % 2 ? 1.015 : 0.985 }).valid, true);
});

test('a throttled round of the reference, or a pause that is not known, makes the cell not valid', () =>
{
  assert.equal(cellOf('open_none', { throttled: { dead_lettered: 1 } }).valid, false);
  assert.equal(cellOf('open_none', { throttled: { control: null } }).valid, false);
  assert.equal(cellOf('open_none', { throttled: { total_incremental: 1 } }).valid, true);
});

test('a control with another plan than the reference makes the cell not valid', () =>
{
  assert.equal(cellOf('open_none', { plans: { control: planOf('consumer_queues_dead_letters', true) } }).valid, false);
});

const run = (changes = {}) => Object.fromEntries(Object.keys(CELLS).map(name => [name, cellOf(name, changes[name])]));

test('the limit is two times the longest reference of the valid accepted cells', () =>
{
  const cells = run({ open_small_group: { times: { dead_lettered: 20 } }, open_none: { times: { dead_lettered: 25 }, control: () => 1.1 }, handled_none: { times: { dead_lettered: 2000 } } });
  const { limits } = judgeRun(cells, 1);
  assert.equal(limits.upper_limit_ms, 40);
  assert.deepEqual(limits.invalid_accepted_cells, ['open_none']);
  assert.equal(limits.recorded_limit_ms, null);
});

test('a design is fit only below the two limits, on each side of each one', () =>
{
  const verdict = (reference, index3, size) => judgeRun(run({ open_none: { times: { dead_lettered: reference } }, handled_none: { times: { index3 } } }), size).verdicts.handled_none.index3;
  assert.equal(verdict(20, 39.9, 10).fit, true);
  assert.equal(verdict(20, 40, 10).fit, false);
  assert.equal(verdict(44, LIMITS.recordedMs - 0.1, 10).fit, true);
  assert.deepEqual(verdict(44, LIMITS.recordedMs, 10), { below_run_limit: true, below_recorded_limit: false, fit: false, limit_in_p25_p75: true });
  assert.equal(verdict(44, LIMITS.recordedMs, 1).fit, true);
});

test('a cell that is not valid, and a throttled design, have no verdict', () =>
{
  const { verdicts } = judgeRun(run({ handled_none: { control: () => 1.1 }, handled_large_aggregate: { throttled: { index3: 5 } } }), 10);
  assert.equal(verdicts.handled_none.index3.fit, null);
  assert.equal(verdicts.handled_large_aggregate.index3.fit, null);
  assert.equal(verdicts.handled_large_aggregate.index2_ties.fit, true);
});

test('the gate passes with the plans of RFC 0053, and names the line of each problem', () =>
{
  assert.deepEqual(gateProblems(run()), []);
  const problem = (cell, change) => gateProblems(run({ [cell]: change })).map(text => text.slice(0, 6));
  assert.deepEqual(problem('open_none', { control: () => 1.1 }), ['line 1']);
  assert.deepEqual(problem('open_none', { roundMs: 799 }), ['line 2']);
  assert.deepEqual(problem('open_none', { roundMs: 800 }), []);
  assert.deepEqual(problem('handled_small_aggregate', { plans: { dead_lettered: planOf(INDEX_3), control: planOf(INDEX_3) } }), ['line 3', 'line 3']);
  assert.deepEqual(problem('handled_large_group', { plans: { dead_lettered_desc: planOf(handledIndex, true) } }), ['line 3']);
  assert.deepEqual(problem('handled_none', { plans: { index3: planOf(INDEX_3, true) } }), ['line 4']);
  assert.deepEqual(problem('handled_none', { plans: { index2_incremental: planOf(INDEX_2) } }), ['line 4']);
  assert.deepEqual(problem('open_large_group', { plans: { total_incremental: planOf(null, false, true) } }), ['line 4']);
});
