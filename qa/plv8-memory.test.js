import test from 'node:test';
import assert from 'node:assert/strict';
import { costFacts, heapKib, medianSlope, sessionFacts, sessionList } from './plv8-memory.js';

// Samples of a session: a warm-up step, then a growth in bytes for each operation.
const session = (bytes, { warmup = 8000, change = kib => kib } = {}) => Array.from({ length: 101 }, (_, index) =>
  ({ operations: index * 2000, kib: change(20000 + (index > 5 ? warmup : 0) + index * 2000 * bytes / 1024, index) }));

test('the slope is the median of the pairs, so one step of the heap does not set it', () =>
{
  assert.equal(medianSlope([{ operations: 0, kib: 10 }]), null);
  assert.equal(medianSlope([{ operations: 0, kib: 0 }, { operations: 1024, kib: 32 }]), 32);
  const stepped = session(64, { warmup: 0, change: (kib, index) => kib + (index > 90 ? 4000 : 0) });
  assert.ok(Math.abs(medianSlope(stepped) - 64) < 2, String(medianSlope(stepped)));
});

test('the warm-up is not part of the slope', () =>
{
  const facts = sessionFacts(session(64), 2);
  assert.ok(Math.abs(facts.slope_bytes - 64) < 1e-6);
  assert.ok(Math.abs(facts.bytes_per_call - 32) < 1e-6);
  assert.equal(facts.as_predicted, true);
  assert.equal(facts.linear, true);
  assert.equal(facts.control_valid, null);
  assert.ok(facts.warmup_kib >= 8000);
});

test('the range of a plv8 call has a limit on each side', () =>
{
  for (const [bytes, expected] of [[28.9, false], [29.1, true], [32.9, true], [33.1, false]]) assert.equal(sessionFacts(session(bytes * 2), 2).as_predicted, expected, String(bytes));
});

test('a control is valid from -4 to 4 bytes for each operation', () =>
{
  for (const [bytes, expected] of [[-4.1, false], [-3.9, true], [0, true], [3.9, true], [4.1, false]]) assert.equal(sessionFacts(session(bytes), 0).control_valid, expected, String(bytes));
});

test('a growth that stops is not linear', () =>
{
  assert.equal(sessionFacts(session(64, { change: (kib, index) => index > 60 ? 40000 : kib }), 2).linear, false);
});

test('a session is bounded when its largest memory does not increase from half to half', () =>
{
  // A reset each 5 samples: the memory goes back to the start of its cycle.
  const cycles = residue => Array.from({ length: 101 }, (_, index) => ({ operations: index * 2000, kib: 30000 + (index % 5) * 125 + (index > 60 ? residue : 0) }));
  assert.equal(sessionFacts(cycles(0), 2).bounded, true);
  assert.equal(sessionFacts(cycles(4096), 2).bounded, true);
  assert.equal(sessionFacts(cycles(4097), 2).bounded, false);
  assert.equal(sessionFacts(session(64), 2).bounded, false);
});

test('the heap is separate from the growth outside it', () =>
{
  assert.equal(heapKib([{ user: 'a', total_heap_size: 2048 }, { user: 'b', total_heap_size: 1024 }]), 3);
  assert.equal(heapKib([]), 0);
  assert.equal(heapKib(null), 0);
  const samples = session(275).map(sample => ({ ...sample, heap_kib: sample.operations * 83 / 1024 }));
  const facts = sessionFacts(samples, 6);
  assert.ok(Math.abs(facts.outside_heap_bytes_per_call - 32) < 1e-6);
  assert.equal(facts.as_predicted, false);
  assert.equal(sessionFacts(session(64), 2).outside_heap_bytes, null);
});

test('only known sessions are selected', () =>
{
  assert.equal(sessionList(null), null);
  assert.deepEqual(sessionList('writer, consumer'), ['writer', 'consumer']);
  assert.throws(() => sessionList('writer,other'), /unknown session "other"/u);
});

test('the cost gives a verdict only with a valid control', () =>
{
  const rounds = control => ({ product: [1, 2, 1], control: [control, 2 * control, control], cheap: [1.04, 2.08, 1.04], slow: [1.06, 2.12, 1.06] });
  const valid = costFacts(rounds(1.01));
  assert.equal(valid.control_valid, true);
  assert.equal(valid.designs.cheap.within_limit, true);
  assert.equal(valid.designs.slow.within_limit, false);
  for (const control of [0.94, 1.06])
  {
    const facts = costFacts(rounds(control));
    assert.equal(facts.control_valid, false);
    assert.equal(facts.designs.cheap.within_limit, null);
  }
});
