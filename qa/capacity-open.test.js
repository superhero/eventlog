import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LAG_FLOOR_MS, MIN_CONTROLS, S4_LIMIT, arrivalTime, controlLimits, disturbance, dueArrivals, generatorFlags, holdCounts, holdReport, holdLatency, holdMeasures, holdResult, lagLimit, limitOf, openLoop, openWork, outcomeOf, queueSize, quiet, signalLimits, slope, summary, sweep, verdict, wholePercentUp } from './capacity-open.js';

// The open-loop generator with a given clock (SOP 0021, step 2). The send function keeps each
// operation; the test completes it. No timer runs.
function generator({ rate, writers, queue })
{
  const clock = { now: 0 };
  const sent = [];
  const loop = openLoop({ rate, writers, queue, t0: 0, clock: () => clock.now, send: (connection, record, done) => sent.push({ connection, record, done }) });
  return { clock, sent, loop };
}

// Runs the generator each 1 ms to the end. Each operation commits latency ms after its send. No
// tick happens in the stall [from, to).
function drive({ rate, writers, queue, end, latency = 1, stall = null })
{
  const { clock, sent, loop } = generator({ rate, writers, queue });
  let first = 0;
  for (clock.now = 0; clock.now <= end; clock.now++)
  {
    while (first < sent.length && sent[first].record.sent + latency <= clock.now) sent[first++].done(null);
    if (!stall || clock.now < stall[0] || clock.now >= stall[1]) loop.tick(clock.now);
  }
  return loop;
}

test('the schedule gives arrival k at t0 + k / rate, and a late tick releases each due arrival with its own time', () =>
{
  assert.equal(arrivalTime(1000, 4, 3), 1750);
  assert.equal(arrivalTime(0, 3, 300000), 100000000);
  assert.deepEqual(dueArrivals(0, 1000, 0, 0), [{ k: 0, scheduled: 0 }]);
  assert.deepEqual(dueArrivals(0, 1000, 1, 0.5), []);
  assert.deepEqual(dueArrivals(0, 1000, 1, 3), [{ k: 1, scheduled: 1 }, { k: 2, scheduled: 2 }, { k: 3, scheduled: 3 }]);
  const { clock, sent, loop } = generator({ rate: 1000, writers: 4, queue: 4 });
  clock.now = 0;
  assert.equal(loop.tick(), 1);
  clock.now = 3;
  assert.equal(loop.tick(), 3);
  assert.deepEqual(sent.map(({ record }) => [record.scheduled, record.sent]), [[0, 0], [1, 3], [2, 3], [3, 3]]);
  assert.equal(loop.tick(3), 0);
  assert.equal(queueSize(250), 250);
  assert.equal(queueSize(0.5), 1);
});

test('an arrival gets an idle connection, else a place in the queue, else it is dropped; the queue is first in, first out', () =>
{
  const { clock, sent, loop } = generator({ rate: 1000, writers: 2, queue: 2 });
  clock.now = 5;
  loop.tick();
  assert.deepEqual(loop.records.map(({ queued, outcome, connection }) => [queued, outcome, connection]),
    [[false, null, 0], [false, null, 1], [true, null, null], [true, null, null], [false, 'dropped', null], [false, 'dropped', null]]);
  assert.equal(loop.waiting(), 2);
  assert.equal(loop.inFlight(), 2);
  clock.now = 6;
  sent[1].done(null);
  assert.equal(sent[2].record.k, 2);
  assert.equal(sent[2].connection, 1);
  assert.equal(sent[2].record.sent, 6);
  sent[1].done(null);
  assert.equal(sent.length, 3, 'a second call of done does nothing');
  sent[0].done({ code: '55P03' });
  assert.equal(sent[3].record.k, 3);
  assert.equal(sent[3].connection, 0);
  sent[2].done({ code: '57014' });
  sent[3].done({ code: '23505' });
  assert.equal(loop.inFlight(), 0);
  // Connection 1 became idle first. Arrival 6 gets it, arrival 7 gets connection 0, and arrival 8
  // waits in the queue.
  clock.now = 8;
  loop.tick();
  assert.deepEqual(sent.slice(4).map(({ connection, record }) => [record.k, connection]), [[6, 1], [7, 0]]);
  assert.equal(loop.waiting(), 1);
  loop.stop();
  clock.now = 20;
  assert.equal(loop.tick(), 0);
  const counts = holdCounts(loop.records, 0, 9);
  assert.deepEqual(counts, { offered: 9, admitted: 7, dropped: 2, committed: 1, rejected: 2, failed: 1, not_sent: 1, in_flight: 2 });
  assert.equal(counts.offered, counts.admitted + counts.dropped);
  assert.equal(counts.admitted, counts.committed + counts.rejected + counts.failed + counts.not_sent + counts.in_flight);
  assert.deepEqual(holdCounts(loop.records, 2, 5), { offered: 3, admitted: 2, dropped: 1, committed: 0, rejected: 1, failed: 1, not_sent: 0, in_flight: 0 });
});

test('after the stop the queue drains, and abandon fails each arrival with no outcome (RFC 0065)', () =>
{
  const clock = { now: 0 };
  const sent = [];
  const loop = openLoop({ rate: 1000, writers: 1, queue: 10, t0: 0, clock: () => clock.now, stopAt: 4, send: (connection, record, done) => sent.push(done) });
  clock.now = 9;
  assert.equal(loop.tick(), 4, 'no arrival at or after stopAt');
  loop.stop();
  assert.equal(loop.tick(), 0);
  sent[0](null);
  assert.equal(sent.length, 2, 'the queue drains after the stop');
  assert.deepEqual(holdCounts(loop.records, 0, 10), { offered: 4, admitted: 4, dropped: 0, committed: 1, rejected: 0, failed: 0, not_sent: 2, in_flight: 1 });
  loop.abandon();
  sent[1](null);
  const counts = holdCounts(loop.records, 0, 10);
  assert.deepEqual(counts, { offered: 4, admitted: 4, dropped: 0, committed: 1, rejected: 0, failed: 3, not_sent: 0, in_flight: 0 });
  assert.equal(holdMeasures({ counts, latency: { from_arrival: { p99_ms: 1 } }, growth: 0, heldSeconds: 1 }).errors, 0.75, 'the abandoned arrivals count in the errors');
  assert.equal(holdLatency(loop.records, 0, 10).from_arrival.samples, 1);
});

test('the outcome comes from the SQLSTATE: 55P03 and 57014 are rejected, other errors fail', () =>
{
  assert.equal(outcomeOf(null), 'committed');
  assert.equal(outcomeOf(undefined), 'committed');
  assert.equal(outcomeOf({ code: '55P03' }), 'rejected');
  assert.equal(outcomeOf({ code: '57014' }), 'rejected');
  assert.equal(outcomeOf({ code: '40001' }), 'failed');
  assert.equal(outcomeOf(new Error('connection lost')), 'failed');
});

test('the generator refuses a rate, a writer count or a queue out of range', () =>
{
  const make = values => () => openLoop({ rate: 10, writers: 1, queue: 1, t0: 0, clock: () => 0, send: () => null, ...values });
  for (const values of [{ rate: 0 }, { writers: 0 }, { writers: 17 }, { writers: 1.5 }, { queue: -1 }]) assert.throws(make(values));
  assert.doesNotThrow(make({ writers: 16, queue: 0 }));
});

test('a stall of 2 s of the generator gives a p99 of about 2 s from the scheduled arrival, and a small p99 from the send', () =>
{
  const loop = drive({ rate: 100, writers: 1, queue: 1000, end: 10000, stall: [4000, 6000] });
  const counts = holdCounts(loop.records, 0, 10000);
  assert.equal(counts.offered, 1000);
  assert.equal(counts.committed, 1000);
  const latency = holdLatency(loop.records, 0, 10000);
  assert.equal(latency.from_send.p99_ms, 1);
  assert.equal(latency.from_send.max_ms, 1);
  assert.ok(latency.from_arrival.p99_ms >= 1900 && latency.from_arrival.p99_ms <= 2100, `p99 from the arrival is ${latency.from_arrival.p99_ms} ms`);
  assert.equal(latency.from_arrival.max_ms, 2001);
  assert.equal(latency.from_arrival.p50_ms, 1);
  // Only arrival 400 did not wait in the queue after the stall: it is sent 2000 ms late.
  assert.equal(latency.schedule_lag.max_ms, 2000);
  assert.equal(latency.schedule_lag.samples, 1000 - loop.records.filter(({ queued }) => queued).length);
  const calm = holdLatency(drive({ rate: 100, writers: 1, queue: 1000, end: 10000 }).records, 0, 10000);
  assert.equal(calm.from_arrival.p99_ms, 1);
  assert.equal(calm.schedule_lag.max_ms, 0);
});

test('the latency to the finalization uses the finalized time, and a summary of no value is null', () =>
{
  const records = [0, 10, 20].map((scheduled, index) => ({ scheduled, sent: scheduled, done: scheduled + 2, outcome: 'committed', queued: false, finalized: index === 2 ? undefined : scheduled + 100 }));
  assert.deepEqual(holdLatency(records, 0, 30).to_finalization, { samples: 2, p50_ms: 100, p95_ms: 100, p99_ms: 100, max_ms: 100 });
  assert.deepEqual(summary([]), { samples: 0, p50_ms: null, p95_ms: null, p99_ms: null, max_ms: null });
  assert.deepEqual(summary([3, 1, 2, 4]), { samples: 4, p50_ms: 2, p95_ms: 4, p99_ms: 4, max_ms: 4 });
});

test('the open work is the commits less the finalizations, and its slope is the least-squares line', () =>
{
  const points = openWork([2900, 100, 1500, 900, 2200, 2100], [2500, 950], 0, 3000);
  assert.deepEqual(points, [{ at: 1000, open: 1 }, { at: 2000, open: 2 }, { at: 3000, open: 4 }]);
  assert.equal(slope(points), 1.5);
  assert.equal(slope([{ at: 0, open: 7 }, { at: 1000, open: 7 }]), 0);
  assert.equal(slope([{ at: 0, open: 7 }]), null);
});

const criteria = { duration_seconds: 600, backlog_growth: 0.01, commit_p99_ms: 1000, finalization_p99_ms: 5000, errors: 0.002 };
const atLimits = { duration_seconds: 600, backlog_growth: 0.01, commit_p99_ms: 1000, finalization_p99_ms: 5000, errors: 0.002 };
const above = { duration_seconds: 599.9, backlog_growth: 0.0101, commit_p99_ms: 1000.1, finalization_p99_ms: 5000.1, errors: 0.0021 };

test('each criterion passes at its limit and fails beyond it', () =>
{
  assert.deepEqual(verdict(atLimits, criteria), { passed: true, failed: [], checks: Object.entries(criteria).map(([name, limit]) => ({ name, measure: limit, limit, passed: true })) });
  for (const name of Object.keys(criteria))
  {
    const result = verdict({ ...atLimits, [name]: above[name] }, criteria);
    assert.equal(result.passed, false, name);
    assert.deepEqual(result.failed, [name]);
  }
});

test('a null limit only records, a criterion that does not apply is left out, and a missing measure fails', () =>
{
  const open = Object.fromEntries(Object.keys(criteria).map(name => [name, null]));
  const result = verdict(above, open);
  assert.equal(result.passed, true);
  assert.equal(result.checks.length, 5);
  const applies = ['duration_seconds', 'backlog_growth', 'commit_p99_ms', 'errors'];
  const append = verdict({ ...atLimits, finalization_p99_ms: undefined }, criteria, applies);
  assert.deepEqual(append.checks.map(({ name }) => name), applies);
  assert.equal(append.passed, true);
  assert.deepEqual(verdict({ ...atLimits, finalization_p99_ms: undefined }, criteria).failed, ['finalization_p99_ms'], 'a criterion that applies with no measure fails');
  assert.deepEqual(verdict({ ...atLimits, backlog_growth: null }, criteria).failed, ['backlog_growth']);
  assert.deepEqual(verdict({ ...atLimits, errors: NaN }, criteria).failed, ['errors']);
});

test('the measures of a hold: errors are dropped, rejected and failed work over the offered work', () =>
{
  const counts = { offered: 1000, admitted: 990, dropped: 10, committed: 985, rejected: 3, failed: 2, not_sent: 0, in_flight: 0 };
  const latency = { from_arrival: { p99_ms: 12 }, to_finalization: { p99_ms: 40 } };
  assert.deepEqual(holdMeasures({ counts, latency, growth: 0.001, heldSeconds: 600 }), { duration_seconds: 600, backlog_growth: 0.001, commit_p99_ms: 12, finalization_p99_ms: 40, errors: 0.015 });
  assert.equal(holdMeasures({ counts, latency: { from_arrival: { p99_ms: 12 } }, growth: 0, heldSeconds: 1 }).finalization_p99_ms, undefined);
  assert.equal(holdMeasures({ counts: { ...counts, offered: 0 }, latency, growth: 0, heldSeconds: 1 }).errors, null);
});

const limits = { s1: 0.03, s2: 0.02, s3: { write_bytes: 1000, write_ops: 10 }, s4: S4_LIMIT };
const calm = { s1: { '4,12': 0.03, '5,13': 0.01 }, s3: { write_bytes: 1000, write_ops: 10 }, s4: { other: 0.049 } };

test('each signal is not disturbed at its limit and disturbed above it', () =>
{
  const still = disturbance([calm], [1.02, 0.98], limits);
  assert.equal(still.disturbed, false);
  assert.deepEqual(still.reasons, []);
  const cases = [
    ['s1', [{ ...calm, s1: { '4,12': 0.0301 } }], [1]],
    ['s2', [calm], [1, 0.9799]],
    ['s3_bytes', [{ ...calm, s3: { write_bytes: 1001, write_ops: 0 } }], [1]],
    ['s3_ops', [{ ...calm, s3: { write_bytes: 0, write_ops: 11 } }], [1]],
    ['s4', [{ ...calm, s4: { other: 0.0501 } }], [1]],
  ];
  for (const [name, intervals, controls] of cases)
  {
    const result = disturbance(intervals, controls, limits);
    assert.equal(result.disturbed, true, name);
    assert.deepEqual(Object.entries(result.signals).filter(([, { above }]) => above).map(([signal]) => signal), [name]);
  }
  assert.equal(disturbance([{ ...calm, s4: { other: 0.05 } }], [1], limits).disturbed, false);
  const records = disturbance([{ ...calm, s1: { '4,12': 0.5 }, s4: { other: 0.5 } }], [1.5], { s1: null, s2: null, s3: null, s4: null });
  assert.equal(records.disturbed, false);
  assert.equal(records.signals.s1.measure, 0.5);
});

test('a signal that is not known is not quiet, and a failed hold with it is not valid (RFC 0065)', () =>
{
  const cases = [
    ['s1', [{ ...calm, s1: { '4,12': null } }], [1]],
    ['s1', [{ s3: calm.s3, s4: calm.s4 }], [1]],
    ['s2', [calm], [1, NaN]],
    ['s3_bytes', [{ ...calm, s3: undefined }], [1]],
    ['s4', [{ ...calm, s4: { other: null } }], [1]],
    ['s4', [{ s1: calm.s1, s3: calm.s3 }], [1]],
  ];
  for (const [name, intervals, controls] of cases)
  {
    const result = disturbance(intervals, controls, limits);
    assert.ok(result.unknown.includes(name), `${name}: ${JSON.stringify(result.unknown)}`);
    assert.equal(result.disturbed, false);
    assert.equal(holdResult({ passed: false, disturbed: result.disturbed, unknown: result.unknown }).result, 'not valid', name);
    assert.equal(holdResult({ passed: true, disturbed: result.disturbed, unknown: result.unknown }).result, 'held', name);
  }
  assert.deepEqual(disturbance([{ ...calm, s1: { '4,12': null } }], [1], { ...limits, s1: null }).unknown, [], 'a signal that only records is never unknown');
});

test('an interval is quiet when each other container uses less than 5 % of one CPU', () =>
{
  assert.equal(quiet({ s4: { a: 0.0012, b: 0.0499 } }), true);
  assert.equal(quiet({ s4: { a: 0.05 } }), false);
  assert.equal(quiet({ s4: {} }), true, 'no other container');
  assert.equal(quiet({}), false, 'no S4 record');
  assert.equal(quiet({ s4: { a: null } }), false);
  assert.equal(quiet({ s4: { a: NaN } }), false);
});

test('the pilot takes the limits of S1 and S3 from the quiet intervals only', () =>
{
  const intervals = [
    { s1: { '4,12': 0.004, '5,13': 0.011 }, s3: { write_bytes: 4000, write_ops: 3 }, s4: { a: 0.001 } },
    { s1: { '4,12': 0.009 }, s3: { write_bytes: 5000, write_ops: 2 }, s4: { a: 0.002 } },
    { s1: { '4,12': 0.4 }, s3: { write_bytes: 90000, write_ops: 99 }, s4: { a: 0.3 } },
  ];
  assert.deepEqual(signalLimits(intervals), { s1: 0.03, s3: { write_bytes: 10000, write_ops: 6 }, s4: S4_LIMIT });
  assert.deepEqual(signalLimits(intervals.slice(2)), { s1: null, s3: null, s4: S4_LIMIT });
  // Quiet zeros give the floors, not 0.
  assert.deepEqual(signalLimits([{ s1: { '4,12': 0 }, s3: { write_bytes: 0, write_ops: 0 }, s4: {} }]), { s1: 0.01, s3: { write_bytes: 4096, write_ops: 1 }, s4: S4_LIMIT });
  assert.equal(wholePercentUp(0.07), 0.07);
  assert.equal(wholePercentUp(0.0701), 0.08);
  assert.equal(wholePercentUp(0), 0);
});

test('the pilot keeps the control with the narrower quiet range, and S2 only records when each range is above 5 %', () =>
{
  const controls = (type, values, noisy = []) => [...values.map(value => ({ type, cpu_per_event: value, quiet: true })), ...noisy.map(value => ({ type, cpu_per_event: value, quiet: false }))];
  const pilot = controlLimits([...controls('open', [100, 101, 99, 100, 102], [150]), ...controls('closed', [100, 104, 96, 100, 100])]);
  assert.equal(pilot.type, 'open');
  assert.equal(pilot.reference, 100);
  assert.equal(pilot.limit, 0.04);
  const wide = controlLimits([...controls('open', [100, 106, 100, 100, 100]), ...controls('closed', [100, 94, 107, 100, 100])]);
  assert.equal(wide.limit, null);
  assert.equal(wide.type, 'open');
  assert.equal(controlLimits([]).limit, null);
  // A type needs MIN_CONTROLS quiet controls: 4 quiet and 1 noisy are too few.
  assert.equal(MIN_CONTROLS, 5);
  assert.deepEqual(controlLimits(controls('open', [100, 100, 100, 100], [100])), { type: null, reference: null, limit: null, types: [] });
  assert.equal(controlLimits(controls('open', [100])).limit, null);
  const few = controlLimits([...controls('open', [100, 100, 100, 100]), ...controls('closed', [100, 102, 98, 100, 100])]);
  assert.equal(few.type, 'closed');
  assert.equal(few.limit, 0.04);
  assert.equal(controlLimits(controls('open', [100, 100, 100, 100, 100])).limit, 0.01, 'the floor of 1 %');
});

test('the four rows of the result table', () =>
{
  assert.deepEqual(holdResult({ passed: true, disturbed: false }), { result: 'held', disturbed: false });
  assert.deepEqual(holdResult({ passed: true, disturbed: true }), { result: 'held', disturbed: true });
  assert.deepEqual(holdResult({ passed: false, disturbed: false }), { result: 'not held', disturbed: false });
  assert.deepEqual(holdResult({ passed: false, disturbed: true }), { result: 'not valid', disturbed: true });
});

test('the generator flags: 90 % of the quota, and a lag p99 above the limit with a floor of 2 ms', () =>
{
  assert.deepEqual(generatorFlags({ generatorCores: 0.9, quota: 1, lagP99: 1, lagLimit: 2 }), ['generator_limited']);
  assert.deepEqual(generatorFlags({ generatorCores: 0.89, quota: 1, lagP99: 2, lagLimit: 2 }), []);
  assert.deepEqual(generatorFlags({ generatorCores: 0.1, quota: null, lagP99: 2.01, lagLimit: 1 }), ['generator_schedule_late']);
  assert.deepEqual(generatorFlags({ generatorCores: 0.1, quota: 1, lagP99: 4, lagLimit: 4 }), []);
  assert.deepEqual(generatorFlags({ generatorCores: 0.1, quota: 1, lagP99: 99, lagLimit: null }), []);
  assert.equal(lagLimit([0.4, 0.6]), LAG_FLOOR_MS);
  assert.equal(lagLimit([0.4, 3]), 6);
  assert.equal(lagLimit([]), null);
});

test('the limit of a hold: the generator, then the database, else not known with the failed criteria', () =>
{
  assert.equal(limitOf({ flags: ['generator_schedule_late'], databaseCores: 2, databaseCpus: 2 }), 'generator');
  assert.equal(limitOf({ databaseCores: 1.8, databaseCpus: 2, failed: ['errors'] }), 'database');
  assert.equal(limitOf({ databaseCores: 1.79, databaseCpus: 2, failed: ['errors', 'commit_p99_ms'] }), 'not known: errors, commit_p99_ms');
  assert.equal(limitOf({ databaseCores: 1.79, databaseCpus: 2, failed: ['errors'], dropped: 1 }), 'connections');
  assert.equal(limitOf({ databaseCores: 1.8, databaseCpus: 2, dropped: 1 }), 'database');
  assert.equal(limitOf({}), 'not known: no failed criterion');
});

const clock = { now: 0, deadline: 7200000, holdMs: 720000 };
const held = rate => ({ rate, result: 'held' });
const notHeld = (rate, limit = 'database') => ({ rate, result: 'not held', limit });
const notValid = rate => ({ rate, result: 'not valid' });

test('the sweep runs the rates in ascending order, stops at the first hold that is not held, then holds the highest held rate again', () =>
{
  const rates = [300, 100, 200];
  assert.deepEqual(sweep(rates, [], clock), { next: { rate: 100, reason: 'sweep' }, limit: null, lower_bound: null, lower_bound_reason: null });
  assert.deepEqual(sweep(rates, [held(100)], clock).next, { rate: 200, reason: 'sweep' });
  const stopped = [held(100), held(200), notHeld(300)];
  assert.deepEqual(sweep(rates, stopped, clock), { next: { rate: 200, reason: 'second hold' }, limit: 'database', lower_bound: null, lower_bound_reason: null });
  assert.deepEqual(sweep(rates, [...stopped, held(200)], clock), { next: null, limit: 'database', lower_bound: 200, lower_bound_reason: null });
  assert.deepEqual(sweep(rates, [notHeld(100, 'generator')], clock), { next: null, limit: 'generator', lower_bound: null, lower_bound_reason: 'no held rate' });
  assert.deepEqual(sweep(rates, [held(100), held(200), held(300)], clock).next, { rate: 300, reason: 'second hold' });
  assert.deepEqual(sweep(rates, [held(100), held(200), held(300), held(300)], clock), { next: null, limit: 'not reached', lower_bound: 300, lower_bound_reason: null });
});

test('a second hold that is not held moves to the next lower held rate; a not valid second hold gets one rerun (RFC 0065)', () =>
{
  const rates = [100, 200, 300];
  const stopped = [held(100), held(200), notHeld(300)];
  assert.deepEqual(sweep(rates, [...stopped, notHeld(200)], clock).next, { rate: 100, reason: 'second hold' });
  assert.deepEqual(sweep(rates, [...stopped, notHeld(200), held(100)], clock), { next: null, limit: 'database', lower_bound: 100, lower_bound_reason: null });
  assert.deepEqual(sweep(rates, [...stopped, notHeld(200), notHeld(100)], clock), { next: null, limit: 'database', lower_bound: null, lower_bound_reason: 'the second hold of 100 was not held' });
  assert.deepEqual(sweep(rates, [...stopped, notValid(200)], clock).next, { rate: 200, reason: 'rerun' });
  assert.deepEqual(sweep(rates, [...stopped, notValid(200), held(200)], clock).lower_bound, 200);
  assert.deepEqual(sweep(rates, [...stopped, notValid(200), notValid(200)], clock).next, { rate: 100, reason: 'second hold' });
  assert.deepEqual(sweep(rates, [...stopped, notValid(200), notValid(200), notValid(100), notValid(100)], clock), { next: null, limit: 'database', lower_bound: null, lower_bound_reason: 'the second hold of 100 was not valid two times' });
});

test('a not valid hold gets one rerun; a second not valid hold stops the sweep with the limit not found: disturbed', () =>
{
  const rates = [100, 200];
  const once = [held(100), notValid(200)];
  assert.deepEqual(sweep(rates, once, clock).next, { rate: 200, reason: 'rerun' });
  assert.deepEqual(sweep(rates, [...once, held(200)], clock).next, { rate: 200, reason: 'second hold' });
  const twice = [...once, notValid(200)];
  assert.deepEqual(sweep(rates, twice, clock), { next: { rate: 100, reason: 'second hold' }, limit: 'not found: disturbed', lower_bound: null, lower_bound_reason: null });
  assert.deepEqual(sweep(rates, [...twice, held(100)], clock), { next: null, limit: 'not found: disturbed', lower_bound: 100, lower_bound_reason: null });
});

test('a pilot runs each rate in the given order, repeated rates too, with no stop and no second hold', () =>
{
  const rates = [50, 50, 50];
  assert.deepEqual(sweep(rates, [], { ...clock, pilot: true }).next, { rate: 50, reason: 'pilot' });
  assert.deepEqual(sweep(rates, [held(50), notHeld(50)], { ...clock, pilot: true }).next, { rate: 50, reason: 'pilot' });
  assert.deepEqual(sweep(rates, [held(50), held(50), held(50)], { ...clock, pilot: true }), { next: null, limit: 'pilot', lower_bound: null, lower_bound_reason: 'pilot' });
  assert.equal(sweep(rates, [], { now: 6480001, deadline: 7200000, holdMs: 720000, pilot: true }).limit, 'time');
  // Out of a pilot, a repeated rate runs once.
  assert.deepEqual(sweep(rates, [held(50)], clock).next, { rate: 50, reason: 'second hold' });
});

test('a hold that cannot end before the deadline does not start, and the limit is then time', () =>
{
  assert.deepEqual(sweep([100, 200], [held(100)], { now: 6480001, deadline: 7200000, holdMs: 720000 }), { next: null, limit: 'time', lower_bound: null, lower_bound_reason: 'time' });
  assert.deepEqual(sweep([100, 200], [held(100)], { now: 6480000, deadline: 7200000, holdMs: 720000 }).next, { rate: 200, reason: 'sweep' });
  assert.deepEqual(sweep([100, 200], [held(100), notHeld(200)], { now: 7000000, deadline: 7200000, holdMs: 720000 }), { next: null, limit: 'database', lower_bound: null, lower_bound_reason: 'time' });
});

test('the report of a hold joins the counts, the measures, the verdict, the signals and the limit (RFC 0065)', () =>
{
  // 10 arrivals each second for 4 s, each committed 2 ms after its arrival. The lifecycle
  // finalizes each event 10 ms later, so the open work stays flat.
  const records = Array.from({ length: 40 }, (_, k) => ({ k, scheduled: k * 100, queued: false, sent: k * 100, done: k * 100 + 2, outcome: 'committed', finalized: k * 100 + 12 }));
  const base = { records, from: 0, to: 4000, rate: 10, criteria: { duration_seconds: 4, backlog_growth: 0.01, commit_p99_ms: 5, finalization_p99_ms: 50, errors: 0 },
    intervals: [calm], controls: [1], limits, generator: { cores: 0.1, quota: 1 }, database: { cores: 0.5, cpus: 2 }, lagLimit: 2 };
  const held = holdReport({ ...base, lifecycle: true, applies: Object.keys(base.criteria) });
  assert.equal(held.kind, 'open');
  assert.equal(held.result, 'held');
  assert.equal(held.limit, null);
  assert.equal(held.measures.backlog_growth, 0);
  assert.equal(held.measures.commit_p99_ms, 2);
  assert.equal(held.measures.finalization_p99_ms, 12);
  assert.deepEqual(held.flags, []);
  // The append form has no finalization; its open work is the admissions less the commits.
  const append = holdReport({ ...base, lifecycle: false, applies: ['duration_seconds', 'backlog_growth', 'commit_p99_ms', 'errors'] });
  assert.equal(append.result, 'held');
  assert.equal(append.measures.finalization_p99_ms, undefined);
  // Commits of 10 ms: the commit criterion fails. With no disturbance, the hold is not held,
  // and the database at 90 % of its CPUs is the limit.
  const slow = records.map(record => ({ ...record, done: record.scheduled + 10, finalized: record.scheduled + 20 }));
  const notHeld = holdReport({ ...base, records: slow, lifecycle: true, applies: Object.keys(base.criteria), database: { cores: 1.8, cpus: 2 } });
  assert.deepEqual([notHeld.result, notHeld.limit, notHeld.verdict.failed], ['not held', 'database', ['commit_p99_ms']]);
  // The same hold with a neighbor above S4 is not valid, with no limit.
  const disturbed = holdReport({ ...base, records: slow, lifecycle: true, applies: Object.keys(base.criteria), intervals: [{ ...calm, s4: { other: 0.2 } }] });
  assert.deepEqual([disturbed.result, disturbed.disturbed, disturbed.limit], ['not valid', true, null]);
  // A lifecycle that never finalizes: the open work grows by the rate, so growth is 1.
  const stuck = holdReport({ ...base, records: records.map(record => ({ ...record, finalized: undefined })), lifecycle: true, applies: Object.keys(base.criteria) });
  assert.equal(stuck.measures.backlog_growth, 1);
  assert.deepEqual(stuck.verdict.failed, ['backlog_growth', 'finalization_p99_ms']);
});
