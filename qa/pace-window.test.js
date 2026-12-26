import test from 'node:test';
import assert from 'node:assert/strict';
import { blockFacts, medianInterval } from './pace-window.js';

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

test('the ratio of the control uses the named reference design', () =>
{
  const facts = blockFacts({ none: [10, 10, 10], control: [10, 12, 10], e: [30, 30, 30] }, 'none');
  assert.equal(facts.control_over_none_median, 1);
  assert.equal(blockFacts({ none: [10, 10, 10], control: [12, 12, 10] }, 'none').control_over_none_median, 1.2);
});

// The ranks of the sign test: at 6 values, P(no value below the median) is 1/64, at most 2.5 %. At 5
// values it is 1/32, so no interval has 95 %. At 40 values the ranks are 14 and 27.
test('the interval of the median has the ranks of the sign test', () =>
{
  const values = count => Array.from({ length: count }, (_, index) => index + 1).reverse();
  assert.equal(medianInterval(values(5)), null);
  assert.deepEqual(medianInterval(values(6)), { low: 1, high: 6 });
  assert.deepEqual(medianInterval(values(40)), { low: 14, high: 27 });
  assert.deepEqual(medianInterval(values(84)), { low: 33, high: 52 });
});

test('the interval of the median ignores a slow round, and more rounds make it narrow', () =>
{
  const ratios = count => Array.from({ length: count }, (_, index) => 0.95 + 0.1 * (index % 20) / 19);
  const width = ({ low, high }) => high - low;
  assert.deepEqual(medianInterval([...ratios(39), 1.05]), medianInterval([...ratios(39), 50]));
  assert.ok(width(medianInterval(ratios(160))) < width(medianInterval(ratios(40))));
});
