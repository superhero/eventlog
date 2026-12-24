import test from 'node:test';
import assert from 'node:assert/strict';
import { MIN_FLUSH_SAMPLES, OWN_WRITE_SHARE, REFERENCE_LIMITS, SLOW_REQUEST_MS, TIMING_LOOP_NS, attributeCall, attributeWindow, comparisonProof, databaseDevice, diskChange, diskCounters, diskInSpan, otherRuns, referenceRefusal, runClass, runStatus, timingLoopNs, trust, withReceiptLabel, writesPer10s } from './latency-class.js';

// The rules T1 to T7 of RFC 0061 ("Rules of the trust in a latency result"), with synthetic
// input on each side of each limit (SOP 0021, step 7).

test('the limits are the values of the rules', () =>
{
  assert.deepEqual([SLOW_REQUEST_MS, OWN_WRITE_SHARE, MIN_FLUSH_SAMPLES, TIMING_LOOP_NS], [10, 0.5, 3, 100]);
  assert.deepEqual(REFERENCE_LIMITS, { neighbor_cpu_share: 0.05, package_throttles_per_minute: 5, other_writes_per_10s: { write_bytes: 31989760, write_ops: 920 } });
});

// A sample with one writer on the aggregate lock behind the holder, which has the given wait.
const sample = (at, wait = 'IO:WalSync', state = 'active') =>
{
  const [type, event] = wait ? wait.split(':') : [null, null];
  return { at_ms: at, read_ms: 2, backends: [
    { pid: 1, writer: 0, state: 'active', wait_event_type: 'Lock', wait_event: 'advisory', blocking_pids: [2] },
    { pid: 2, writer: 1, state, wait_event_type: type, wait_event: event, blocking_pids: [] },
  ] };
};
const samples = (count, wait) => Array.from({ length: count }, (_, index) => sample(30 + 10 * index, wait));
const read = (at, flushes, flushMs, writes = flushes, writeMs = 0) => ({ at_ms: at, writes, write_bytes: 0, write_ms: writeMs, flushes, flush_ms: flushMs });
const call = (ended = 200, error = null) => ({ writer: 0, submitted: 0, ended, error });
// 5 flushes in 200 ms that took 150 ms: 30 ms each.
const slow = [read(0, 100, 50), read(200, 105, 200)];

test('T4: a long event behind a slow flush is limited by the disk', () =>
{
  const result = attributeCall(call(), samples(5), slow, { end: 4000 });
  assert.equal(result.disk_limited, true, result.reasons.join('; '));
  assert.deepEqual([result.samples, result.flush_samples, result.mean_flush_ms, result.open_ms], [5, 5, 30, 200]);
  // The wait of another backend that flushes for it also counts, and the two time limits.
  assert.equal(attributeCall(call(), samples(5, 'LWLock:WALWrite'), slow, { end: 4000 }).disk_limited, true);
  assert.equal(attributeCall(call(200, '57014'), samples(5), slow, { end: 4000 }).disk_limited, true);
  assert.equal(attributeCall(call(200, '55P03'), samples(5), slow, { end: 4000 }).disk_limited, true);
});

test('T4: another cause is never limited by the disk', () =>
{
  const reasons = (...args) => attributeCall(...args, { end: 4000 }).reasons.join('; ');
  // An error that is not a time limit, also behind a slow flush.
  assert.match(reasons(call(200, '23505'), samples(5), slow), /23505 is not a time limit/);
  assert.match(reasons(call(200, 'Connection terminated'), samples(5), slow), /not a time limit/);
  // The holder runs on a CPU, waits for another lock, or waits for the client.
  assert.match(reasons(call(), samples(5, null), slow), /0 of 5 samples/);
  assert.match(reasons(call(), samples(5, 'Lock:transactionid'), slow), /0 of 5 samples/);
  assert.match(reasons(call(), Array.from({ length: 5 }, (_, index) => sample(30 + 10 * index, 'IO:WalSync', 'idle in transaction')), slow), /0 of 5 samples/);
  // More WAL from a change of the code: the samples show the flush, but each flush is fast.
  assert.match(reasons(call(), samples(5), [read(0, 0, 0), read(200, 600, 180)]), /device was not slow: 600 flushes took 180 ms/);
  // One slow flush does not explain a long time with no flush.
  assert.match(reasons(call(), samples(5), [read(0, 0, 0), read(200, 1, 20)]), /device was not slow: 1 flushes took 20 ms/);
});

test('T4: a slow write queue of other work also limits the call, but not the writes of the database', () =>
{
  // Window 95 of the local run of 2026-12-24: 394 writes took 18,854 ms, and 4 flushes 1 ms.
  const queue = [read(0, 0, 0), read(200, 4, 1, 394, 18854)];
  const attribute = (reads, ownShare) => attributeCall(call(), samples(5), reads, { end: 4000, ownShare });
  assert.deepEqual([attribute(queue, 0.05).disk_limited, attribute(queue, 0.05).by], [true, 'write']);
  assert.equal(attribute(queue, 0.499).disk_limited, true);
  assert.match(attribute(queue, 0.5).reasons.join(), /the database wrote 50 % of the bytes/);
  assert.match(attribute(queue, null).reasons.join(), /share of the database in the writes is not known/);
  assert.equal(attribute([read(0, 0, 0), read(200, 4, 1, 10, 100)], 0.05).disk_limited, false);
  assert.equal(attribute([read(0, 0, 0), read(200, 4, 1, 10, 101)], 0.05).disk_limited, true);
  assert.equal(attribute([read(0, 0, 0), read(200, 4, 1, 3, 99)], 0.05).disk_limited, false);
  // A slow flush needs no share.
  assert.deepEqual([attribute(slow, 1).disk_limited, attribute(slow, 1).by], [true, 'flush']);
});

test('T4: each limit, on each side', () =>
{
  const limited = (list, reads, ended = 200) => attributeCall(call(ended), list, reads, { end: 4000 }).disk_limited;
  assert.equal(limited(samples(2), slow), false);
  assert.equal(limited(samples(3), slow), true);
  // Half of the samples is not more than half.
  assert.equal(limited([...samples(2), sample(60, null), sample(70, null)], slow), false);
  assert.equal(limited([...samples(3), sample(60, null), sample(70, null)], slow), true);
  assert.equal(limited(samples(5), [read(0, 0, 0), read(200, 12, 120)]), false);
  assert.equal(limited(samples(5), [read(0, 0, 0), read(200, 12, 121)]), true);
  assert.equal(limited(samples(5), [read(0, 0, 0), read(200, 5, 99)]), false);
  assert.equal(limited(samples(5), [read(0, 0, 0), read(200, 5, 100)]), true);
});

test('T4: a value that is not known gives no attribution', () =>
{
  const limited = (list, reads) => attributeCall(call(), list, reads, { end: 4000 }).disk_limited;
  assert.equal(limited(samples(5), []), false);
  assert.equal(limited(samples(5), [read(0, 0, 0)]), false);
  assert.equal(limited(samples(5), [read(0, 5, 200), read(200, 5, 200)]), false);
  assert.equal(limited([], slow), false);
});

test('T4: only the open time counts, from the release of the fixture lock to the end of the call', () =>
{
  // The slow flush before the release is not in the open time.
  const reads = [read(0, 0, 0), read(250, 5, 250), read(400, 10, 251)];
  assert.equal(attributeCall(call(400), samples(40), reads, { end: 4000 }).disk_limited, true);
  assert.equal(attributeCall(call(400), samples(40), reads, { release: 250, end: 4000 }).disk_limited, false);
  // The read at the end of the call leaves out the fast flushes after the slow one.
  const after = [read(0, 0, 0), read(200, 1, 190), read(210, 60, 200)];
  assert.deepEqual(diskInSpan(after, 0, 200), { writes: 1, write_bytes: 0, write_ms: 0, flushes: 1, flush_ms: 190 });
  assert.equal(attributeCall(call(200), samples(5), after, { end: 4000 }).disk_limited, true);
  // A sample whose result came after the end does not count.
  assert.equal(attributeCall(call(200), [sample(30), sample(40), sample(199)], after, { end: 4000 }).samples, 2);
});

test('T5: a window fails for the disk only when each failed call is limited by the disk', () =>
{
  const failed = call(200, '57014');
  const options = { shared: true, end: 4000 };
  assert.deepEqual([attributeWindow([failed], samples(5), slow, options)].map(one => [one.disk_limited, one.failure_disk_limited]), [[true, true]]);
  const other = attributeWindow([failed, call(200, '23505')], samples(5), slow, options);
  assert.deepEqual([other.disk_limited, other.failure_disk_limited, other.events.length], [true, false, 2]);
  // An unfinished call is a failed call, and it counts to the end of the drain.
  const open = attributeWindow([call(null)], samples(5), slow, { shared: true, end: 200 });
  assert.deepEqual([open.failure_disk_limited, open.events[0].failed], [true, true]);
  // No failed call, and no long event.
  assert.equal(attributeWindow([call(200)], samples(5), slow, options).failure_disk_limited, null);
  assert.deepEqual(attributeWindow([call(100)], samples(5), slow, options), { disk_limited: false, failure_disk_limited: null, events: [] });
});

test('T5: a failure never passes, and only an attribution to the disk changes its name', () =>
{
  assert.deepEqual(runStatus({}), { status: 'complete', exit: 0 });
  assert.deepEqual(runStatus({ diskLimitedWindows: 1 }), { status: 'disk-limited', exit: 0 });
  assert.deepEqual(runStatus({ failure: { disk_limited: true }, problems: ['the run failed'] }), { status: 'disk-limited', exit: 1 });
  assert.deepEqual(runStatus({ failure: { disk_limited: false }, diskLimitedWindows: 3 }), { status: 'failed', exit: 1 });
  assert.deepEqual(runStatus({ failure: {} }), { status: 'failed', exit: 1 });
  assert.deepEqual(runStatus({ problems: ['a quota pause'], diskLimitedWindows: 1 }), { status: 'not valid', exit: 1 });
});

const reference = { status: 'complete', completed: true, problems: [], isolation: 'reserved', isolation_end: 'reserved', generator: { label: 'reserved', shared: [] }, neighbors: [], dirty: false,
  neighbor_cpu_share: 0.05, package_throttles_per_minute: 5, other_writes_per_10s: { write_bytes: 31989760, write_ops: 920 }, unmeasured_windows: 0 };

test('T1: each condition at its limit gives a reference, and one step above gives an upper bound', () =>
{
  assert.deepEqual(runClass(reference), { class: 'reference', reasons: [] });
  assert.equal(runClass({ ...reference, status: 'disk-limited' }).class, 'reference');
  assert.equal(runClass({ ...reference, receipt_label: 'alone' }).class, 'reference');
  for (const change of [{ problems: ['one'] }, { isolation: 'pinned' }, { isolation_end: 'pinned' }, { generator: { label: 'pinned', shared: [] } }, { generator: { label: 'reserved', shared: [4] } },
    { neighbors: [{ name: 'other', run: 'x' }] }, { dirty: true }, { neighbor_cpu_share: 0.0501 }, { package_throttles_per_minute: 5.01 }, { other_writes_per_10s: { write_bytes: 31989761, write_ops: 0 } },
    { other_writes_per_10s: { write_bytes: 0, write_ops: 921 } }, { unmeasured_windows: 1 }, { receipt_label: 'with neighbors' }])
  {
    const result = runClass({ ...reference, ...change });
    assert.deepEqual([result.class, result.reasons.length], ['upper bound', 1], JSON.stringify(change));
  }
});

test('T1: a value that is not known gives the weaker class', () =>
{
  for (const key of Object.keys(reference).filter(name => !['status', 'completed'].includes(name)))
  {
    for (const value of [null, undefined]) assert.equal(runClass({ ...reference, [key]: value }).class, 'upper bound', `${key}: ${value}`);
  }
  assert.equal(runClass({ ...reference, neighbor_cpu_share: NaN }).class, 'upper bound');
  assert.equal(runClass({ ...reference, receipt_label: null }).class, 'upper bound');
});

test('T1: a run that did not complete has no class, also when the disk explains it', () =>
{
  assert.equal(runClass({ ...reference, status: 'disk-limited', completed: false }).class, 'none');
  assert.equal(runClass({ ...reference, status: 'failed', completed: false }).class, 'none');
  assert.equal(runClass({}).class, 'none');
});

test('T1: the label of the receipt only makes the class weaker', () =>
{
  const block = trust(reference);
  assert.equal(withReceiptLabel(block, 'alone').class, 'reference');
  assert.equal(withReceiptLabel(block, 'with neighbors').class, 'upper bound');
  assert.equal(withReceiptLabel(block, undefined).class, 'upper bound');
  assert.equal(withReceiptLabel(trust({ ...reference, neighbors: [{ name: 'other', run: 'x' }] }), 'alone').class, 'upper bound');
  // The evidence survives the JSON of the report.
  assert.equal(withReceiptLabel(JSON.parse(JSON.stringify(block)), 'alone').class, 'reference');
});

test('T7: a reference refuses the start with each reason that is known then', () =>
{
  assert.deepEqual(referenceRefusal(reference), []);
  assert.match(referenceRefusal({ ...reference, neighbors: [{ name: 'bench-a', run: 'x' }] }).join(), /other QA containers: bench-a/);
  assert.equal(referenceRefusal({}).length, 5);
});

test('T6: only two references give a proof', () =>
{
  assert.deepEqual(comparisonProof('reference', 'reference'), { proof: true, reasons: [] });
  assert.deepEqual(comparisonProof('reference', 'upper bound'), { proof: false, reasons: ['the baseline has the class "upper bound"'] });
  assert.deepEqual(comparisonProof('upper bound', null), { proof: false, reasons: ['this run has the class "upper bound"', 'the baseline has no class'] });
});

test('the other runs are the containers with another run label', () =>
{
  const records = [{ name: 'db', run: 'a' }, { name: 'runner', run: 'a' }, { name: 'other', run: 'b' }, { name: 'empty', run: '' }];
  assert.deepEqual(otherRuns(records, 'a').map(one => one.name), ['other', 'empty']);
});

test('T2: the counters of the device of the database', () =>
{
  assert.equal(databaseDevice('253:0 rbytes=1 wbytes=2 rios=1 wios=1 dbytes=0 dios=0\n259:0 rbytes=0 wbytes=900 rios=0 wios=4 dbytes=0 dios=0'), '259:0');
  assert.equal(databaseDevice(''), null);
  assert.equal(databaseDevice(null), null);
  const line = ' 259       0 nvme0n1 440261568 570246 35070170427 64338724 112282595 36023515 18601352770 753841161 0 35382014 827748275 416528 0 2495075064 184655 34860092 9383733';
  const text = ` 259       1 nvme0n1p1 416 7762 12361 178 12 0 10 0 0 74 211 40 0 14017152 32 0 0\n${line}`;
  assert.deepEqual(diskCounters(text, '259:0'), { writes: 112282595, write_bytes: 18601352770 * 512, write_ms: 753841161, flushes: 34860092, flush_ms: 9383733 });
  assert.equal(diskCounters(text, '8:0'), null);
  assert.equal(diskCounters(text, null), null);
  assert.equal(diskCounters(line.split(' ').slice(0, -2).join(' '), '259:0'), null);
  // A counter that went down gives no change.
  assert.equal(diskChange(read(0, 5, 5), read(1, 4, 6)), null);
  assert.equal(diskChange(null, read(1, 4, 6)), null);
});

test('T3: the time of a clock read, and the writes for each 10 s', () =>
{
  assert.equal(timingLoopNs('Testing timing overhead for 1 second.\nPer loop time including overhead: 26.25 ns\n'), 26.25);
  assert.equal(timingLoopNs('Average loop time including overhead: 17.5 ns'), 17.5);
  assert.equal(timingLoopNs('no time'), null);
  assert.deepEqual(writesPer10s({ ms: 5000, s3: { write_bytes: 10, write_ops: 2 } }), { write_bytes: 20, write_ops: 4 });
  assert.equal(writesPer10s({ ms: 5000, s3: null }), null);
  assert.equal(writesPer10s(null), null);
});
