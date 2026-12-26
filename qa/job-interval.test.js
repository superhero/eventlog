import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVEL_RATIO, LEVEL_WINDOWS, levelRatio, levels, windowFacts } from './job-interval.js';

// The rules of RFC 0072, "Levels of job-interval", with synthetic input on each side of each limit
// (SOP 0021, step 7).

const cpu = (ref, del) => ({ ref, del, base_frequency_khz: 1000, reference_perf: 36, nominal_perf: 36, core: '0:4', core_throttle_count: 0, core_throttle_ms: 0, package_throttle_count: 0, package_throttle_ms: 0, busy_ticks: 1 });
const windows = (shares, cycles, frequencies) => shares.map((share, index) => ({ share, cycles_share: cycles?.[index] ?? null, mean_frequency_khz: frequencies?.[index] ?? null }));

test('a window gives the share, the mean frequency, and the cycles at the base frequency', () =>
{
  // 100 ms at a base of 1,000 kHz is 100,000 cycles of one core.
  const facts = windowFacts(5000, 100000, { ms: 100, slice_usage_usec: 7000, cpus: { 4: cpu(1000, 2000), 12: cpu(1000, 4000) } });
  assert.deepEqual(facts, { share: 0.05, cycles_share: 0.06, mean_frequency_khz: 3000, neighbor_usec: 2000, other_work_usec: 15000, core_throttle_count: 0 });
});

test('a window with no span counters keeps its share, and each other value is null', () =>
{
  const none = { share: 0.05, cycles_share: null, mean_frequency_khz: null, neighbor_usec: null, other_work_usec: null, core_throttle_count: null };
  assert.deepEqual(windowFacts(5000, 100000, null), none);
  assert.equal(windowFacts(5000, 100000, { ms: 100, slice_usage_usec: null, cpus: { 4: cpu(1000, null) } }).cycles_share, null);
});

test('two levels start at a ratio of 1.5, and a share of zero is not known', () =>
{
  assert.equal(LEVEL_RATIO, 1.5);
  assert.equal(levelRatio([2, 3]), 1.5);
  assert.equal(levelRatio([0, 3]), null);
  assert.equal(levelRatio([]), null);
  assert.equal(levels(windows([20, 20, 29, 29])).verdict, 'one level');
  assert.equal(levels(windows([20, 20, 30, 30])).verdict, 'two levels, the frequency is not known');
  assert.equal(levels(windows([0, 20, 30, 30])).verdict, 'not known');
});

test('each level needs two windows', () =>
{
  assert.equal(LEVEL_WINDOWS, 2);
  assert.equal(levels(windows([20, 20, 20, 40], null, [9, 9, 9, 1])).verdict, 'two levels, one with too few windows');
  assert.equal(levels(windows([20, 20, 40, 40], null, [9, 9, 1, 1])).verdict, 'two levels, the frequency separates them');
});

test('the frequency separates the levels only when each low window is above each high window', () =>
{
  const shares = [10, 40, 11, 42];
  const same = [5, 5, 5, 6];
  assert.deepEqual(levels(windows(shares, same, [30, 20, 28, 21])), { share_ratio: 4.2, cycles_ratio: 1.2, verdict: 'two levels, the frequency separates them and the cycles have one level' });
  // The cycles change too, or are not known: the work of the two levels is not shown to be the same.
  assert.equal(levels(windows(shares, shares, [30, 20, 28, 21])).verdict, 'two levels, the frequency separates them');
  assert.equal(levels(windows(shares, null, [30, 20, 28, 21])).verdict, 'two levels, the frequency separates them');
  // One low window at the frequency of a high window, or the opposite order.
  assert.equal(levels(windows(shares, same, [30, 20, 21, 21])).verdict, 'two levels, the frequency does not separate them');
  assert.equal(levels(windows(shares, same, [20, 30, 21, 28])).verdict, 'two levels, the frequency does not separate them');
});

test('the sql reads of the idle cell (RFC 0072, 2026-12-23) have two levels that the frequency separates', () =>
{
  const usage = [21197, 20352, 24850, 25305, 25635, 25337, 23839, 11459, 12110, 12120, 12053, 21038];
  const frequency = [2.13, 2.13, 2.2, 2.01, 1.9, 1.89, 2, 3.19, 2.77, 3.34, 2.66, 2.22];
  assert.equal(levels(windows(usage, null, frequency)).verdict, 'two levels, the frequency separates them');
});
