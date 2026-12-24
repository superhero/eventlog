import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPacerTries, micros, pacerTry } from './pacer-tries.js';

// Synthetic DEBUG messages through the parser and the checks of the probes (issue #23). T0 is
// the failure of try 1. A time is microseconds after T0.
const t0 = Date.parse('2026-12-22T10:00:00Z') * 1000;
const text = offset =>
{
  const at = t0 + offset;
  const date = new Date(Math.floor(at / 1000)).toISOString().slice(0, 19);
  return `${date}.${String(((at % 1_000_000) + 1_000_000) % 1_000_000).padStart(6, '0')}Z`;
};
const item = 'step of group qa-pacer-backoff';
const message = (started, failed, number, until) => `the pacer ${item} started at ${started} and failed at ${failed}, try ${number}: the next try is not before ${until}`;
const one = (started, failed, number, until) => pacerTry(message(text(started), text(failed), number, text(until)), item);
const planned = [0.2, 0.4];
const tries = start => [one(-20_000, 0, 1, 200_000), one(start, 220_000, 2, 620_000)];

test('the time parser keeps the microseconds and refuses other forms', () =>
{
  assert.equal(micros(text(1)) - micros(text(0)), 1);
  assert.equal(micros('2026-12-22T10:00:00.200Z'), null);
  assert.equal(micros('not a time'), null);
  assert.equal(micros(undefined), null);
});

test('a try that starts 1 us before the end of the pause fails (a)', () =>
{
  assert.throws(() => checkPacerTries(tries(199_999), planned), /try 2 starts 0\.000001 s before/u);
});

test('a try that starts at the end of the pause passes (b)', () =>
{
  assert.deepEqual(checkPacerTries(tries(200_000), planned), { start: [0], failure: [20_000] });
});

test('a try that starts 1 us after the end of the pause passes (c)', () =>
{
  assert.deepEqual(checkPacerTries(tries(200_001), planned).start, [1]);
});

test('with 3 tries, try 3 starts at the end of pause 2, not of pause 1 (m)', () =>
{
  // Pause 1 ends at 200,000 µs, and pause 2 ends at 620,000 µs. Try 3 at 619,999 µs is after the
  // end of pause 1, so a check against pause 1 lets it pass.
  const three = start => [one(-20_000, 0, 1, 200_000), one(200_000, 220_000, 2, 620_000), one(start, 640_000, 3, 1_440_000)];
  const longer = [0.2, 0.4, 0.8];
  assert.throws(() => checkPacerTries(three(619_999), longer), /try 3 starts 0\.000001 s before the pause of try 2 ends/u);
  assert.deepEqual(checkPacerTries(three(620_000), longer), { start: [0, 0], failure: [20_000, 20_000] });
  assert.deepEqual(checkPacerTries(three(620_001), longer).start, [0, 1]);
});

test('the old message, with no start time, fails with the try number (d)', () =>
{
  const old = pacerTry(`the pacer ${item} failed at ${text(220_000)}, try 2: the next try is not before ${text(620_000)}`, item);
  assert.throws(() => checkPacerTries([tries(200_000)[0], old], planned), /try 2 has no valid start time/u);
});

test('a start time with milliseconds only, or a word, fails (e)', () =>
{
  const short = pacerTry(message('2026-12-22T10:00:00.200Z', text(220_000), 2, text(620_000)), item);
  assert.throws(() => checkPacerTries([tries(200_000)[0], short], planned), /try 2 has no valid start time/u);
  const word = pacerTry(message('soon', text(220_000), 2, text(620_000)), item);
  assert.throws(() => checkPacerTries([tries(200_000)[0], word], planned), /try 2 has no valid start time/u);
});

test('a wrong pause fails also with a valid start (f)', () =>
{
  assert.throws(() => checkPacerTries([one(-20_000, 0, 1, 200_000), one(200_000, 220_000, 2, 720_000)], planned), /pause 2 is 0\.5 s, not 0\.4 s/u);
});

test('the upper bound is on the failure, below the limit (g)', () =>
{
  assert.deepEqual(checkPacerTries([one(-20_000, 0, 1, 200_000), one(200_000, 699_999, 2, 1_099_999)], planned, { lateBelow: 0.5 }).failure, [499_999]);
  assert.throws(() => checkPacerTries([one(-20_000, 0, 1, 200_000), one(200_000, 700_000, 2, 1_100_000)], planned, { lateBelow: 0.5 }), /fails 0\.5 s after/u);
});

test('with no upper bound a late failure passes (h)', () =>
{
  assert.deepEqual(checkPacerTries([one(-20_000, 0, 1, 200_000), one(200_000, 5_200_000, 2, 5_600_000)], planned).failure, [5_000_000]);
});

test('a missing try fails on the numbers (i)', () =>
{
  assert.throws(() => checkPacerTries([one(-20_000, 0, 1, 200_000), one(200_000, 220_000, 3, 620_000)], planned), /the tries are \[1,3\]/u);
});

test('a try that starts after its failure fails (j)', () =>
{
  assert.throws(() => checkPacerTries([one(-20_000, 0, 1, 200_000), one(230_000, 220_000, 2, 620_000)], planned), /try 2 starts after its failure/u);
});

test('a try that starts at its failure passes (l)', () =>
{
  assert.deepEqual(checkPacerTries([one(-20_000, 0, 1, 200_000), one(220_000, 220_000, 2, 620_000)], planned), { start: [20_000], failure: [20_000] });
});

test('a message of another item is not a try (k)', () =>
{
  assert.equal(pacerTry(message(text(0), text(1), 1, text(2)).replace('qa-pacer-backoff', 'other'), item), null);
  assert.equal(pacerTry('the pacer run of schedule qa-pacer-backoff started at x', item), null);
});
