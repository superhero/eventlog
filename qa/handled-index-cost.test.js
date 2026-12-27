import test from 'node:test';
import assert from 'node:assert/strict';
import { BENCH_INDEXES } from './dead-letter-history.js';
import { DESIGNS, ENDINGS, LIMITS, judgeEnding } from './handled-index-cost.js';

// The rules of RFC 0053, S10, with synthetic input (SOP 0021, step 7).

const rounds = 40;
const series = (base, noise = 0.002) => Array.from({ length: rounds }, (_, round) => base * (1 + noise * (round % 5 - 2)));
const input = (ratios = {}, noise) => ({ times: Object.fromEntries(Object.keys(DESIGNS).map(name => [name, series(2000 * (ratios[name] ?? 1), name === 'without' ? 0 : noise)])),
  throttledUs: Object.fromEntries(Object.keys(DESIGNS).map(name => [name, Array(rounds).fill(0)])) });

test('each index design has an index of the reads, and each ending has a limit', () =>
{
  for (const index of Object.values(DESIGNS)) if (index) assert.ok(BENCH_INDEXES[index], index);
  for (const ending of ENDINGS) assert.ok(LIMITS[ending] > 1, ending);
});

test('an index is fit up to the limit of its ending, and not above it', () =>
{
  const { valid, designs } = judgeEnding('finalized', input({ index2: 1.029, index3: 1.031 }));
  assert.equal(valid, true);
  assert.deepEqual([designs.index2.fit, designs.index3.fit], [true, false]);
  assert.equal(judgeEnding('handled', input({ index3: 1.09 })).designs.index3.fit, true);
  assert.equal(designs.control.fit, undefined);
});

test('a control out of its range or with a wide interval gives no verdict', () =>
{
  for (const bad of [input({ control: 1.021 }), input({ control: 0.979 }), input({}, 0.03)])
  {
    const { valid, problems, designs } = judgeEnding('finalized', bad);
    assert.equal(valid, false);
    assert.ok(problems.length);
    assert.equal(designs.index2.fit, null);
  }
});

test('a throttled round, or a round with no counter, gives no verdict', () =>
{
  for (const value of [5, null])
  {
    const paused = input();
    paused.throttledUs.index3[7] = value;
    assert.match(judgeEnding('handled', paused).problems.join(), /^index3 has a throttled round/u);
  }
});
