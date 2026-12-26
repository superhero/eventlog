import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTROL_BAND_US, LIMIT_US, OUTCOMES, changedRow, controlValid, disturbed, namedCollector, neighborShare, outcome, pairedDifferences, pilotThreshold, range, spread } from './instrument-cost.js';

// The rules of RFC 0072, "Limit and outcomes", with synthetic input on each side of each limit
// (SOP 0021, step 7).

test('the paired difference is the state less none in the same row, for each read done', () =>
{
  const rows = [{ none: { usec: 100 }, host: { usec: 2100, reads: 20 }, control: { usec: 300 } }, { none: { usec: 200 }, host: { usec: 400, reads: 10 }, control: { usec: 0 } }, { none: { usec: 0 }, host: { usec: 50, reads: 0 }, control: { usec: 40 } }];
  // A row with no read stays, with the difference null.
  assert.deepEqual(pairedDifferences(rows, 'host', window => window.usec), [100, 20, null]);
  // control has no reads: its divisor is K.
  assert.deepEqual(pairedDifferences(rows, 'control', window => window.usec, 20), [10, -10, 2]);
  assert.deepEqual(pairedDifferences(rows, 'control', window => window.usec), [null, null, null]);
  assert.deepEqual(spread([3, 1, 2, 4]), { median: 2, p25: 1, p75: 3, rows: 4, missing: 0 });
  assert.deepEqual(spread([3, null, 1]), { median: 1, p25: 1, p75: 1, rows: 3, missing: 1 });
  assert.deepEqual(spread([null]), { median: null, p25: null, p75: null, rows: 1, missing: 1 });
});

test('the control is valid only when its p25 and its p75 are in the band of ±500 µs', () =>
{
  assert.equal(CONTROL_BAND_US, 500);
  assert.equal(controlValid([-500, 0, 0, 500, 500]), true);
  assert.equal(controlValid([-501, -501, 0, 0, 0]), false);
  assert.equal(controlValid([0, 0, 0, 501, 501]), false);
  assert.equal(controlValid([]), false);
  assert.equal(controlValid([-500, -500, 0, 501, 501]), false);
  // The p25 is exactly -500: still in the band.
  assert.equal(controlValid([-500, -500, 0, 0, 0]), true);
  // A row with no difference makes the control not valid.
  assert.equal(controlValid([0, 0, null, 0, 0]), false);
});

test('a state is below, above or inconclusive at the limit of 1,000 µs for each read', () =>
{
  assert.equal(LIMIT_US, 1000);
  // The p75 is 999: below. The p75 is 1,000: not below.
  assert.equal(outcome([0, 0, 999, 999, 999], true), 'below');
  assert.equal(outcome([0, 0, 1000, 1000, 1000], true), 'inconclusive');
  // The p25 is 1,001: above. The p25 is 1,000: not above.
  assert.equal(outcome([1001, 1001, 2000, 2000, 2000], true), 'above');
  assert.equal(outcome([1000, 1000, 2000, 2000, 2000], true), 'inconclusive');
  // Without a valid control, each state is inconclusive.
  assert.equal(outcome([0, 0, 0, 0, 0], false), 'inconclusive');
  assert.equal(outcome([], true), 'inconclusive');
  // The rule reads the p75 for below and the p25 for above, not the median, the largest or the
  // smallest value.
  assert.equal(outcome([0, 0, 0, 1000, 1000], true), 'inconclusive');
  assert.equal(outcome([0, 0, 999, 999, 5000], true), 'below');
  assert.equal(outcome([0, 1001, 2000, 2000, 2000], true), 'above');
  // A row with no difference makes the state inconclusive.
  assert.equal(outcome([0, 0, null, 0, 0], true), 'inconclusive');
});

test('a row is changed when a range across its windows is at or above its threshold', () =>
{
  // Windows of 20 s: 1,000,000 µs of neighbor CPU time is a share of 0.05 of one core.
  const windows = values => values.map(([neighbor, frequency, ms = 20000]) => ({ neighbor_usec: neighbor, mean_frequency_khz: frequency, ms }));
  const thresholds = { neighbor_share: 0.05, mean_frequency_khz: 100000 };
  assert.equal(range([3, null, 1]), 2);
  assert.equal(range([3]), null);
  assert.equal(range([null, null]), null);
  assert.equal(neighborShare({ neighbor_usec: 1000000, ms: 20000 }), 0.05);
  assert.equal(neighborShare({ neighbor_usec: null, ms: 20000 }), null);
  assert.equal(neighborShare({ neighbor_usec: 1, ms: 0 }), null);
  assert.equal(changedRow(windows([[0, 4700000], [999999, 4799999]]), thresholds), false);
  assert.equal(changedRow(windows([[0, 4700000], [1000000, 4700000]]), thresholds), true);
  assert.equal(changedRow(windows([[0, 4700000], [0, 4800000]]), thresholds), true);
  // The same CPU time in a window two times as long is half the share.
  assert.equal(changedRow(windows([[0, 4700000, 40000], [1000000, 4700000, 40000]]), thresholds), false);
  // A threshold that the pilot did not set is not used.
  assert.equal(changedRow(windows([[0, 4700000], [5000000, 4700000]]), { neighbor_share: null, mean_frequency_khz: 100000 }), false);
  assert.equal(changedRow(windows([[0, 4700000], [0, 9000000]]), { neighbor_share: 0.05, mean_frequency_khz: null }), false);
});

test('a cell is disturbed when its control is not valid and a quarter or more of its rows changed', () =>
{
  assert.equal(disturbed(false, [true, false, false, false]), true);
  assert.equal(disturbed(false, [true, false, false, false, false]), false);
  assert.equal(disturbed(true, [true, true, true, true]), false);
  assert.equal(disturbed(false, []), false);
  assert.equal(disturbed(false, [false, false, false, false]), false);
});

test('the named collector is the first in the order of SOP 0019 that is below in each cell and unit', () =>
{
  assert.equal(namedCollector({ host: ['below', 'below', 'below'], sql: ['below', 'below', 'below'], exec: ['below', 'below', 'below'] }), 'host');
  assert.equal(namedCollector({ host: ['below', 'inconclusive', 'below'], sql: ['below', 'below', 'below'], exec: ['below', 'below', 'below'] }), 'sql');
  assert.equal(namedCollector({ host: ['above', 'below', 'below'], sql: ['inconclusive', 'below', 'below'], exec: ['below', 'below', 'below'] }), 'exec');
  assert.equal(namedCollector({ host: ['above', 'above', 'above'], sql: ['above', 'above', 'above'], exec: ['inconclusive', 'below', 'below'] }), null);
  assert.equal(namedCollector({ host: [] }), null);
  // A collector without its 3 outcomes is not named.
  assert.equal(OUTCOMES, 3);
  assert.equal(namedCollector({ host: ['below', 'below'], sql: ['below', 'below', 'below'] }), 'sql');
  assert.equal(namedCollector({ host: ['below', 'below', 'below', 'below'] }), null);
});

test('a pilot threshold is two times the largest quiet or steady range, at least the floor, and below each on-control range', () =>
{
  assert.equal(pilotThreshold([10, 20], [41, 50]), 40);
  // The threshold must be below the smallest on-control range.
  assert.equal(pilotThreshold([10, 20], [40, 50]), null);
  // The floor, such as 5 % of one core for the neighbor CPU time.
  assert.equal(pilotThreshold([10, 20], [60, 70], 50), 50);
  assert.equal(pilotThreshold([10, 20], [50, 70], 50), null);
  assert.equal(pilotThreshold([], [50]), null);
  assert.equal(pilotThreshold([10], []), null);
  // The floor is above two times the largest range, and equal to the smallest on-control range.
  assert.equal(pilotThreshold([0.01], [0.05, 0.2], 0.05), null);
  assert.equal(pilotThreshold([0.01, null], [0.06, null], 0.05), 0.05);
});

test('the rows of a cell: the rows alone, or whole balanced sets of each neighbor mode', async () =>
{
  const { CELLS, rowModes } = await import('./instrument-steps.js');
  assert.deepEqual(rowModes('idle', null), Array.from({ length: CELLS.idle.rows }, () => null));
  assert.equal(rowModes('busy', null).length, 30);
  // 1 set of 6 rows of each mode in the idle cell, 2 in the busy cell.
  assert.deepEqual(rowModes('idle', '6,14'), [...Array(6).fill('quiet'), ...Array(6).fill('steady'), ...Array(6).fill('on-control')]);
  assert.equal(rowModes('busy', '6,14').length, 36);
  assert.equal(rowModes('busy', '6,14').filter(mode => mode === 'on-control').length, 12);
});

test('a pilot of quiet rows has only whole balanced sets, and no neighbor', async () =>
{
  const { quietRows, rowModes } = await import('./instrument-steps.js');
  assert.equal(quietRows(null, null), null);
  assert.equal(quietRows(null, '6,14'), null);
  assert.equal(quietRows([12], null), 12);
  assert.deepEqual(rowModes('busy', null, 12), Array(12).fill(null));
  // Each side of a whole set of 6 rows, no row, and two numbers.
  for (const sizes of [[11], [13], [], [6, 12]]) assert.throws(() => quietRows(sizes, null), /a multiple of 6/);
  assert.throws(() => quietRows([12], '6,14'), /with a neighbor are fixed/);
});

test('the summary of a cell gives each state its differences and outcome, with K for the control', async () =>
{
  const { cellSummary } = await import('./instrument-steps.js');
  const window = (usage, reads = 0, neighbor = 0) => ({ usage_usec: usage, reads, neighbor_usec: neighbor, ms: 20000, mean_frequency_khz: 4700000 });
  // The control is 20 µs above none in each row, 1 µs for each of K = 20 reads. host costs
  // 100 µs for each read; sql has a row with no read.
  const rows = [0, 1, 2, 3].map(index => ({ none: window(1000), control: window(1020), host: window(3000, 20), sql: window(1000 + 20 * 2000, index ? 20 : 0), exec: window(1000, 20), span: window(1000, 20) }));
  const summary = cellSummary(rows, { cpu: 'usage_usec' }, 20, { neighbor_share: 0.05, mean_frequency_khz: null });
  assert.deepEqual([summary.cpu.control.median, summary.cpu.control.valid], [1, true]);
  assert.deepEqual([summary.cpu.states.host.median, summary.cpu.states.host.outcome], [100, 'below']);
  assert.deepEqual([summary.cpu.states.sql.missing, summary.cpu.states.sql.outcome], [1, 'inconclusive']);
  assert.equal(summary.cpu.changed_rows, 0);
  // A neighbor that uses 0.05 of one core in one window of each row changes each row.
  const busy = rows.map(row => ({ ...row, host: { ...row.host, neighbor_usec: 1000000 } }));
  assert.equal(cellSummary(busy, { cpu: 'usage_usec' }, 20, { neighbor_share: 0.05, mean_frequency_khz: null }).cpu.changed_rows, 4);
});

test('the memory growth of a cell: the largest row peak after the first row less the first row peak', async () =>
{
  const { MEMORY_GROWTH_LIMIT, memoryGrowth } = await import('./instrument-cost.js');
  const MB = 2 ** 20;
  // A row of the six windows, with anon_bytes at the end of each window.
  const row = peak => Object.fromEntries(['none', 'control', 'host', 'sql', 'exec', 'span'].map((state, index) => [state, { anon_bytes: peak - index * MB }]));
  // The counterexample: one session for all rows increases by about 48 MB for each row (6 calls
  // of 250,000 CALLs, about 32 bytes for each CALL, RFC 0072). It is above the limit at row 3.
  const oneSession = memoryGrowth([300, 348, 396].map(peak => row(peak * MB)));
  assert.deepEqual([oneSession.growth_bytes, oneSession.grows], [96 * MB, true]);
  assert.deepEqual(oneSession.row_peaks, [300 * MB, 348 * MB, 396 * MB]);
  // A new session for each row: the peaks stay flat.
  assert.deepEqual(memoryGrowth([300, 310, 295, 305].map(peak => row(peak * MB))).grows, false);
  // Each side of the limit, and a first row above the later rows.
  assert.equal(memoryGrowth([row(100 * MB), row(100 * MB + MEMORY_GROWTH_LIMIT)]).grows, false);
  assert.equal(memoryGrowth([row(100 * MB), row(100 * MB + MEMORY_GROWTH_LIMIT + 1)]).grows, true);
  assert.equal(memoryGrowth([row(400 * MB), row(100 * MB)]).growth_bytes, -300 * MB);
  // A window or a row with no value.
  assert.deepEqual(memoryGrowth([{ none: { anon_bytes: null } }, row(100 * MB)]), { row_peaks: [null, 100 * MB], growth_bytes: null, grows: null });
});

test('a cell whose memory grows above the limit is a problem of the run, and no other cell is', async () =>
{
  const { MEMORY_GROWTH_LIMIT, memoryProblems } = await import('./instrument-cost.js');
  const MiB = 2 ** 20;
  const cell = (growth, grows) => ({ memory: { row_peaks: [], growth_bytes: growth, grows } });
  // The counterexample: one session for all rows, 96 MiB from the first row.
  assert.deepEqual(memoryProblems({ instrument_busy: cell(96 * MiB, true) }), [`instrument_busy: the anon memory increased by 96 MiB from the first row, above the limit of ${MEMORY_GROWTH_LIMIT / MiB} MiB`]);
  // At the limit, with no value, and with no memory record: no problem.
  assert.deepEqual(memoryProblems({ instrument_busy: cell(MEMORY_GROWTH_LIMIT, false), instrument_idle: cell(null, null), other: {} }), []);
  assert.deepEqual(memoryProblems({}), []);
  // Only the cell that grows gives a problem.
  assert.equal(memoryProblems({ instrument_idle: cell(0, false), instrument_busy: cell(65 * MiB, true) }).length, 1);
});
