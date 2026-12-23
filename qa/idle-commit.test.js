import test from 'node:test';
import assert from 'node:assert/strict';
import { HELD_ROUNDS, HELD_WRITERS, IDLE_MS, LATE_MS, LONG_MS, ROUNDS, STEADY_CALLS, WARMUP_CALLS, at, heldOutcome, idleOutcome, sideFacts } from './idle-commit.js';

// The rule of the probe of the first commit after an idle span (RFC 0061), with synthetic input
// on each side of each limit (SOP 0021, step 7).

const pairs = differences => differences.map(difference => ({ idle_ms: 5 + difference, steady_ms: 5 }));
const spread = (low, high, count = ROUNDS) => Array.from({ length: count }, (_, index) => index < count / 2 ? low : high);

test('the limits are the values of the rule', () =>
{
  assert.deepEqual([ROUNDS, IDLE_MS, STEADY_CALLS, LATE_MS, WARMUP_CALLS], [200, 250, 10, 20, 20]);
});

test('slower after idle when the p25 of the differences is above 0', () =>
{
  // 200 differences: the index of the p25 is 49. 49 values at -1 put the p25 at 0.001.
  const values = [...Array(49).fill(-1), ...Array(151).fill(0.001)];
  assert.equal(idleOutcome(pairs(values)).outcome, 'slower after idle');
  // 50 values at 0: the p25 is 0, so the outcome is not `slower after idle`.
  const zero = [...Array(50).fill(0), ...Array(150).fill(1)];
  assert.equal(idleOutcome(pairs(zero)).outcome, 'inconclusive');
});

test('not slower when the p75 of the differences is 0 or less', () =>
{
  // The index of the p75 is 149.
  assert.equal(idleOutcome(pairs([...Array(150).fill(0), ...Array(50).fill(5)])).outcome, 'not slower');
  assert.equal(idleOutcome(pairs([...Array(149).fill(0), ...Array(51).fill(0.001)])).outcome, 'inconclusive');
});

test('fewer than 200 pairs, or a failed call, is inconclusive', () =>
{
  assert.equal(idleOutcome(pairs(spread(1, 2, 199))).outcome, 'inconclusive');
  assert.equal(idleOutcome(pairs(spread(1, 2))).outcome, 'slower after idle');
  assert.equal(idleOutcome(pairs(spread(1, 2)), { failed: 1 }).outcome, 'inconclusive');
  assert.equal(idleOutcome([]).difference_p50_ms, null);
});

test('the facts of a side give the share above 20 ms', () =>
{
  assert.deepEqual(sideFacts([20, 20.001, 1, 3]), { count: 4, p50_ms: 3, p95_ms: 20, max_ms: 20.001, late_share: 0.25 });
  assert.deepEqual(sideFacts([]), { count: 0, p50_ms: null, p95_ms: null, max_ms: null, late_share: null });
  assert.equal(at([3, 1, 2], 0.5), 2);
});

test('the held rule: the outcome, and whether it explains the late calls and a long event', () =>
{
  const rounds = (held, count = HELD_ROUNDS) => held.slice(0, count).map(value => ({ held_ms: value, steady_ms: 5, waiters: HELD_WRITERS }));
  assert.deepEqual([HELD_ROUNDS, HELD_WRITERS, LONG_MS], [100, 4, 100]);
  // 10 of 100 rounds above 20 ms: explains the late calls. 9: not.
  const ten = [...Array(90).fill(6), ...Array(10).fill(20.001)];
  assert.equal(heldOutcome(rounds(ten)).explains_late_calls, true);
  assert.equal(heldOutcome(rounds([...Array(91).fill(6), ...Array(9).fill(20.001)])).explains_late_calls, false);
  assert.equal(heldOutcome(rounds([...Array(90).fill(6), ...Array(10).fill(20)])).explains_late_calls, false);
  // A held value above 100 ms explains a long event. A value of 100 ms does not.
  assert.equal(heldOutcome(rounds([...Array(99).fill(6), 100.001])).explains_long_event, true);
  assert.equal(heldOutcome(rounds([...Array(99).fill(6), 100])).explains_long_event, false);
  // The outcome uses the rule of the first probe, with 100 rounds.
  assert.equal(heldOutcome(rounds(ten)).outcome, 'slower after the hold');
  assert.equal(heldOutcome(rounds(Array(100).fill(5))).outcome, 'not slower');
  assert.equal(heldOutcome(rounds(Array(100).fill(6), 99)).outcome, 'inconclusive');
  assert.equal(heldOutcome(rounds(ten), { failed: 1 }).outcome, 'inconclusive');
  assert.equal(heldOutcome([]).late_share, null);
});

test('the held rule: a round with fewer than 4 waiters is a failed round', () =>
{
  const ten = [...Array(90).fill(6), ...Array(10).fill(20.001)];
  const all = ten.map(value => ({ held_ms: value, steady_ms: 5, waiters: 4 }));
  const result = heldOutcome(all);
  assert.deepEqual([result.outcome, result.failed, result.short_rounds, result.explains_late_calls], ['slower after the hold', 0, 0, true]);
  // One round with 3 waiters: inconclusive, and the explains_ values are null.
  const three = heldOutcome(all.map((round, index) => index === 0 ? { ...round, waiters: 3 } : round));
  assert.deepEqual([three.outcome, three.failed, three.short_rounds, three.explains_late_calls, three.explains_long_event], ['inconclusive', 1, 1, null, null]);
  // A round with no count of waiters is also a failed round.
  assert.equal(heldOutcome(all.map((round, index) => index === 0 ? { held_ms: round.held_ms, steady_ms: 5 } : round)).short_rounds, 1);
});

test('the held rule: the explains_ values are null when rounds are missing or a call failed', () =>
{
  const all = [...Array(99).fill(6), 100.001].map(value => ({ held_ms: value, steady_ms: 5, waiters: 4 }));
  assert.equal(heldOutcome(all).explains_long_event, true);
  // 99 rounds: the late round would give true, but the rule does not define it.
  const missing = heldOutcome(all.slice(1));
  assert.deepEqual([missing.explains_late_calls, missing.explains_long_event], [null, null]);
  const failed = heldOutcome(all, { failed: 1 });
  assert.deepEqual([failed.explains_late_calls, failed.explains_long_event], [null, null]);
});
