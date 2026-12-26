import test from 'node:test';
import assert from 'node:assert/strict';
import { blockFacts } from './pace-window.js';

// RFC 0070, "Change of the method of pace-window", with synthetic input (SOP 0021, step 7).

test('the blocks of each design have the median and the range of the rounds', () =>
{
  const facts = blockFacts({ row: [8, 10, 40], control: [8, 10, 40], count_index: [6, 4, 5] });
  assert.deepEqual(facts.row, { median: 10, min: 8, max: 40 });
  assert.deepEqual(facts.count_index, { median: 5, min: 4, max: 6 });
  assert.equal(facts.control_over_row_median, 1);
});

test('the ratio of the control is the median of the paired rounds, not of the two medians', () =>
{
  assert.equal(blockFacts({ row: [10, 20, 40], control: [20, 20, 20] }).control_over_row_median, 1);
  assert.equal(blockFacts({ row: [10, 20, 40], control: [30, 40, 20] }).control_over_row_median, 2);
});
