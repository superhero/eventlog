import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTROL_BAND_US, LIMIT_US, changedRow, controlValid, disturbed, namedCollector, outcome, pairedDifferences, pilotThreshold, range, spread } from './instrument-cost.js';

// The rules of RFC 0072, "Limit and outcomes", with synthetic input on each side of each limit
// (SOP 0021, step 7).

test('the paired difference is the state less none in the same row, for each read done', () =>
{
  const rows = [{ none: { usec: 100 }, host: { usec: 2100, reads: 20 } }, { none: { usec: 200 }, host: { usec: 400, reads: 10 } }, { none: { usec: 0 }, host: { usec: 50, reads: 0 } }];
  assert.deepEqual(pairedDifferences(rows, 'host', window => window.usec), [100, 20]);
  assert.deepEqual(spread([3, 1, 2, 4]), { median: 2, p25: 1, p75: 3, rows: 4 });
});

test('the control is valid only when its p25 and its p75 are in the band of ±500 µs', () =>
{
  assert.equal(CONTROL_BAND_US, 500);
  assert.equal(controlValid([-500, 0, 0, 500, 500]), true);
  assert.equal(controlValid([-501, -501, 0, 0, 0]), false);
  assert.equal(controlValid([0, 0, 0, 501, 501]), false);
  assert.equal(controlValid([]), false);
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
});

test('a row is changed when a range across its windows is at or above its threshold', () =>
{
  const windows = values => values.map(([neighbor, frequency]) => ({ neighbor_usec: neighbor, mean_frequency_khz: frequency }));
  const thresholds = { neighbor_usec: 1000, mean_frequency_khz: 100000 };
  assert.equal(range([3, null, 1]), 2);
  assert.equal(range([3]), null);
  assert.equal(changedRow(windows([[0, 4700000], [999, 4799999]]), thresholds), false);
  assert.equal(changedRow(windows([[0, 4700000], [1000, 4700000]]), thresholds), true);
  assert.equal(changedRow(windows([[0, 4700000], [0, 4800000]]), thresholds), true);
  // A threshold that the pilot did not set is not used.
  assert.equal(changedRow(windows([[0, 4700000], [5000, 4700000]]), { neighbor_usec: null, mean_frequency_khz: 100000 }), false);
});

test('a cell is disturbed when its control is not valid and a quarter or more of its rows changed', () =>
{
  assert.equal(disturbed(false, [true, false, false, false]), true);
  assert.equal(disturbed(false, [true, false, false, false, false]), false);
  assert.equal(disturbed(true, [true, true, true, true]), false);
  assert.equal(disturbed(false, []), false);
});

test('the named collector is the first in the order of SOP 0019 that is below in each cell and unit', () =>
{
  assert.equal(namedCollector({ host: ['below', 'below', 'below'], sql: ['below', 'below', 'below'], exec: ['below', 'below', 'below'] }), 'host');
  assert.equal(namedCollector({ host: ['below', 'inconclusive', 'below'], sql: ['below', 'below', 'below'], exec: ['below', 'below', 'below'] }), 'sql');
  assert.equal(namedCollector({ host: ['above'], sql: ['inconclusive'], exec: ['below'] }), 'exec');
  assert.equal(namedCollector({ host: ['above'], sql: ['above'], exec: ['inconclusive'] }), null);
  assert.equal(namedCollector({ host: [] }), null);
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
});
