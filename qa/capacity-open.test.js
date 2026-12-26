import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LAG_FLOOR_MS, MIN_CONTROLS, S4_LIMIT, arrivalTime, controlLimits, disturbance, dueArrivals, generatorFlags, holdCounts, holdReport, holdLatency, holdMeasures, holdResult, lagLimit, limitOf, openLoop, openWork, outcomeOf, queueSize, quiet, pilotSignalLimits, slope, summary, sweep, verdict, wholePercentUp, DRAIN_MS, SETUP_MS, controlRatios, controlResult, controlSeconds, fourRates, holdBudgetMs, holdTimes, isPilot, openRefusals, reservationFacts, runLoop, runSweep, sampleTimes, stepCounts } from './capacity-open.js';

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
  assert.deepEqual(counts, { offered: 9, admitted: 7, dropped: 2, committed: 1, rejected: 2, failed: 1, not_finalized: 0, not_sent: 1, in_flight: 2 });
  assert.equal(counts.offered, counts.admitted + counts.dropped);
  assert.equal(counts.admitted, counts.committed + counts.rejected + counts.failed + counts.not_sent + counts.in_flight);
  assert.deepEqual(holdCounts(loop.records, 2, 5), { offered: 3, admitted: 2, dropped: 1, committed: 0, rejected: 1, failed: 1, not_finalized: 0, not_sent: 0, in_flight: 0 });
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
  assert.deepEqual(holdCounts(loop.records, 0, 10), { offered: 4, admitted: 4, dropped: 0, committed: 1, rejected: 0, failed: 0, not_finalized: 0, not_sent: 2, in_flight: 1 });
  loop.abandon();
  sent[1](null);
  const counts = holdCounts(loop.records, 0, 10);
  assert.deepEqual(counts, { offered: 4, admitted: 4, dropped: 0, committed: 1, rejected: 0, failed: 3, not_finalized: 0, not_sent: 0, in_flight: 0 });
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
  const counts = { offered: 1000, admitted: 990, dropped: 10, committed: 985, rejected: 3, failed: 2, not_finalized: 0, not_sent: 0, in_flight: 0 };
  const latency = { from_arrival: { p99_ms: 12 }, to_finalization: { p99_ms: 40 } };
  assert.deepEqual(holdMeasures({ counts, latency, growth: 0.001, heldSeconds: 600 }), { duration_seconds: 600, backlog_growth: 0.001, commit_p99_ms: 12, finalization_p99_ms: 40, errors: 0.015 });
  assert.equal(holdMeasures({ counts, latency: { from_arrival: { p99_ms: 12 } }, growth: 0, heldSeconds: 1 }).finalization_p99_ms, undefined);
  assert.equal(holdMeasures({ counts: { ...counts, offered: 0 }, latency, growth: 0, heldSeconds: 1 }).errors, null);
});

const limits = { s1: { '4,12': 0.03, '5,13': 0.03 }, s2: 0.02, s3: { write_bytes: 1000, write_ops: 10 }, s4: S4_LIMIT };
const calm = { s1: { '4,12': 0.03, '5,13': 0.01 }, s3: { write_bytes: 1000, write_ops: 10 }, s4: { other: 0.049 } };

test('each signal is not disturbed at its limit and disturbed above it', () =>
{
  const still = disturbance([calm], [1.02, 0.98], limits);
  assert.equal(still.disturbed, false);
  assert.deepEqual(still.reasons, []);
  const cases = [
    ['s1 4,12', [{ ...calm, s1: { '4,12': 0.0301 } }], [1]],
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
  assert.equal(records.signals['s1 4,12'].measure, 0.5);
});

test('a signal that is not known is not quiet, and a failed hold with it is not valid (RFC 0065)', () =>
{
  const cases = [
    ['s1 4,12', [{ ...calm, s1: { '4,12': null } }], [1]],
    ['s1 5,13', [{ s3: calm.s3, s4: calm.s4 }], [1]],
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
  // One S1 limit for each CPU pair: the noise of S1 depends on the CPU time of the pair.
  assert.deepEqual(pilotSignalLimits(intervals), { s1: { '4,12': 0.02, '5,13': 0.03 }, s3: { write_bytes: 10000, write_ops: 6 }, s4: S4_LIMIT });
  assert.deepEqual(pilotSignalLimits(intervals.slice(2)), { s1: null, s3: null, s4: S4_LIMIT });
  // Quiet zeros give the floors, not 0.
  assert.deepEqual(pilotSignalLimits([{ s1: { '4,12': 0 }, s3: { write_bytes: 0, write_ops: 0 }, s4: {} }]), { s1: { '4,12': 0.01 }, s3: { write_bytes: 4096, write_ops: 1 }, s4: S4_LIMIT });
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
  assert.equal(limitOf({ databaseCores: 1.79, databaseCpus: 2, failed: ['errors'], dropped: 1 }), 'connections or storage');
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
  // The span of a full hold from a clock with a binary fraction (RFC 0065, early stall test).
  const start = 827252.731173, short = (start + 4000 - start) / 1000 - 1e-13;
  const shifted = (from, to) => holdReport({ ...base, records: records.map(record => ({ ...record, scheduled: record.scheduled + from, sent: record.sent + from, done: record.done + from, finalized: record.finalized + from })), from, to, lifecycle: true, applies: ['duration_seconds'] });
  assert.ok(short < 4);
  assert.equal(shifted(0, short * 1000).result, 'held', 'an error of the binary fraction does not fail the duration');
  assert.equal(shifted(0, 3999.999).result, 'not held', 'a hold that is 1 microsecond too short fails');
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
  // A lifecycle that never finalizes: the open work grows by the rate, so growth is 1, and each
  // event that is not finalized after the drain is failed.
  const stuck = holdReport({ ...base, records: records.map(record => ({ ...record, finalized: undefined })), lifecycle: true, applies: Object.keys(base.criteria) });
  assert.equal(stuck.measures.backlog_growth, 1);
  assert.deepEqual(stuck.verdict.failed, ['backlog_growth', 'finalization_p99_ms', 'errors']);
});

test('a run with no criterion value is a pilot, and one value ends the pilot', () =>
{
  assert.equal(isPilot({ duration_seconds: null, errors: null }), true);
  assert.equal(isPilot({ duration_seconds: null, errors: 0.01 }), false);
});

test('the times of a hold come from the server settings, unless WARM and HOLD give them', () =>
{
  const settings = { autovacuum_naptime: 60, checkpoint_timeout: 300 };
  assert.deepEqual(holdTimes({ settings }), { warm_seconds: 60, hold_seconds: 600, warm_source: 'autovacuum_naptime', hold_source: '2 x checkpoint_timeout' });
  assert.deepEqual(holdTimes({ warmSeconds: 2, holdSeconds: 5, settings }), { warm_seconds: 2, hold_seconds: 5, warm_source: 'WARM', hold_source: 'HOLD' });
  // A warm-up of 0 is valid; a setting that is not known and not given stops the run.
  assert.equal(holdTimes({ warmSeconds: 0, settings }).warm_seconds, 0);
  assert.throws(() => holdTimes({ settings: { autovacuum_naptime: 60 } }), /not known: warm-up 60, held span null/);
  // The budget: the setup, the warm-up and the held span, the drain, and each control two times.
  assert.equal(controlSeconds('closed'), 15);
  assert.equal(controlSeconds(250), 30);
  assert.equal(holdBudgetMs({ warm_seconds: 60, hold_seconds: 600 }), SETUP_MS + 660000 + DRAIN_MS);
  assert.equal(holdBudgetMs({ warm_seconds: 60, hold_seconds: 600 }, [250, 'closed']), SETUP_MS + 660000 + DRAIN_MS + 2 * (SETUP_MS + 30000 + DRAIN_MS + SETUP_MS + 15000 + DRAIN_MS));
});

test('the signals are sampled each 10 s of the held span, and a short last interval is not', () =>
{
  assert.deepEqual(sampleTimes(1000, 31000), [1000, 11000, 21000, 31000]);
  // A remainder of 1 s is an interval; one of 999 ms is not.
  assert.deepEqual(sampleTimes(0, 21000), [0, 10000, 20000, 21000]);
  assert.deepEqual(sampleTimes(0, 20999), [0, 10000, 20000]);
  // A span below one step is one interval, if it is long enough.
  assert.deepEqual(sampleTimes(0, 5000), [0, 5000]);
  assert.deepEqual(sampleTimes(0, 500), [0]);
});

test('a control gives the database CPU time for each event, and a ratio only with a reference', () =>
{
  const before = { type: 'closed', when: 'before', usecBefore: 1000, usecAfter: 51000, events: 100, quiet: true };
  assert.deepEqual(controlResult(before), { type: 'closed', when: 'before', events: 100, cpu_per_event: 500, ratio: null, quiet: true });
  assert.equal(controlResult({ ...before, reference: 400 }).ratio, 1.25);
  // No event, or a counter that went down (a new cgroup), gives no measure.
  assert.equal(controlResult({ ...before, events: 0, reference: 400 }).cpu_per_event, null);
  assert.equal(controlResult({ ...before, usecAfter: 500, reference: 400 }).ratio, null);
  // Only the controls of the reference type count; a control with no ratio is NaN, so S2 is unknown.
  const controls = [{ type: 'closed', ratio: 1.01 }, { type: 250, ratio: 0.5 }, { type: 'closed', ratio: null }];
  assert.deepEqual(controlRatios(controls, { type: 'closed', cpu_per_event: 400 }), [1.01, NaN]);
  assert.deepEqual(controlRatios(controls, { type: null, cpu_per_event: null }), []);
  const ratios = controlRatios(controls, { type: 'closed', cpu_per_event: 400 });
  assert.deepEqual(disturbance([calm], ratios, { ...limits, s2: 0.02 }).unknown, ['s2']);
});

test('the four rates of a hold count each stage in the held span only', () =>
{
  // Commits at 999 and 3000 are outside [1000, 3000); three commits are in it.
  const records = [999, 1000, 2000, 2999, 3000].map(done => ({ outcome: 'committed', done })).concat([{ outcome: 'failed', done: 1500 }]);
  const log = { assignments: 6, finalizations: 4 };
  assert.deepEqual(fourRates({ records, from: 1000, to: 3000, log, notices: [999, 1000, 2999, 3000] }), { commits: 1.5, assignments: 3, notifications: 1, finalizations: 2 });
  // A count of the log that is not known gives a null rate, not a failed hold.
  assert.deepEqual(fourRates({ records, from: 1000, to: 3000, log: { assignments: null, finalizations: null }, notices: [1000] }), { commits: 1.5, assignments: null, notifications: 0.5, finalizations: null });
  // An append workload has no consumer group, so only the commits.
  assert.deepEqual(fourRates({ records, from: 1000, to: 3000 }), { commits: 1.5, assignments: null, notifications: null, finalizations: null });
});

// The driver of runLoop with a given clock: wait(ms) moves the clock, and completes each send
// latency ms after it. A send on a connection in hang never completes.
function fakeRun({ rate, writers, latency, hang = [] })
{
  const clock = { now: 0 };
  const open = [];
  const loop = openLoop({ rate, writers, t0: 0, clock: () => clock.now, send: (connection, record, done) => open.push({ connection, record, done }) });
  const wait = async ms =>
  {
    for (let step = 0; step < ms; step++)
    {
      clock.now++;
      for (const item of open.filter(({ connection, record }) => !hang.includes(connection) && record.sent + latency <= clock.now)) item.done(null);
      open.splice(0, open.length, ...open.filter(({ record }) => record.done === null && record.outcome === null));
    }
  };
  return { clock, loop, wait };
}

test('runLoop ticks to the stop, drains the open work, and fails each arrival that the drain did not finish', async () =>
{
  const { clock, loop, wait } = fakeRun({ rate: 100, writers: 2, latency: 3 });
  const done = await runLoop(loop, { clock: () => clock.now, wait, stopAt: 1000, drainMs: 50 });
  // Arrivals 0 to 99 are before the stop; each commits.
  assert.equal(loop.records.length, 100, `records ${loop.records.length}`);
  assert.equal(holdCounts(loop.records, 0, 1000).committed, 100);
  assert.deepEqual(done.abandoned, 0);
  assert.ok(done.drain_ms <= 5, `drain ${done.drain_ms} ms`);
  // A connection that hangs: its operation and the queue behind it fail at the drain limit.
  const hung = fakeRun({ rate: 100, writers: 1, latency: 3, hang: [0] });
  const end = await runLoop(hung.loop, { clock: () => hung.clock.now, wait: hung.wait, stopAt: 1000, drainMs: 50 });
  const counts = holdCounts(hung.loop.records, 0, 1000);
  assert.ok(end.drain_ms >= 50 && end.drain_ms < 60, `drain ${end.drain_ms} ms`);
  assert.equal(counts.not_sent + counts.in_flight, 0);
  assert.equal(counts.failed, end.abandoned);
  assert.equal(counts.offered, counts.dropped + counts.failed, JSON.stringify(counts));
  // settled() keeps the drain open, for example until each finalization.
  const slow = fakeRun({ rate: 100, writers: 2, latency: 3 });
  let finalizedAt = 1030;
  const settled = await runLoop(slow.loop, { clock: () => slow.clock.now, wait: slow.wait, stopAt: 1000, drainMs: 50, settled: () => slow.clock.now >= finalizedAt });
  assert.ok(settled.drain_ms >= 30 && settled.drain_ms < 40, `drain ${settled.drain_ms} ms`);
  finalizedAt = Infinity;
  const never = fakeRun({ rate: 100, writers: 2, latency: 3 });
  assert.ok((await runLoop(never.loop, { clock: () => never.clock.now, wait: never.wait, stopAt: 1000, drainMs: 50, settled: () => false })).drain_ms >= 50);
});

// openSettled in qa/capacity.js makes its list of open events at its first call, so it is correct
// only when runLoop asks it with no arrival in flight or in the queue: then no commit comes later.
test('runLoop asks settled() only with no arrival in flight or in the queue', async () =>
{
  const run = fakeRun({ rate: 100, writers: 2, latency: 3 });
  const states = [];
  await runLoop(run.loop, { clock: () => run.clock.now, wait: run.wait, stopAt: 1000, drainMs: 50, settled: () =>
  {
    states.push([run.loop.inFlight(), run.loop.waiting()]);
    return states.length > 3;
  } });
  assert.ok(states.length > 0, 'settled() is asked');
  assert.ok(states.every(([inFlight, waiting]) => !inFlight && !waiting), JSON.stringify(states));
});

test('a cancel in wait stops runLoop with the error', async () =>
{
  const { clock, loop } = fakeRun({ rate: 100, writers: 2, latency: 3 });
  const wait = async ms =>
  {
    clock.now += ms;
    if (clock.now >= 10) throw new Error('capacity run canceled');
  };
  await assert.rejects(runLoop(loop, { clock: () => clock.now, wait, stopAt: 1000 }), /canceled/);
});

test('runSweep runs one hold for each step of sweep, and returns the end of the sweep', async () =>
{
  const clock = { now: 0 };
  const run = results => async next =>
  {
    clock.now += 100;
    const result = results[next.rate];
    return { result, limit: result === 'not held' ? 'database' : null };
  };
  // 100 and 200 are held, 300 is not: the sweep stops, and 200 is held a second time.
  clock.now = 0;
  const swept = await runSweep({ rates: [300, 100, 200], pilot: false, deadline: 10000, holdMs: 100, clock: () => clock.now, hold: run({ 100: 'held', 200: 'held', 300: 'not held' }) });
  assert.deepEqual(swept.holds.map(({ rate, reason }) => [rate, reason]), [[100, 'sweep'], [200, 'sweep'], [300, 'sweep'], [200, 'second hold']]);
  assert.deepEqual([swept.limit, swept.lower_bound, swept.lower_bound_reason], ['database', 200, null]);
  // A pilot runs each rate in the given order, repeated rates too, with no stop.
  clock.now = 0;
  const pilot = await runSweep({ rates: [50, 50, 120], pilot: true, deadline: 10000, holdMs: 100, clock: () => clock.now, hold: run({ 50: 'held', 120: 'not held' }) });
  assert.deepEqual(pilot.holds.map(({ rate }) => rate), [50, 50, 120]);
  assert.deepEqual([pilot.limit, pilot.lower_bound], ['pilot', null]);
  // The deadline: the second hold does not fit, so the limit is time.
  clock.now = 0;
  const late = await runSweep({ rates: [100, 200], pilot: false, deadline: 250, holdMs: 100, clock: () => clock.now, hold: run({ 100: 'held', 200: 'held' }) });
  assert.deepEqual(late.holds.map(({ rate }) => rate), [100, 200]);
  assert.deepEqual([late.limit, late.lower_bound, late.lower_bound_reason], ['not reached', null, 'time']);
});

test('a committed event that is not finalized after the drain is failed in a lifecycle workload (RFC 0065)', () =>
{
  const records = [
    { scheduled: 0, outcome: 'committed', sent: 0, done: 1, finalized: 5 },
    { scheduled: 1, outcome: 'committed', sent: 1, done: 2, finalized: undefined },
    { scheduled: 2, outcome: 'rejected', sent: 2, done: 3 },
  ];
  assert.deepEqual(holdCounts(records, 0, 10, true), { offered: 3, admitted: 3, dropped: 0, committed: 1, rejected: 1, failed: 1, not_finalized: 1, not_sent: 0, in_flight: 0 });
  assert.deepEqual(holdCounts(records, 0, 10), { offered: 3, admitted: 3, dropped: 0, committed: 2, rejected: 1, failed: 0, not_finalized: 0, not_sent: 0, in_flight: 0 });
  // The commit rate stays the count of the commits.
  assert.equal(fourRates({ records, from: 0, to: 1000 }).commits, 2);
  const report = holdReport({ records, from: 0, to: 1000, rate: 3, lifecycle: true, criteria: { errors: null }, applies: ['errors'], limits: { s1: null, s2: null, s3: null, s4: null } });
  assert.equal(report.measures.errors, 2 / 3);
});

test('a hold with log_count_differs is not valid whatever its verdict', () =>
{
  const records = [{ scheduled: 0, outcome: 'committed', sent: 0, done: 1 }];
  const base = { records, from: 0, to: 1000, rate: 1, lifecycle: false, criteria: { errors: null }, applies: ['errors'], limits: { s1: null, s2: null, s3: null, s4: null } };
  assert.equal(holdReport(base).result, 'recorded', 'a pilot has no verdict');
  const invalid = holdReport({ ...base, invalid: ['log_count_differs'] });
  assert.equal(invalid.result, 'not valid');
  assert.equal(invalid.limit, null);
  assert.deepEqual(invalid.invalid, ['log_count_differs']);
});

test('a pilot hold only records, with the limit that its measures show (item 22)', () =>
{
  const records = [{ k: 0, scheduled: 0, sent: 0, done: 5, outcome: 'committed' }, { k: 1, scheduled: 100, sent: null, done: null, outcome: 'dropped' }];
  const limits = { s1: null, s2: null, s3: null, s4: null };
  const base = { records: records.slice(0, 1), from: 0, to: 1000, rate: 1, lifecycle: false, criteria: { errors: null }, applies: ['errors'], limits };
  const result = changes => (({ result, limit }) => ({ result, limit }))(holdReport({ ...base, ...changes }));
  assert.deepEqual(result({ database: { cores: 1, cpus: 6 } }), { result: 'recorded', limit: null });
  assert.deepEqual(result({ database: { cores: 5.4, cpus: 6 } }), { result: 'recorded', limit: 'database' });
  assert.deepEqual(result({ records, database: { cores: 3, cpus: 6 } }), { result: 'recorded', limit: 'connections or storage' });
  assert.deepEqual(result({ generator: { cores: 0.95 }, database: { cores: 5.4, cpus: 6 } }), { result: 'recorded', limit: 'generator' });
  // A criterion with a value gives a verdict.
  assert.equal(result({ criteria: { errors: 0 } }).result, 'held');
});

test('a signal with a limit and no value is not known; an empty S4 record is 0', () =>
{
  const limits = { s1: { '4,12': 0.03, '5,13': 0.03 }, s2: 0.02, s3: { write_bytes: 1000, write_ops: 10 }, s4: S4_LIMIT };
  assert.deepEqual(disturbance([], [], limits).unknown, ['s1 4,12', 's1 5,13', 's2', 's3_bytes', 's3_ops', 's4']);
  assert.deepEqual(disturbance([], [], { s1: null, s2: null, s3: null, s4: null }).unknown, []);
  const alone = disturbance([{ s1: { '4,12': 0, '5,13': 0 }, s3: { write_bytes: 0, write_ops: 0 }, s4: {} }], [1], limits);
  assert.deepEqual(alone.unknown, []);
  assert.equal(alone.signals.s4.measure, 0);
  assert.ok(disturbance([{ s1: { '4,12': 0 }, s3: null, s4: null }], [1], limits).unknown.includes('s4'));
  assert.equal(quiet({ s4: null }), false);
});

test('the counts of each step of 10 s start at the warm-up', () =>
{
  assert.deepEqual(stepCounts([0, 9999, 10000, 25000, 25001, undefined, -1, 25002], 0, 25002), [{ from_ms: 0, ms: 10000, count: 2 }, { from_ms: 10000, ms: 10000, count: 1 }, { from_ms: 20000, ms: 5002, count: 2 }]);
  assert.deepEqual(stepCounts([], 5, 5), []);
});

test('an S2 limit needs a control of the reference type (RFC 0065)', () =>
{
  const limits = { s1: null, s2: 0.02, s3: null, s4: S4_LIMIT };
  assert.equal(openRefusals({ limits, reference: { type: 'closed' }, control: [250] }).length, 1);
  assert.deepEqual(openRefusals({ limits, reference: { type: 'closed' }, control: [250, 'closed'] }), []);
  assert.deepEqual(openRefusals({ limits: { ...limits, s2: null }, reference: { type: null }, control: [] }), []);
});

test('a run whose CPU lists or profile do not match the committed limits is refused (item 22)', () =>
{
  const limits = { s1: { '4,12': 0.17, '5,13': 0.98 }, s2: 0.07, s3: { write_bytes: 1, write_ops: 1 }, s4: 0.05 };
  const reference = { type: 101, profile: { logical_cpus: 2, cpu_quota: null, memory_gib: 1 } };
  const run = { cpuset: '4,12', generator: '5,13', cpu: null, memoryGiB: 1, cgroupParent: 'bench.slice' };
  const refusals = changes => openRefusals({ limits, reference, control: [101], run: { ...run, ...changes } });
  // The run of the pilot profile.
  assert.deepEqual(refusals({}), []);
  // S1: a pair with no limit, for the database and for the generator.
  assert.deepEqual(refusals({ cpuset: '6,14' }), ['S1 has no limit for the CPU pair 6,14: the limits are for 4,12 and 5,13']);
  assert.match(refusals({ generator: '7,15' }).join(), /S1 has no limit for the CPU pair 7,15/u);
  // S2: another profile of the database.
  assert.match(refusals({ cpuset: '4-5,12-13' }).join(), /S2 has a reference of 2 logical CPUs, the CPU quota none and 1 GiB, but the database has 4, the CPU quota none and 1 GiB/u);
  assert.match(refusals({ memoryGiB: 4 }).join(), /but the database has 2, the CPU quota none and 4 GiB/u);
  assert.match(refusals({ cpu: 1 }).join(), /the CPU quota 1 and 1 GiB/u);
  // S3 and S4: no slice.
  assert.deepEqual(refusals({ cgroupParent: null }), ['S3 and S4 have a limit, but the database has no slice (CGROUP_PARENT), so they are not known']);
  // Limits that only record refuse nothing.
  assert.deepEqual(openRefusals({ limits: { s1: null, s2: null, s3: null, s4: null }, reference, control: [], run: { cpuset: null, generator: null, cpu: 0.5, memoryGiB: 1, cgroupParent: null } }), []);
});

test('one S1 limit for each CPU pair: a pair is judged by its own limit', () =>
{
  const limits = { s1: { '4,12': 0.02, '5,13': 0.5 }, s2: null, s3: null, s4: null };
  const interval = { s1: { '4,12': 0.01, '5,13': 0.4 }, s3: { write_bytes: 0, write_ops: 0 }, s4: {} };
  assert.equal(disturbance([interval], [], limits).disturbed, false);
  const result = disturbance([{ ...interval, s1: { '4,12': 0.03, '5,13': 0.4 } }], [], limits);
  assert.deepEqual(result.reasons, ['s1 4,12 is 0.03, above the limit of 0.02']);
});

test('a measured run needs CPUSET and a reserved generator; a pilot only flags (RFC 0065)', () =>
{
  const start = { cpus: '5,13', label: 'reserved' };
  assert.deepEqual(reservationFacts({ pilot: false, cpuset: '4,12', start }), { refusals: [], flags: [] });
  assert.deepEqual(reservationFacts({ pilot: false, cpuset: null, start: { ...start, label: 'pinned' } }).refusals, ['no_cpuset', 'generator_not_reserved']);
  assert.deepEqual(reservationFacts({ pilot: true, cpuset: null, start }), { refusals: [], flags: ['no_cpuset'] });
  assert.deepEqual(reservationFacts({ pilot: false, cpuset: '4,12', start, end: { cpus: '5', label: 'reserved' } }).refusals, ['generator_list_changed']);
});

test('the open work of an append workload ends at the end of each admitted arrival', () =>
{
  // Each second, one arrival is rejected 2 ms after it: the open work does not grow. Before, only
  // a commit ended an arrival, so the open work was 1, 2, 3, 3.
  const records = Array.from({ length: 4 }, (_, k) => ({ k, scheduled: k * 1000, queued: false, sent: k * 1000, done: k * 1000 + 2, outcome: 'rejected' }));
  const report = holdReport({ records, from: 0, to: 4000, rate: 1, lifecycle: false, criteria: { backlog_growth: null }, applies: ['backlog_growth'], limits: { s1: null, s2: null, s3: null, s4: null } });
  assert.deepEqual(report.open_work.map(({ open }) => open), [1, 1, 1, 0]);
});
