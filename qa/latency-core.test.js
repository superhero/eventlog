import test from 'node:test';
import assert from 'node:assert/strict';
import { HELD_LATE_MS, LATE_MS, LONG_MS, MAX_SAMPLES, PASS_MARGIN_MS, SAMPLE_INTERVAL_MS, blockerOf, callsFromRaw, checkpointTest, checkpointWindow, diskQuestion, firstCallsTime, fpiTimeTest, lateAt, lateCalls, longCall, longEvents, passedCalls, searchResult, serverEvents, walChanges, walMarks, windowClass } from './latency-core.js';

// The rules of the cause search of item 17 (RFC 0061, "Rules of the cause search"), with
// synthetic input on each side of each limit (SOP 0021, step 7).

const call = (writer, submitted, ended, error = null) => ({ writer, submitted, ended, error });
// The timeline of measurement 162 of 2026-12-16 (RFC 0061, "Timeline of the latency failure",
// corrected on 2026-12-23): 4 writers on one shared aggregate, the fixture lock released at
// 250.9 ms, and the first call of writer 0 canceled at about 1000.6 ms after a lock timeout and
// a retry at the end of the queue. The start barrier sends the first calls within microseconds.
const release = 250.9;
const timeline = [
  call(0, 0, 1000.6, '57014'), call(0, 1000.6, 1282.6), call(0, 1282.6, 1299.1),
  call(3, 0.003, 437.3), call(3, 437.3, 1001.5), call(3, 1001.5, 1288.9),
  call(2, 0.002, 657.2), call(2, 657.2, 1126.0), call(2, 1126.0, 1292.7),
  call(1, 0.001, 846.8), call(1, 846.8, 1208.3), call(1, 1208.3, 1296.5),
];
const options = { shared: true, release, end: 4000 };

test('the limits are the values of the rules', () =>
{
  assert.deepEqual([LATE_MS, HELD_LATE_MS, LONG_MS, PASS_MARGIN_MS, SAMPLE_INTERVAL_MS, MAX_SAMPLES], [20, 100, 100, 1, 10, 100]);
});

test('a call is late after 20 ms, and a call that started before the release 100 ms after it', () =>
{
  assert.equal(lateAt(call(0, 5, null), 25), false);
  assert.equal(lateAt(call(0, 5, null), 25.01), true);
  // Before the release: the time counts from the release.
  assert.equal(lateAt(call(0, 0, null), 350, 250), false);
  assert.equal(lateAt(call(0, 0, null), 350.01, 250), true);
  // After the release: the limit of 20 ms from the start of the call.
  assert.equal(lateAt(call(0, 260, null), 280, 250), false);
  assert.equal(lateAt(call(0, 260, null), 280.01, 250), true);
  // An unfinished call counts to the end that is given.
  assert.deepEqual(lateCalls([call(0, 0, 20), call(1, 0, null)], { end: 21 }), [call(1, 0, null)]);
});

test('a long event is a failed call or a call open for more than 100 ms', () =>
{
  assert.equal(longCall(call(0, 0, 100)), false);
  assert.equal(longCall(call(0, 0, 100.01)), true);
  assert.equal(longCall(call(0, 0, 1, '57014')), true);
  assert.equal(longCall(call(0, 0, 350, null), { release: 250 }), false);
  assert.equal(longCall(call(0, 0, 350.01, null), { release: 250 }), true);
  assert.equal(longCall(call(0, 0, null), { end: 100.01 }), true);
});

test('the timeline of 2026-12-16 passes no call: the queue moved in order', () =>
{
  assert.deepEqual(passedCalls(timeline, options), []);
  assert.equal(windowClass(timeline, [], options), 'none');
});

test('the canceled call in second place, as in the first record, is passed three times', () =>
{
  // The placement of 388e2f3: the second call of writer 0, from 282.0 to 1282.6 ms.
  const second = [call(0, 0, 282.0), call(0, 282.0, 1282.6, '57014'), call(0, 1282.6, 1299.1), ...timeline.filter(one => one.writer !== 0)];
  const passed = passedCalls(second, options);
  assert.equal(passed.length, 1, JSON.stringify(passed));
  assert.deepEqual(passed[0], { ...call(0, 282.0, 1282.6, '57014'), passed_by: 3 });
  assert.equal(windowClass(second, [], options), 'passed');
  // With no canceled call, no call is passed, and the start barrier passes none.
  assert.deepEqual(passedCalls(second.filter(one => one.error === null), options), []);
});

test('a passer starts more than 1 ms later, ends first, and is another writer of a shared aggregate', () =>
{
  const late = call(0, 0, 50);
  assert.equal(passedCalls([late, call(1, 1, 10)], { shared: true }).length, 0);
  assert.equal(passedCalls([late, call(1, 1.01, 10)], { shared: true }).length, 1);
  // It ends at the same time: not first.
  assert.equal(passedCalls([late, call(1, 2, 50)], { shared: true }).length, 0);
  assert.equal(passedCalls([late, call(0, 2, 10)], { shared: true }).length, 0);
  assert.equal(passedCalls([late, call(1, 2, 10)], { shared: false }).length, 0);
  // A call that is not late is not passed.
  assert.equal(passedCalls([call(0, 0, 20), call(1, 2, 10)], { shared: true }).length, 0);
  // An open call counts to the end.
  assert.equal(passedCalls([call(0, 0, null), call(1, 2, 10)], { shared: true, end: 30 }).length, 1);
});

const backend = (pid, writer, wait = null, blocking = [], state = 'active') => ({ pid, writer, state, wait_event_type: wait?.split(':')[0] ?? null, wait_event: wait?.split(':')[1] ?? null, blocking_pids: blocking });

test('the class is the most frequent wait event of the active writers that wait for no lock', () =>
{
  const samples = [
    { at_ms: 30, backends: [backend(10, 0, 'LWLock:WALWrite'), backend(11, 1, 'Lock:advisory', [10]), backend(12, null, 'IO:DataFileRead'), backend(13, 2, 'Client:ClientRead', [], 'idle')] },
    { at_ms: 40, backends: [backend(10, 0, 'IO:WALSync'), backend(11, 1, 'Lock:advisory', [10]), backend(12, null, 'IO:DataFileRead')] },
    { at_ms: 50, backends: [backend(10, 0, 'IO:WALSync'), backend(11, 1), backend(12, null, 'IO:DataFileRead')] },
  ];
  const calls = [call(0, 0, 60), call(1, 0, 61)];
  assert.equal(windowClass(calls, samples, { shared: true }), 'IO:WALSync');
  // A tie takes the first name in sort order.
  assert.equal(windowClass(calls, samples.slice(0, 2), { shared: true }), 'IO:WALSync');
  assert.equal(windowClass(calls, [samples[0]], { shared: true }), 'LWLock:WALWrite');
  // A root writer on a CPU counts as none; a writer that waits for another backend does not count.
  assert.equal(windowClass(calls, [{ at_ms: 30, backends: [backend(10, 0), backend(11, 1, 'Lock:advisory', [10])] }], { shared: true }), 'none');
  // Two roots on a CPU against one in IO:WalSync: none.
  assert.equal(windowClass(calls, [{ at_ms: 30, backends: [backend(10, 0), backend(11, 1), backend(12, 2, 'IO:WalSync')] }], { shared: true }), 'none');
  // A Lock wait of a root does not count, so the one IO:WalSync decides.
  assert.equal(windowClass(calls, [{ at_ms: 30, backends: [backend(10, 0, 'Lock:transactionid'), backend(11, 1, 'Lock:advisory'), backend(12, 2, 'IO:WalSync')] }], { shared: true }), 'IO:WalSync');
});

test('the blocker is the first backend that a sample names in the open time of the call', () =>
{
  const samples = [
    { at_ms: 5, backends: [backend(11, 1, 'Lock:advisory', [10]), backend(10, 0, 'IO:WALSync')] },
    { at_ms: 30, backends: [backend(11, 1, 'Lock:advisory', [10]), backend(10, 0)] },
  ];
  assert.deepEqual(blockerOf(call(1, 10, 40), samples), { at_ms: 30, pid: 10, writer: 0, state: 'active', wait: null });
  assert.deepEqual(blockerOf(call(1, 0, 20), samples), { at_ms: 5, pid: 10, writer: 0, state: 'active', wait: 'IO:WALSync' });
  assert.equal(blockerOf(call(1, 31, 40), samples), null);
  assert.equal(blockerOf(call(0, 0, 40), samples), null);
  // The sample counts only when its send time and its result are in the open time: the call
  // ends at 40, and the result of the sample at 30 comes 10 ms later.
  const late = [{ at_ms: 30, read_ms: 10, backends: samples[1].backends }];
  assert.equal(blockerOf(call(1, 10, 40), late)?.pid, 10);
  assert.equal(blockerOf(call(1, 10, 39.99), late), null);
  assert.equal(blockerOf(call(1, 30.01, 50), late), null);
  // The chain is followed to the backend that waits for no other.
  const chain = [{ at_ms: 30, backends: [backend(11, 1, 'Lock:advisory', [12]), backend(12, 2, 'Lock:advisory', [10]), backend(10, 0, 'IO:WalSync')] }];
  assert.deepEqual(blockerOf(call(1, 0, 40), chain), { at_ms: 30, pid: 10, writer: 0, state: 'active', wait: 'IO:WalSync' });
  // A chain with no end in the sample, or a cycle, names no blocker.
  assert.equal(blockerOf(call(1, 0, 40), [{ at_ms: 30, backends: [backend(11, 1, 'Lock:advisory', [12]), backend(12, 2, 'Lock:advisory', [99])] }]), null);
  assert.equal(blockerOf(call(1, 0, 40), [{ at_ms: 30, backends: [backend(11, 1, 'Lock:advisory', [12]), backend(12, 2, 'Lock:advisory', [11])] }]), null);
  // A blocker with no sample row is not named.
  assert.equal(blockerOf(call(1, 0, 40), [{ at_ms: 5, backends: [backend(11, 1, 'Lock:advisory', [99])] }]), null);
});

test('rule R1 finds the cause from the probe, or from a passed or canceled long event with a blocker', () =>
{
  assert.deepEqual(searchResult([], { probe: true }), { found: true, by: 'probe', event: null });
  const blocker = { at_ms: 300, pid: 10, writer: 1, state: 'active', wait: 'IO:WALSync' };
  const passed = { ...call(0, 282, 1282, '57014'), class: 'passed', blocker };
  assert.equal(searchResult([passed]).found, true);
  assert.equal(searchResult([{ ...passed, blocker: null }]).found, false);
  // A canceled call in a window that is not passed.
  assert.equal(searchResult([{ ...passed, class: 'IO:WALSync' }]).by, 'samples');
  // A late call with a blocker, no cancel and no pass: not found.
  assert.deepEqual(searchResult([{ ...call(0, 0, 150), class: 'none', blocker }]), { found: false, by: null, event: null, classes: ['none'] });
  // The third call of writer 1 took 88 ms and the third call of writer 0 16.5 ms, so the
  // timeline has 10 long events.
  assert.deepEqual(longEvents(timeline, [], options).map(one => [one.writer, one.class]), [[0, 'none'], [0, 'none'], [3, 'none'], [3, 'none'], [3, 'none'], [2, 'none'], [2, 'none'], [2, 'none'], [1, 'none'], [1, 'none']]);
});

test('the calls of the raw values of 2026-12-16 start after the delay that follows each call', () =>
{
  const calls = callsFromRaw(0, [282, 16], [0.001, 0.002], [{ index: 1, length: 1000, error: '57014' }]);
  assert.deepEqual(calls, [call(0, 0, 282), call(0, 282.001, 1282.001, '57014'), call(0, 1282.003, 1298.003)]);
});

test('the server log gives each cancel with its context, and each checkpoint line', () =>
{
  const text = [
    '2026-12-16 02:52:01.282 UTC [77] ERROR:  canceling statement due to statement timeout',
    '2026-12-16 02:52:01.282 UTC [77] CONTEXT:  SQL statement "SELECT pg_catalog.pg_advisory_xact_lock(1)"',
    '\tPL/pgSQL function log_insert line 25 at PERFORM',
    '2026-12-16 02:52:01.282 UTC [77] STATEMENT:  CALL log_insert_with_retry ($1, \'1\', $2, \'1.0\', $3::JSONB, NULL);',
    '2026-12-16 02:52:02.000 UTC [60] LOG:  checkpoint starting: time',
    '2026-12-16 02:52:03.000 UTC [60] LOG:  checkpoint complete: wrote 3 buffers',
    '2026-12-16 02:52:04.000 UTC [78] STATEMENT:  SELECT 1',
  ].join('\n');
  const { cancels, checkpoints } = serverEvents(text);
  assert.equal(cancels.length, 1);
  assert.equal(cancels[0].split('\n').length, 4);
  assert.equal(checkpoints.length, 2);
});

// The test of the checkpoint before each window (RFC 0061, "Rule of the test of the checkpoint
// before each window").
test('the WAL record marks 1, K and 2 x K commits', () =>
{
  assert.deepEqual(walMarks(4), [1, 4, 8]);
  assert.deepEqual(walMarks(2), [1, 2, 4]);
  assert.deepEqual(walMarks(1), [1, 2]);
});

test('the WAL changes have no times when track_wal_io_timing is off', () =>
{
  const before = { wal_records: 10, wal_fpi: 2, wal_bytes: 1000, wal_buffers_full: 0, writes: 5, fsyncs: 5, write_time: 1, fsync_time: 2 };
  const after = { wal_records: 30, wal_fpi: 7, wal_bytes: 9000, wal_buffers_full: 0, writes: 25, fsyncs: 24, write_time: 4, fsync_time: 9 };
  assert.deepEqual(walChanges(before, after, false), { wal_records: 20, wal_fpi: 5, wal_bytes: 8000, wal_buffers_full: 0, writes: 20, fsyncs: 19, write_time: null, fsync_time: null });
  assert.deepEqual(walChanges(before, after, true), { wal_records: 20, wal_fpi: 5, wal_bytes: 8000, wal_buffers_full: 0, writes: 20, fsyncs: 19, write_time: 3, fsync_time: 7 });
  assert.equal(walChanges(null, after, true).wal_fpi, null);
  assert.equal(walChanges(before, { ...after, wal_fpi: null }, true).wal_fpi, null);
});

const measurement = (database, group, fpi, long = false) => ({ database, wal: { group, first_commits: fpi === null ? null : { fpi } }, long_events: long ? [{ writer: 0 }] : [] });
const windowsOf = list => list.map(checkpointWindow);

test('a window takes its group, its long events and the images of its first commits', () =>
{
  assert.deepEqual(checkpointWindow(measurement('bench_run_1', 'created/shared-4-held/bench_ajv', 6, true)), { database: 'bench_run_1', group: 'created/shared-4-held/bench_ajv', long: true, fpi: 6, first_ms: null });
  assert.deepEqual(checkpointWindow({ database: 'bench_run_2', long_events: [] }), { database: 'bench_run_2', group: null, long: false, fpi: null, first_ms: null });
});

test('the hypothesis holds only above the largest value of the group with no long event', () =>
{
  const group = 'created/shared-4-held/bench_ajv';
  const others = [measurement('a', group, 3), measurement('b', group, 5), measurement('c', 'nested/shared-4-held/bench_avro', 40)];
  // One above the largest: holds. Equal to the largest: does not hold.
  const above = checkpointTest(windowsOf([...others, measurement('d', group, 6, true)]));
  assert.equal(above.outcome, 'holds', JSON.stringify(above));
  assert.deepEqual(above.windows, [{ database: 'd', group, fpi: 6, others: 2, others_max: 5 }]);
  assert.equal(checkpointTest(windowsOf([...others, measurement('d', group, 5, true)])).outcome, 'does not hold');
  // Each window with a long event must be above: a second one at the largest value fails it.
  assert.equal(checkpointTest(windowsOf([...others, measurement('d', group, 6, true), measurement('e', group, 4, true)])).outcome, 'does not hold');
  // Another group does not count: 40 is in the Avro group.
  assert.equal(checkpointTest(windowsOf([...others, measurement('d', group, 39, true)])).outcome, 'holds');
});

test('the hypothesis is not tested with no long event or no value', () =>
{
  const group = 'created/shared-4-held/bench_ajv';
  assert.deepEqual(checkpointTest(windowsOf([measurement('a', group, 3)])), { outcome: 'not tested', reason: 'no window with a long event', windows: [] });
  assert.equal(checkpointTest(windowsOf([measurement('a', group, 3), measurement('d', group, null, true)])).outcome, 'not tested');
  assert.equal(checkpointTest(windowsOf([measurement('a', group, null), measurement('d', group, 9, true)])).outcome, 'not tested');
  assert.equal(checkpointTest(windowsOf([measurement('a', 'other', 3), measurement('d', group, 9, true)])).outcome, 'not tested');
});

test('the time of the first K commits is the longest first call of the writers', () =>
{
  // The timeline of 2026-12-16: the canceled first call of writer 0 is the longest, 1000.6 ms.
  assert.equal(firstCallsTime(timeline, 4, 4000), 1000.6);
  assert.equal(firstCallsTime([call(0, 0, 3), call(1, 0.001, 2.001), call(0, 3, 50)], 2, 4000), 3);
  // An unfinished first call counts to the end; a writer with no call gives null.
  assert.equal(firstCallsTime([call(0, 0, null), call(1, 0, 2)], 2, 4000), 4000);
  assert.equal(firstCallsTime([call(0, 0, 3)], 2, 4000), null);
});

const timed = (group, fpi, first) => ({ group, fpi, first_ms: first, long: false });
// A group of 8 windows: 4 at the median count or below, 4 above it.
const split = (group, upperTime, lowerTime = 5) => [3, 3, 4, 4].map(fpi => timed(group, fpi, lowerTime)).concat([9, 9, 10, 10].map(fpi => timed(group, fpi, upperTime)));

test('rule 2 holds when 3 of 4 groups with both halves have an effect', () =>
{
  // Effect: the median of the upper half (6) is above the p75 of the lower half (5).
  const effect = group => split(group, 6);
  const none = group => split(group, 5);
  const three = fpiTimeTest([...effect('a'), ...effect('b'), ...effect('c'), ...none('d')]);
  assert.equal(three.outcome, 'holds', JSON.stringify(three));
  assert.equal(three.groups_split, 4);
  assert.equal(three.groups_with_effect, 3);
  assert.deepEqual(three.groups[0], { group: 'a', windows: 8, median_fpi: 4, upper: 4, lower: 4, upper_median_ms: 6, lower_p75_ms: 5, effect: true });
  assert.equal(fpiTimeTest([...effect('a'), ...effect('b'), ...none('c'), ...none('d')]).outcome, 'does not hold');
  // A group with one count has no upper half, so it does not count.
  const flat = [1, 2, 3, 4].map(time => timed('e', 7, time));
  assert.equal(fpiTimeTest([...effect('a'), ...flat]).groups_split, 1);
  assert.equal(fpiTimeTest([...effect('a'), ...flat]).outcome, 'holds');
  assert.equal(fpiTimeTest(flat).outcome, 'not tested');
  // A window with no value does not count.
  assert.equal(fpiTimeTest([timed('f', null, 9), timed('f', 3, null)]).outcome, 'not tested');
});

test('the p75 of the lower half is the value at floor(0.75 x (n - 1))', () =>
{
  // Lower times 1, 2, 3, 8: the p75 is at index 2, that is 3. An upper median of 3 is no effect, 4 is.
  const group = upper => [[3, 1], [3, 2], [4, 3], [4, 8], [9, upper], [10, upper]].map(([fpi, time]) => timed('g', fpi, time));
  assert.equal(fpiTimeTest(group(3)).groups[0].effect, false);
  assert.equal(fpiTimeTest(group(4)).groups[0].effect, true);
});

test('the disk question goes to the developer only when neither rule holds', () =>
{
  assert.equal(diskQuestion({ outcome: 'not tested' }, { outcome: 'not tested' }), true);
  assert.equal(diskQuestion({ outcome: 'does not hold' }, { outcome: 'does not hold' }), true);
  assert.equal(diskQuestion({ outcome: 'holds' }, { outcome: 'does not hold' }), false);
  assert.equal(diskQuestion({ outcome: 'not tested' }, { outcome: 'holds' }), false);
});
