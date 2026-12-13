import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueCells, nextDueStatement, orderInversions, readDesign, readLimits, readPlanValid } from './due-drain.js';

test('parse the cells of the due steps', () =>
{
  assert.equal(dueCells(null), null);
  assert.deepEqual(dueCells('1000x1, 10000x10'), [{ size: 1000, consumers: 1 }, { size: 10000, consumers: 10 }]);
  for (const value of ['1000', '0x1', '1000x0', '1000x201', '1000001x1']) assert.throws(() => dueCells(value));
});

test('make the statement of the due read from the body of its function', () =>
{
  const source = 'SELECT q.event_id FROM consumer_queues AS q WHERE q.consumer_group_name = group_name AND q.consumer_due_queued_event <= clock AND pg_catalog.clock_timestamp() > clock LIMIT batch_size\n';
  assert.equal(nextDueStatement(source, ['group_name', 'clock', 'batch_size']),
    'SELECT q.event_id FROM consumer_queues AS q WHERE q.consumer_group_name = $1 AND q.consumer_due_queued_event <= $2 AND pg_catalog.clock_timestamp() > $2 LIMIT $3');
  assert.throws(() => nextDueStatement(source, ['after_due']), /does not use its argument after_due/u);
});

test('judge the plan of the due read', () =>
{
  const plan = { indexes: ['consumer_queues_due'], node_types: ['Limit', 'Index Scan'], rows_removed: 0, index_actual_rows: 100 };
  assert.equal(readPlanValid(plan), true);
  assert.equal(readPlanValid({ ...plan, node_types: ['Limit', 'Sort', 'Index Scan'] }), false);
  assert.equal(readPlanValid({ ...plan, node_types: ['Limit', 'Incremental Sort', 'Index Scan'] }), false);
  assert.equal(readPlanValid({ ...plan, rows_removed: 1 }), false);
  assert.equal(readPlanValid({ ...plan, index_actual_rows: 101 }), false);
  assert.equal(readPlanValid({ ...plan, indexes: ['consumer_queues_unassigned'], index_actual_rows: null }), false);
});

test('find the rows that break the order of a design', () =>
{
  // In one step the times follow the event IDs, so they need not rise in the order of the design.
  assert.deepEqual(orderInversions([5, 3, 4, 7, 6], [3, 2]), []);
  assert.equal(orderInversions([5, 3, 8, 7, 6], [2, 3]).length, 0);
  assert.equal(orderInversions([5, 9, 4, 7], [2, 2]).length, 1);
  assert.equal(orderInversions([1, 2, 3], [1, 1]).length, 1);
  // Without the steps, only an inversion of more than the tolerance counts.
  assert.deepEqual(orderInversions([10, 5, 20], null, 10), []);
  assert.equal(orderInversions([10, 5, 20], null, 1).length, 1);
});

test('compute the limits of RFC 0062 from the cells of due-read', () =>
{
  const plans = { custom: { valid: true }, generic: { valid: true } };
  const run = (design, drain, reads, longest = 10, median = 1, scans = 0) => ({ design, drained: true, drain_seconds: drain, steps: 10, reads_per_step: reads,
    unassigned_scans: scans, longest_step_ms: longest, median_step_ms: median, ...design === 'new' && { plans } });
  const cell = (size, consumers, repeats) => ({ size, consumers, designs: Object.fromEntries(['old', 'new']
    .filter(name => repeats.some(repeat => repeat.design === name)).map(name => [name, readDesign(repeats.filter(repeat => repeat.design === name))])) });
  const cells = {
    '1000x10': cell(1000, 10, [run('old', 10, 500), run('new', 10.2, 100), run('new', 10.4, 100), run('old', 10, 500), run('old', 10.2, 500), run('new', 10.6, 102)]),
    '100000x10': cell(100000, 10, [run('old', 2000, 50000), run('new', 1000, 150)]),
  };
  const limits = readLimits(cells);
  assert.equal(cells['1000x10'].designs.new.drain_median_seconds, 10.4);
  assert.equal(cells['1000x10'].designs.new.reads_per_step_median, 100);
  assert.equal(limits[1].pass, true);
  assert.equal(limits[2].pass, true);
  // k = 100 is not measured, so limit 3 has no result, and limit 4 has no values measured.
  assert.equal(limits[3].values['k=10'], 1.5);
  assert.equal(limits[3].pass, null);
  assert.equal(limits[4].pass, null);
  assert.equal(limits[5].pass, true);
  // A planned cell without a value makes the limits for each cell not measured.
  const partial = readLimits(cells, ['1000x10', '100000x10', '100000x1']);
  assert.equal(partial[5].values['100000x1'], null);
  assert.equal(partial[1].pass, null);
  assert.equal(partial[2].pass, null);
  assert.equal(partial[5].pass, null);
  assert.equal(partial[11].pass, null);
  assert.equal(limits[6].values['100000x10'], 0.5);
  assert.equal(limits[6].pass, true);
  assert.equal(limits[6].time_limit, true);
  assert.equal(limits[7].pass, null);
  assert.ok(Math.abs(limits[9].values['k=10'] - 1000 / 1040) < 1e-9);
  assert.ok(Math.abs(limits[13].values['k=10'] - 1.04) < 1e-9);
  assert.equal(limits[13].pass, null);
  // One failed value fails the limit, also when other values are not measured.
  const slower = readLimits({ '1000x10': cell(1000, 10, [run('old', 10, 500), run('new', 11, 100)]) });
  assert.equal(slower[13].pass, false);
  const failed = readLimits({ ...cells, '100000x10': cell(100000, 10, [run('old', 2000, 50000), run('new', 1000, 1600, 800, 1, 1)]) });
  assert.equal(failed[2].pass, false);
  assert.equal(failed[5].pass, false);
  assert.equal(failed[11].pass, false);
});
