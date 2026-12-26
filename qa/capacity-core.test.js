import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cacheVolumeName, capacityOptions, controlReference, openOptions, openRules, scheduleLagLimit, disturbanceLimits, steadyState, workloads, percentiles, measuredTotals, cpuPerEvent, planNumbers, windowMaximum, windowPeak, lifecycleAttempts, lifecycleReport, paceDelivery, compareReports, statsDelta, commitsBySecond, planShape, planShapes, effectiveAllocation, cpuUse, reportCompatibility, flagRules, cellMetrics, judgedMetrics, notValidText, analyzeOffset, analyzeWait, queueStatisticsRows, seedStatisticsFlag } from './capacity-core.js';
import { isPilot, openRefusals } from './capacity-open.js';
import { verdict } from './capacity-open.js';

test('reject unbounded workloads and unknown CLI options before creating a database', () =>
{
  for (const args of [['--writers', '0'], ['--writers', '5'], ['--seconds', 'Infinity'], ['--seconds', '16'], ['--repetitions', '1.5'], ['--max-seconds', '7201'], ['--profile', 'other'], ['--uri', 'live-database'], ['--profile', 'history', '--only', 'append-distinct'], ['--variant', 'other']])
  {
    assert.throws(() => capacityOptions(args));
  }
  assert.deepEqual(capacityOptions([]).writers, [1, 2]);
  assert.equal(capacityOptions([]).profile, 'smoke');
  assert.equal(workloads('smoke').find(test => test.backlog).backlog, 100);
  assert.equal(Math.max(...workloads('capacity').map(test => test.backlog)), 10000000);
  assert.ok(workloads('history').every(test => test.backlog));
  assert.deepEqual(workloads('quick').map(test => test.name), workloads('capacity').filter(test => test.backlog < 10000000).map(test => test.name));
  assert.ok(workloads('quick').some(test => test.backlog === 1000000) && workloads('quick').some(test => test.recover));
  assert.throws(() => capacityOptions(['--profile', 'quick', '--only', 'publish-history-10000000']), /unknown workloads in the quick profile/);
  assert.deepEqual(capacityOptions(['--profile', 'quick']), { ...capacityOptions(['--profile', 'capacity']), profile: 'quick', writers: [1, 4], repetitions: 1, maxSeconds: 3600 });
  assert.equal(capacityOptions(['--profile', 'quick', '--repetitions', '3', '--writers', '2']).repetitions, 3);
  assert.deepEqual(capacityOptions(['--profile', 'capacity']).writers, [1, 2, 4]);
  assert.deepEqual(capacityOptions(['--profile', 'history', '--only', 'ongoing-read-history-1000000']).only, ['ongoing-read-history-1000000']);
  assert.deepEqual(capacityOptions([]).variants, ['check']);
  assert.deepEqual(capacityOptions(['--variant', 'check,none,check']).variants, ['check', 'none']);
  assert.throws(() => capacityOptions(['--variant', 'lists-range']));
  assert.deepEqual(capacityOptions(['--variant', 'check,no-aggregates']).variants, ['check', 'no-aggregates']);
  assert.equal(capacityOptions([]).printVolume, false);
  assert.equal(capacityOptions(['--print-volume']).printVolume, true);
  assert.equal(capacityOptions([]).cache, null);
  assert.equal(capacityOptions(['--cache', 'cpu-6_14']).cache, 'cpu-6_14');
  for (const cache of ['', 'CPU', '-a', '.a', 'a/b', 'a b', 'x'.repeat(41)]) assert.throws(() => capacityOptions([`--cache=${cache}`]), /cache must be/u);
  assert.deepEqual(workloads('history', ['ongoing-read-history-1000000']).map(test => test.name), ['ongoing-read-history-1000000']);
});

test('read the limits of the database container: 0.5 CPU and 1 GiB by default, no quota with a CPU list', () =>
{
  assert.deepEqual(capacityOptions([]).limits, { cpu: 0.5, memoryGiB: 1, cpuset: null, cgroupParent: null });
  assert.deepEqual(capacityOptions(['--cpuset', '4,12', '--cgroup-parent', 'bench.slice']).limits, { cpu: null, memoryGiB: 1, cpuset: '4,12', cgroupParent: 'bench.slice' });
  assert.deepEqual(capacityOptions(['--cpuset', '4,12', '--cpu', '2', '--memory', '4']).limits, { cpu: 2, memoryGiB: 4, cpuset: '4,12', cgroupParent: null });
  assert.equal(capacityOptions(['--print-volume']).limits.cpu, 0.5);
  for (const args of [['--cpuset', '6-4'], ['--cgroup-parent', 'a-b.slice'], ['--cpu', '9'], ['--memory', '0.1'], ['--memory', '1.0000001']]) assert.throws(() => capacityOptions(args));
});

test('the allocation in effect, and the CPU use between two timed samples', () =>
{
  const quota = effectiveAllocation({ cpu_max: 0.5, cpuset_effective: '0-15' }, { cpu: 0.5, cpuset: null });
  assert.deepEqual(quota, { cpu_quota: 0.5, cpus: '0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15', logical_cpus: 16 });
  const reserved = effectiveAllocation({ cpu_max: 'max', cpuset_effective: '4,12' }, { cpu: null, cpuset: '4,12' });
  assert.deepEqual(reserved, { cpu_quota: null, cpus: '4,12', logical_cpus: 2 });
  // Without counters, the allocation is the one asked.
  assert.deepEqual(effectiveAllocation(null, { cpu: null, cpuset: '4,12' }), { cpu_quota: null, cpus: '4,12', logical_cpus: 2 });
  const before = { at_ms: 1000, usage_usec: 0, throttled_usec: 10 }, after = { at_ms: 3000, usage_usec: 1_900_000, throttled_usec: 50 };
  const limited = cpuUse(before, after, quota);
  assert.equal(limited.interval_seconds, 2);
  assert.equal(limited.cpu_seconds_per_second, 0.95);
  assert.ok(Math.abs(limited.cpu_quota_utilization_percent - 190) < 1e-9);
  assert.equal(limited.cpu_quota_saturated, true);
  assert.equal(limited.throttled_usec_delta, 40);
  // No quota: no quota use and no saturation, only the share of the logical CPUs.
  const free = cpuUse(before, after, reserved);
  assert.equal(free.cpu_quota_utilization_percent, null);
  assert.equal(free.cpu_quota_saturated, false);
  assert.equal(free.logical_cpu_share_percent, 47.5);
  assert.equal(cpuUse(null, after, reserved), null);
  assert.equal(cpuUse(after, after, reserved), null);
});

test('read the plans-only flag and a bounded random_page_cost', () =>
{
  assert.equal(capacityOptions([]).plansOnly, false);
  assert.equal(capacityOptions([]).randomPageCost, null);
  const options = capacityOptions(['--plans-only', '--profile', 'history', '--only', 'ongoing-read-history-1000000', '--random-page-cost', '1.1']);
  assert.equal(options.plansOnly, true);
  assert.equal(options.randomPageCost, 1.1);
  assert.deepEqual(options.only, ['ongoing-read-history-1000000']);
  for (const value of ['0', '0.05', '101', 'Infinity', 'fast', '']) assert.throws(() => capacityOptions(['--random-page-cost', value]));
  assert.throws(() => capacityOptions(['--plans-only=1']));
});

test('read the jobs flag, off by default', () =>
{
  assert.equal(capacityOptions([]).jobs, false);
  assert.equal(capacityOptions(['--jobs', '--profile', 'capacity']).jobs, true);
  assert.throws(() => capacityOptions(['--jobs=1']));
});

test('read the explain flag and the probe, off by default (RFC 0036, OL3)', () =>
{
  assert.equal(capacityOptions([]).explain, false);
  assert.equal(capacityOptions([]).probe, null);
  assert.equal(capacityOptions(['--explain']).explain, true);
  for (const probe of ['no-autovacuum', 'analyze-at-1s', 'force-generic-plan', 'force-custom-plan']) assert.equal(capacityOptions(['--probe', probe]).probe, probe);
  assert.throws(() => capacityOptions(['--probe', 'other']), /probe must be/);
  assert.throws(() => capacityOptions(['--explain=1']));
});

test('read the set time of the analyze of the queue: an integer inside the window, only with no-autovacuum (RFC 0036, OL3)', () =>
{
  const probe = ['--probe', 'no-autovacuum'];
  const offset = (value, args = ['--profile', 'quick']) => capacityOptions([...args, ...probe, '--autoanalyze-offset-ms', value]).autoanalyzeOffsetMs;
  assert.equal(capacityOptions([]).autoanalyzeOffsetMs, null);
  assert.equal(capacityOptions(probe).autoanalyzeOffsetMs, null);
  assert.equal(offset('500'), 500);
  // Each side of each limit. The quick window is 5000 ms, and --seconds 1 gives 1000 ms.
  assert.equal(offset('1'), 1);
  assert.equal(offset('4999'), 4999);
  assert.equal(offset('999', ['--seconds', '1']), 999);
  for (const [value, args] of [['0'], ['5000'], ['1000', ['--seconds', '1']], ['1.5'], ['x'], ['']])
  {
    assert.throws(() => offset(value, args), /autoanalyze-offset-ms must be an integer from 1 to less than the window/, `value ${JSON.stringify(value)}`);
  }
  // The option needs no-autovacuum: with no probe or another probe, autovacuum can analyze too.
  assert.throws(() => capacityOptions(['--autoanalyze-offset-ms', '500']), /needs --probe no-autovacuum/);
  assert.throws(() => capacityOptions(['--probe', 'analyze-at-1s', '--autoanalyze-offset-ms', '500']), /needs --probe no-autovacuum/);
});

test('the time of the analyze of the queue in the window: 1000 ms for analyze-at-1s, the option, or none', () =>
{
  assert.equal(analyzeOffset(capacityOptions(['--probe', 'analyze-at-1s'])), 1000);
  assert.equal(analyzeOffset(capacityOptions(['--profile', 'quick', '--probe', 'no-autovacuum', '--autoanalyze-offset-ms', '500'])), 500);
  assert.equal(analyzeOffset(capacityOptions(['--probe', 'no-autovacuum'])), null);
  assert.equal(analyzeOffset(capacityOptions([])), null);
});

test('wait again when the timer of the analyze fires before its offset (ol3-smoke-offset: 499.85 ms)', () =>
{
  assert.equal(analyzeWait(499.85, 500), 1);
  assert.equal(analyzeWait(500, 500), 0);
  assert.equal(analyzeWait(500.3, 500), 0);
  assert.equal(analyzeWait(0, 500), 500);
  assert.equal(analyzeWait(250.5, 500), 250);
});

test('only the three cells of stage 4 get the statistics of a queue with work (RFC 0036, OL3, narrowing of option A)', () =>
{
  const stage4 = ['publish-fanout', 'publish-patterns-10000', 'publish-single-group'];
  const profiles = ['smoke', 'quick', 'capacity', 'history'];
  // Each profile with its opt-in workloads: lifecycle-independent and publish-paced also had
  // option A before the narrowing.
  const all = new Map(profiles.flatMap(profile => workloads(profile, null, true).map(test => [test.name, test])));
  // The full list in each profile: each change of it changes the seeds, and thus the
  // references, of more cells.
  for (const profile of profiles)
  {
    const names = workloads(profile, null, true).map(test => test.name);
    const seeded = names.filter(name => queueStatisticsRows(all.get(name))).sort();
    assert.deepEqual(seeded, stage4.filter(name => names.includes(name)), profile);
  }
  assert.deepEqual([...all.values()].filter(test => queueStatisticsRows(test)).map(test => test.name).sort(), stage4);
  for (const name of stage4) assert.equal(queueStatisticsRows(all.get(name)), 1000, name);
  // The other 13 workloads that option A reseeded before the narrowing, and the controls: H
  // has no group, P has queue rows, and a group with no consumer has no work that a window
  // assigns.
  for (const name of ['lifecycle-independent', 'publish-paced', 'lifecycle-churn-100000', 'publish-churn-1000', 'publish-churn-100000', 'publish-distinct-groups', 'publish-large-body', 'publish-patterns-100', 'publish-patterns-1000', 'recover-crash-socket', 'recover-crash-terminate', 'recover-quiet-group-socket', 'recover-quiet-group-terminate', 'publish-no-subscriptions', 'publish-history-1000', 'publish-unassigned']) assert.equal(queueStatisticsRows(all.get(name)), 0, name);
  // A workload of the list with queue rows, or with no live consumer, keeps its own statistics.
  assert.equal(queueStatisticsRows({ ...all.get('publish-single-group'), backlog: 10 }), 0);
  assert.equal(queueStatisticsRows({ ...all.get('publish-fanout'), consumersPerGroup: 0 }), 0);
});

test('a copy of a seed of option A with no statistics of a queue with work is not valid (RFC 0036, OL3, item 9)', () =>
{
  const all = new Map(workloads('capacity', null, true).map(test => [test.name, test]));
  // The values of the seed of publish-single-group after its build, and the two states that
  // autovacuum left in the templates of be607c8: reltuples 0 after an analyze, and 0 pages
  // after a vacuum ("pages: 16 removed, 0 remain"). A table that was never analyzed has -1.
  const seeded = { reltuples: 1000, relpages: 16 };
  for (const name of ['publish-single-group', 'publish-fanout', 'publish-patterns-10000'])
  {
    assert.equal(seedStatisticsFlag(all.get(name), seeded), null, name);
    for (const lost of [{ reltuples: 0, relpages: 16 }, { reltuples: 0, relpages: 0 }, { reltuples: 1000, relpages: 0 }, { reltuples: -1, relpages: 0 }, {}, null])
      assert.equal(seedStatisticsFlag(all.get(name), lost), 'seed_statistics_lost', `${name} ${JSON.stringify(lost)}`);
  }
  // A seed with no option A keeps its own statistics, also an empty queue.
  for (const name of ['lifecycle-independent', 'lifecycle-churn-100000', 'publish-large-body', 'recover-crash-terminate', 'publish-no-subscriptions', 'publish-history-1000'])
    assert.equal(seedStatisticsFlag(all.get(name), { reltuples: 0, relpages: 0 }), null, name);
  // The smallest values that pass: one row and one page.
  assert.equal(seedStatisticsFlag(all.get('publish-fanout'), { reltuples: 1, relpages: 1 }), null);
});

test('the change of the statistics across a window, and the commits in each second', () =>
{
  const before = { consumer_queues: { seq_scan: 3, idx_scan: 10, reltuples: 0, relpages: 0, last_autoanalyze: null } };
  const after = { consumer_queues: { seq_scan: 5, idx_scan: 40, reltuples: 120, relpages: 2, last_autoanalyze: new Date(1500) } };
  assert.deepEqual(statsDelta(before, after, 1000, 2000), { consumer_queues: { seq_scan: 2, idx_scan: 30, reltuples: [0, 120], relpages: [0, 2], autoanalyzed_in_window: true, autoanalyzed_at_ms: 500 } });
  assert.equal(statsDelta(after, after, 2000, 3000).consumer_queues.autoanalyzed_in_window, false);
  assert.deepEqual(statsDelta({}, { consumer_queues_due: { idx_scan: 4 } }, 0, 1), { consumer_queues_due: { idx_scan: 4 } });
  // The end of the last autoanalyze, from the start of the window, only when it is in the window.
  const at = (time) => statsDelta({}, { consumer_queues: { last_autoanalyze: time === null ? null : new Date(time) } }, 1000, 2000).consumer_queues;
  assert.deepEqual(at(999), { autoanalyzed_in_window: false, autoanalyzed_at_ms: null });
  assert.deepEqual(at(1000), { autoanalyzed_in_window: true, autoanalyzed_at_ms: 0 });
  assert.deepEqual(at(1250), { autoanalyzed_in_window: true, autoanalyzed_at_ms: 250 });
  assert.deepEqual(at(2000), { autoanalyzed_in_window: true, autoanalyzed_at_ms: 1000 });
  assert.deepEqual(at(2001), { autoanalyzed_in_window: false, autoanalyzed_at_ms: null });
  assert.deepEqual(at(null), { autoanalyzed_in_window: false, autoanalyzed_at_ms: null });
  assert.deepEqual(commitsBySecond([{ finished: 100 }, { finished: 900 }, { finished: 1100 }, { finished: 3100 }, { finished: -1 }], 0, 3), [2, 1, 0]);
});

test('the plan shape of a notice without ANALYZE, and the shapes of the queue statements', () =>
{
  const notice = (scan) => `duration: 0.120 ms  plan:\nQuery Text: SELECT c FROM consumer_queues WHERE g = $1\nLimit  (cost=0.29..8.31 rows=1 width=16)\n  ->  ${scan}  (cost=0.29..8.31 rows=1 width=16)\n        Index Cond: (g = $1)`;
  const index = notice('Index Scan using consumer_queues_due on consumer_queues');
  assert.deepEqual(planShape(index), { statement: 'SELECT c FROM consumer_queues WHERE g = $1', shape: 'Limit > Index Scan using consumer_queues_due on consumer_queues' });
  const seq = notice('Seq Scan on consumer_queues');
  const samples = [{ at: 10, ...planShape(index) }, { at: 30, ...planShape(seq) }, { at: 50, ...planShape(index) }, { at: 5, statement: 'SELECT 1', shape: 'Result' }];
  assert.deepEqual(planShapes(samples), [
    { statement: 'SELECT c FROM consumer_queues WHERE g = $1', shape: 'Limit > Index Scan using consumer_queues_due on consumer_queues', count: 2, first_ms: 10, last_ms: 50 },
    { statement: 'SELECT c FROM consumer_queues WHERE g = $1', shape: 'Limit > Seq Scan on consumer_queues', count: 1, first_ms: 30, last_ms: 30 },
  ]);
});

test('run the paced workload only when named, and only with the jobs', () =>
{
  assert.ok(!workloads('capacity').some(test => test.paces), 'the default capacity runs keep their meaning');
  assert.ok(!workloads('smoke').some(test => test.paces));
  assert.deepEqual(workloads('capacity', ['publish-paced']).map(test => test.paces), [[[50, 1], [10, 1]]]);
  assert.deepEqual(capacityOptions(['--profile', 'capacity', '--jobs', '--only', 'publish-paced']).only, ['publish-paced']);
  assert.throws(() => capacityOptions(['--profile', 'capacity', '--only', 'publish-paced']), /needs --jobs/);
  assert.throws(() => capacityOptions(['--only', 'publish-paced', '--jobs']), /unknown workloads/);
});

test('the largest number of assignments in any window, and the fraction of the pace delivered', () =>
{
  assert.equal(windowMaximum([], 1), 0);
  // 1000 ms apart is the next window, 999 ms is the same one.
  assert.equal(windowMaximum([0, 1000, 2000], 1), 1);
  assert.equal(windowMaximum([0, 999, 1000], 1), 2);
  assert.equal(windowMaximum([3000, 0, 2500, 500, 2999], 1), 3);
  const delivery = paceDelivery([0, 400, 1000, 1400, 2000, 2400, 5000], [2, 1], 0, 3000);
  assert.deepEqual(delivery, { events: 2, seconds: 1, window_maximum: 2, above_pace: false, assigned_in_window: 6, expected_in_window: 6, delivered_fraction: 1 });
  assert.equal(paceDelivery([0, 1, 2], [2, 1], 0, 1000).above_pace, true);
  assert.equal(paceDelivery([0, 1, 2], [2, 1], 0, 0).delivered_fraction, null);
  assert.equal(paceDelivery([100], [10, 1], 0, 2000).delivered_fraction, 0.05);
});

// Issue #26: one excess assignment in any window [t, t + 1 s) fails the pace, also across a
// boundary of a fixed second.
test('a pace of 100 in each second: 101 assignments within 999 ms are above the pace, and 1000 ms apart are not', () =>
{
  const hundred = Array.from({ length: 100 }, () => 0);
  assert.deepEqual([paceDelivery([...hundred, 999], [100, 1], 0, 1000)].map(({ window_maximum, above_pace }) => [window_maximum, above_pace]), [[101, true]]);
  assert.deepEqual([paceDelivery([...hundred, 1000], [100, 1], 0, 2000)].map(({ window_maximum, above_pace }) => [window_maximum, above_pace]), [[100, false]]);
});

// The temporal form of the same rule: in the order of the times, the assignment i + 100 comes at
// least 1 s after the assignment i. It agrees with above_pace for each case.
test('a pace of 100 in each second: each pair 100 positions apart in time order is at least 1 s apart', () =>
{
  const gapsHold = times =>
  {
    const sorted = [...times].sort((a, b) => a - b);
    return sorted.every((time, index) => index < 100 || time - sorted[index - 100] >= 1000);
  };
  const cases = [
    [...Array.from({ length: 100 }, () => 0), 999],
    [...Array.from({ length: 100 }, () => 0), 1000],
    Array.from({ length: 300 }, (_, index) => index * 10),
    Array.from({ length: 300 }, (_, index) => index * 10 + (index % 100 === 0 ? 0 : 5)),
    [...Array.from({ length: 60 }, () => 990), ...Array.from({ length: 41 }, () => 1010)],
  ];
  for (const times of cases) assert.equal(gapsHold(times), !paceDelivery(times, [100, 1], 0, 5000).above_pace, `the gaps and the window agree for ${times.length} times`);
  assert.equal(gapsHold(cases[0]), false);
  assert.equal(gapsHold(cases[1]), true);
  assert.equal(gapsHold(cases[4]), false);
});

// Issue #24: rows of lifecycleEventsQuery for one queued event in one group. The IDs sort in the
// order of the list, as the event IDs do: as numbers, not as text.
const lifecycleRows = (list, group = 'g') => list.map(([event, at, consumer = 'c1', queued = 'q1'], index) => ({ id: String(index + 1), event, at_ms: at, queued_event_id: queued, consumer_group_name: group, consumer_id: consumer }));
const lifecycleOf = (list, options = {}) =>
{
  const { attempts, unpaired } = lifecycleAttempts(lifecycleRows(list));
  return lifecycleReport(attempts, unpaired, { group: 'g', from: 0, to: 10000, ...options });
};

test('the peak of a stage in a window [t, t + 1 s): 60 at 990 ms and 41 at 1010 ms give 101', () =>
{
  assert.deepEqual(windowPeak([...Array.from({ length: 60 }, () => 990), ...Array.from({ length: 41 }, () => 1010)], 1), { count: 101, at_ms: 990 });
  assert.deepEqual(windowPeak([0, 1000], 1), { count: 1, at_ms: 0 });
  assert.deepEqual(windowPeak([], 1), { count: 0, at_ms: null });
});

test('two events 999, 1000 and 1001 ms apart give a peak of 2, 1 and 1 in each stage', () =>
{
  for (const [gap, peak] of [[999, 2], [1000, 1], [1001, 1]])
  {
    const report = lifecycleOf([['event queued', 0, 'c1', 'q1'], ['event queued', gap, 'c1', 'q2'], ['event confirmed', 0 + 10, 'c1', 'q1'], ['event confirmed', gap + 10, 'c1', 'q2'], ['event finalized', 0 + 20, 'c1', 'q1'], ['event finalized', gap + 20, 'c1', 'q2']]);
    for (const stage of ['assignment', 'confirmation', 'finalization']) assert.equal(report[stage].peak.count, peak, `${stage} at a gap of ${gap} ms`);
  }
});

test('the three intervals of one attempt: 20, 55 and 75 ms', () =>
{
  const report = lifecycleOf([['event queued', 0], ['event confirmed', 20], ['event finalized', 75]]);
  assert.equal(report.latency.assignment_to_confirmation.p50_ms, 20);
  assert.equal(report.latency.confirmation_to_finalization.p50_ms, 55);
  assert.equal(report.latency.assignment_to_finalization.p50_ms, 75);
});

test('a later finalization raises only the finalization peak and the latency of its attempt', () =>
{
  const two = finalized => lifecycleOf([['event queued', 0, 'c1', 'q1'], ['event confirmed', 10, 'c1', 'q1'], ['event queued', 1200, 'c1', 'q2'], ['event confirmed', 1210, 'c1', 'q2'], ['event finalized', finalized, 'c1', 'q1'], ['event finalized', 1300, 'c1', 'q2']]);
  const before = two(100);
  assert.deepEqual([before.assignment.peak.count, before.confirmation.peak.count, before.finalization.peak.count], [1, 1, 1]);
  assert.equal(before.latency.confirmation_to_finalization.p50_ms, 90);
  const after = two(1250);
  assert.deepEqual([after.assignment.peak.count, after.confirmation.peak.count, after.finalization.peak.count], [1, 1, 2]);
  assert.deepEqual([after.latency.confirmation_to_finalization.p50_ms, after.latency.confirmation_to_finalization.p99_ms], [90, 1240]);
});

test('assignments spread over 5 s and five finalizations in 5 ms: each stage has its own peak', () =>
{
  const list = [];
  for (let index = 0; index < 5; index++) list.push(['event queued', index * 1000, 'c1', `q${index}`], ['event confirmed', index * 1000 + 1, 'c1', `q${index}`]);
  for (let index = 0; index < 5; index++) list.push(['event finalized', 5000 + index, 'c1', `q${index}`]);
  const report = lifecycleOf(list, { timeline: true });
  assert.equal(report.assignment.peak.count, 1);
  assert.equal(report.finalization.peak.count, 5);
  assert.deepEqual(report.peaks.finalization, { at_ms: 5000, assigned: 0, confirmed: 0, finalized: 5 });
  assert.deepEqual(report.timeline.find(row => row[0] === 5000), [5000, 0, 0, 5]);
});

test('a release, a recovery and a dead letter end an attempt, and each later stage pairs with the next assignment only', () =>
{
  const { attempts, unpaired } = lifecycleAttempts(lifecycleRows([
    ['event queued', 0, 'c1'], ['event released', 5, 'c1'],
    ['event assigned', 10, 'c2'], ['event recovered', 15, 'c2'],
    ['event assigned', 20, 'c3'], ['event confirmed', 25, 'c3'], ['event dead-lettered', 30, 'c3'],
  ]));
  assert.deepEqual(attempts.map(attempt => [attempt.delivery_attempt, attempt.consumer_id, attempt.confirmed_ms, attempt.end]), [[1, 'c1', null, 'released'], [2, 'c2', null, 'recovered'], [3, 'c3', 25, 'dead_lettered']]);
  assert.equal(unpaired.length, 0);
});

test('a confirmation goes to the attempt of the same consumer only, and a stage with no open attempt is unpaired', () =>
{
  const { attempts, unpaired } = lifecycleAttempts(lifecycleRows([
    ['event recovered', 1, 'c0', 'seeded'],
    ['event queued', 2, 'c1'], ['event confirmed', 3, 'c9'], ['event released', 4, 'c1'],
    ['event assigned', 5, 'c2'], ['event confirmed', 6, 'c2'], ['event confirmed', 7, 'c2'], ['event finalized', 8, 'c2'], ['event finalized', 9, 'c2'],
  ]));
  assert.deepEqual(attempts.map(attempt => [attempt.consumer_id, attempt.confirmed_ms, attempt.finalized_ms]), [['c1', null, null], ['c2', 6, 8]]);
  assert.deepEqual(unpaired.map(row => [row.event, row.at_ms]), [['event recovered', 1], ['event confirmed', 3], ['event confirmed', 7], ['event finalized', 9]]);
});

test('two groups with one queued event, and two events in one millisecond in the order of their IDs', () =>
{
  const rows = [...lifecycleRows([['event queued', 0, 'c1']], 'a'), ...lifecycleRows([['event queued', 0, 'c2']], 'b')].map((row, index) => ({ ...row, id: String(index + 1) }));
  rows.push({ id: '10', event: 'event confirmed', at_ms: 5, queued_event_id: 'q1', consumer_group_name: 'b', consumer_id: 'c2' });
  rows.push({ id: '9', event: 'event released', at_ms: 5, queued_event_id: 'q1', consumer_group_name: 'b', consumer_id: 'c2' });
  const { attempts, unpaired } = lifecycleAttempts(rows);
  assert.deepEqual(attempts.map(attempt => [attempt.consumer_group_name, attempt.end, attempt.confirmed_ms]), [['a', null, null], ['b', 'released', null]]);
  assert.deepEqual(unpaired.map(row => row.id), ['10']);
  assert.deepEqual(lifecycleReport(attempts, unpaired, { group: 'a', from: 0, to: 10 }).incomplete.unpaired, {});
  assert.deepEqual(lifecycleReport(attempts, unpaired, { group: 'b', from: 0, to: 10 }).incomplete.unpaired, { 'event confirmed': 1 });
});

test('the period [from, to): an event at from counts, an event at to does not, and an earlier start spans the start', () =>
{
  const report = lifecycleOf([['event queued', -50, 'c1', 'q1'], ['event confirmed', 0, 'c1', 'q1'], ['event queued', 100, 'c1', 'q2'], ['event confirmed', 1000, 'c1', 'q2']], { from: 0, to: 1000 });
  assert.equal(report.assignment.count, 1);
  assert.equal(report.confirmation.count, 1);
  assert.equal(report.latency.assignment_to_confirmation.samples, 1);
  assert.equal(report.latency.assignment_to_confirmation.spanning_start, 1);
  // The attempt at 100 ms is confirmed at 1000 ms, at the end of the period, so its interval
  // spans the end. The incomplete counts read the whole read: it is confirmed, and never
  // finalized.
  assert.equal(report.latency.assignment_to_confirmation.spanning_end, 1);
  assert.deepEqual(report.incomplete, { not_confirmed: 0, not_finalized: 1, released: 0, recovered: 0, dead_lettered: 0, unpaired: {} });
});

test('the assignments of the period are the samples less spanning_start, with spanning_end and the attempts with no later event', () =>
{
  const report = lifecycleOf([
    ['event queued', -100, 'c1', 'q1'], ['event confirmed', 50, 'c1', 'q1'], ['event finalized', 60, 'c1', 'q1'],
    ['event queued', 100, 'c1', 'q2'], ['event confirmed', 150, 'c1', 'q2'], ['event finalized', 1200, 'c1', 'q2'],
    ['event queued', 200, 'c1', 'q3'], ['event confirmed', 1100, 'c1', 'q3'],
    ['event queued', 300, 'c1', 'q4'],
    ['event queued', 400, 'c1', 'q5'], ['event confirmed', 450, 'c1', 'q5'], ['event finalized', 500, 'c1', 'q5'],
  ], { from: 0, to: 1000 });
  const { assignment_to_confirmation: confirmed, assignment_to_finalization: finalized } = report.latency;
  assert.equal(report.assignment.count, 4);
  assert.equal(report.assignment.count, confirmed.samples - confirmed.spanning_start + confirmed.spanning_end + report.incomplete.not_confirmed);
  assert.equal(report.assignment.count, finalized.samples - finalized.spanning_start + finalized.spanning_end + report.incomplete.not_finalized);
  assert.deepEqual([confirmed.samples, confirmed.spanning_start, confirmed.spanning_end, report.incomplete.not_confirmed], [3, 1, 1, 1]);
});

test('an unpaired confirmation or finalization of the period counts in its stage, and apart by its event', () =>
{
  const report = lifecycleOf([['event queued', 0, 'c1', 'q1'], ['event confirmed', 10, 'c9', 'q1'], ['event finalized', 20, 'c9', 'q2'], ['event confirmed', 20000, 'c9', 'q3']], { timeline: true });
  assert.equal(report.confirmation.count, 1);
  assert.equal(report.finalization.count, 1);
  assert.deepEqual(report.incomplete.unpaired, { 'event confirmed': 1, 'event finalized': 1 });
  assert.deepEqual(report.timeline.find(row => row[0] === 10), [10, 0, 1, 1]);
});

test('the rate of a stage, the pace in the report, the end of a replaced attempt, and a timeline above 5000 rows', () =>
{
  const report = lifecycleOf([['event queued', 0, 'c1', 'q1'], ['event queued', 500, 'c1', 'q2']], { from: 0, to: 2000, pace: [10, 1] });
  assert.equal(report.assignment.per_second, 1);
  assert.deepEqual(report.pace, [10, 1]);
  const { attempts } = lifecycleAttempts(lifecycleRows([['event queued', 0, 'c1'], ['event assigned', 5, 'c2']]));
  assert.deepEqual(attempts.map(attempt => [attempt.end, attempt.ended_ms]), [['replaced', 5], [null, null]]);
  const many = Array.from({ length: 5001 }, (_, index) => ['event queued', index, 'c1', `q${index}`]);
  const large = lifecycleOf(many, { timeline: true });
  assert.equal(large.timeline, undefined);
  assert.equal(large.timeline_rows_omitted, 5001);
  assert.equal(lifecycleOf(many.slice(0, 5000), { timeline: true }).timeline.length, 5000);
});

test('a confirmation with no event finalized counts no finalization and no interval that ends at one', () =>
{
  const report = lifecycleOf([['event queued', 0], ['event confirmed', 10]]);
  assert.equal(report.finalization.count, 0);
  assert.equal(report.latency.confirmation_to_finalization.samples, 0);
  assert.equal(report.latency.assignment_to_finalization.samples, 0);
  assert.equal(report.incomplete.not_finalized, 1);
});

test('separate in-window commits from drained responses and label sparse percentiles', () =>
{
  const events = [{ started: 0, finished: 9 }, { started: 8, finished: 11 }, { started: 1, finished: 10 }];
  const result = measuredTotals(events, 10);
  assert.equal(result.in_window_commits, 2);
  assert.equal(result.drain_commits, 1);
  assert.equal(result.latency.samples, 2);
  assert.equal(result.latency.p95_sufficient_samples, false);
  assert.equal(percentiles([]).p99_ms, null);
  assert.equal(percentiles([10, 1, 3, 2]).p50_ms, 2);
  assert.equal(percentiles(Array.from({ length: 1000 }, (_, i) => i + 1)).p99_ms, 990);
});

test('database CPU time for each committed event, or null without counters or events', () =>
{
  assert.equal(cpuPerEvent({ usage_usec: 1000 }, { usage_usec: 5000 }, 8), 500);
  assert.equal(cpuPerEvent(null, { usage_usec: 5000 }, 8), null);
  assert.equal(cpuPerEvent({ usage_usec: 1000 }, { usage_usec: 5000 }, 0), null);
});

test('read the scan, buffers, removed rows and duration of an auto_explain notice', () =>
{
  const notice = 'duration: 3.512 ms  plan:\nQuery Text: SELECT ...\nLimit  (cost=0.29..56.40 rows=100 width=76) (actual time=3.4..3.5 rows=5.00 loops=1)\n  Buffers: shared hit=3066 read=2\n  ->  Index Scan using consumer_queues_ongoing on consumer_queues q  (cost=0.29..28127.56 rows=47247 width=76) (actual time=3.4..3.5 rows=5.00 loops=1)\n        Filter: (aggregate = \'capacity-0\'::text)\n        Rows Removed by Filter: 49995\n        Buffers: shared hit=3066 read=2';
  assert.deepEqual(planNumbers(notice), { index: 'consumer_queues_ongoing', sorted: false, actual_rows: 5, buffers: 3068, rows_removed: 49995, shared_hit: 3066, shared_read: 2, temp_blocks: 0, sort_method: null, execution_ms: 3.512 });
  const spilled = planNumbers('duration: 90.000 ms  plan:\nLimit  (actual time=89.0..90.0 rows=1001.00 loops=1)\n  Buffers: shared hit=40 read=7, temp read=120 written=130\n  ->  Sort  (cost=1.00..2.00 rows=100000 width=76)\n        Sort Key: e.root, q.event_id\n        Sort Method: external merge  Disk: 1040kB\n        ->  Index Scan using consumer_queues_dead_letters_handled on consumer_queues q');
  assert.deepEqual([spilled.shared_hit, spilled.shared_read, spilled.temp_blocks, spilled.sort_method, spilled.buffers], [40, 7, 250, 'external merge', 47]);
  assert.equal(planNumbers('duration: 1.000 ms  plan:\nLimit\n  ->  Sort\n        Sort Method: top-N heapsort  Memory: 25kB').sort_method, 'top-N heapsort');
  const sorted = planNumbers('duration: 1.000 ms  plan:\nLimit\n  ->  Sort  (cost=1.00..2.00 rows=10 width=76)\n        Sort Key: q.consumer_assigned_queued_event\n        ->  Index Scan using consumer_queues_ongoing_consumer on consumer_queues q  (cost=0.28..1.00 rows=10 width=76) (actual rows=10.00 loops=1)');
  assert.equal(sorted.sorted, true);
  assert.equal(planNumbers('duration: 1.000 ms  plan:\nLimit\n  Sort Key: x\n  ->  Index Scan using i on consumer_queues q').sorted, false);
  assert.equal(planNumbers('duration: 1.000 ms  plan:\nHashAggregate\n  ->  Parallel Seq Scan on consumer_queues q  (actual rows=100.00 loops=3)').index, 'seq scan');
  const bitmap = planNumbers('duration: 0.100 ms  plan:\nLimit\n  ->  Sort  (cost=1.00..2.00 rows=10 width=84)\n        ->  Bitmap Heap Scan on consumer_queues q  (cost=1.00..2.00 rows=10 width=84) (actual time=0.01..0.02 rows=100.00 loops=1)\n              ->  Bitmap Index Scan on consumer_queues_unconfirmed_consumer  (cost=0.00..1.00 rows=10 width=0)');
  assert.equal(bitmap.index, 'bitmap consumer_queues_unconfirmed_consumer');
  assert.equal(bitmap.actual_rows, 100);
});


test('two reports compare only with the same conditions, or with the variation named', () =>
{
  const report = (changes = {}) => ({ format_version: 2, status: 'complete', profile: 'capacity', measurements: [],
    config: { seconds: 5, jobs: false, probe: null, explain: false, randomPageCost: null, repetitions: 3, writers: [1, 2, 4], only: null },
    database_limits: { cpu: null, memory_bytes: 1024 ** 3, swap_bytes: 0, pids: 4096, cpuset: '4,12' }, cache: { seed_version: 'abc12345' },
    environment: { cpu_model: 'cpu', postgres: '18.1', plv8: '3.2.4', settings: [{ name: 'shared_buffers', setting: '16384', unit: '8kB' }],
      allocation: { logical_cpus: 2, cores: 1 }, start: { database: { collector: 'host' } }, isolation: 'reserved', generator_allocation: { cpu_quota: null, logical_cpus: 4 } }, ...changes });
  const reference = report();
  // Compatible: a quick run, an ONLY rerun and other writers differ from the reference on purpose.
  const quick = report({ profile: 'quick', config: { ...reference.config, repetitions: 1, writers: [1, 4], only: ['append-distinct'] } });
  assert.deepEqual(reportCompatibility(reference, [quick]), { compatible: true, reasons: [], varied: [] });
  assert.equal(reportCompatibility(reference, reference).compatible, true);
  // Not compatible: another memory limit, or another isolation.
  const larger = report({ database_limits: { ...reference.database_limits, memory_bytes: 4 * 1024 ** 3 } });
  assert.deepEqual(reportCompatibility(reference, [larger]), { compatible: false, reasons: ['memory_bytes: 1073741824 in the reference, 4294967296 in report 1'], varied: [] });
  assert.deepEqual(reportCompatibility(reference, [quick, report({ environment: { ...reference.environment, isolation: 'pinned' } })]).reasons, ['isolation: "reserved" in the reference, "pinned" in report 2']);
  // Missing metadata: a report of format 1, and a field that a report does not record.
  assert.deepEqual(reportCompatibility({ format_version: 1, measurements: [] }, [reference]).reasons, ['the reference records no conditions (report format 1)']);
  assert.deepEqual(reportCompatibility(reference, [report({ environment: { ...reference.environment, start: undefined } })]).reasons, ['collector is not known in report 1']);
  assert.deepEqual(reportCompatibility(reference, [report({ environment: { ...reference.environment, generator_allocation: { cpu_quota: 1, logical_cpus: 4 } } })]).reasons, ['generator_cpu_quota: null in the reference, 1 in report 1']);
  // Intended variation: a comparison of profiles names the fields that differ.
  assert.deepEqual(reportCompatibility(reference, [larger], ['memory_bytes']), { compatible: true, reasons: [], varied: ['memory_bytes: 1073741824 in the reference, 4294967296 in report 1'] });
  assert.equal(reportCompatibility(reference, [larger], ['cores']).compatible, false);
  assert.throws(() => reportCompatibility(reference, [larger], ['memory']), /VARY names fields that are not conditions: memory/u);
  // The set time of the analyze is a condition. A report that does not record it had none.
  const analyzed = report({ config: { ...reference.config, probe: 'no-autovacuum', autoanalyzeOffsetMs: 500 } });
  const other = report({ config: { ...analyzed.config, autoanalyzeOffsetMs: 600 } });
  assert.deepEqual(reportCompatibility(analyzed, [other]).reasons, ['autoanalyze_offset_ms: 500 in the reference, 600 in report 1']);
  assert.deepEqual(reportCompatibility(reference, [report({ config: { ...reference.config, autoanalyzeOffsetMs: null } })]), { compatible: true, reasons: [], varied: [] });
  assert.deepEqual(reportCompatibility(analyzed, [other], ['autoanalyze_offset_ms']), { compatible: true, reasons: [], varied: ['autoanalyze_offset_ms: 500 in the reference, 600 in report 1'] });
});

test('compare reports with a reference cell by cell, and flag the cells above the margin', () =>

{
  const load = (name, writers, rate, cpu, extra = {}) => ({ workload: { name, failing: false }, variant: 'check', writers, repetition: 1, committed_events_per_second: rate, database_cpu_usec_per_event: cpu,
    latency: { p95_ms: 2 }, sql_errors: 0, consumer_errors: 0, ...extra });
  const read = (buffers, index = 'consumer_queues_ongoing') => ({ plans: { aggregate: { index, sorted: false, buffers } } });
  const recovery = (name, ms, recovered = true) => ({ kind: 'recovery', workload: { name }, variant: 'check', writers: 1, repetition: 1, recovered, recovery_ms: ms, sql_errors: 0, consumer_errors: 0 });
  const reference = { measurements: [
    ...[100, 90, 120].map((rate, i) => ({ ...load('publish-fanout', 1, rate, 1000), repetition: i + 1 })),
    load('publish-fanout', 2, 80, 1200), load('publish-fanout', 4, 70, 1300), load('append-failing', 1, 0, null, { workload: { name: 'append-failing', failing: true }, failures_per_second: 500 }),
    load('ongoing-read-history-1000000', 1, 4000, null, read(100)), load('ongoing-read-history-1000000', 2, 3000, null, read(100)), recovery('recover-crash-socket', 10), recovery('recover-crash-terminate', 110),
  ] };
  const report = { measurements: [
    load('publish-fanout', 1, 70, 1000), load('publish-fanout', 4, 72, 1400, { sql_errors: 2 }), load('append-failing', 1, 0, null, { workload: { name: 'append-failing', failing: true }, failures_per_second: 450 }),
    load('ongoing-read-history-1000000', 1, 3900, null, read(140, 'consumer_queues_ongoing_aggregate')), recovery('recover-crash-socket', 25), recovery('recover-crash-terminate', 300),
    load('publish-new', 1, 1, 1), load('publish-new', 4, 1, 1, { consumer_errors: 1 }), recovery('recover-new', null, false),
  ] };
  const result = compareReports(reference, report);
  assert.equal(result.margin, 0.25);
  const cell = (name, found = result) => found.cells.find(cell => `${cell.workload} ${cell.writers}` === name);
  // The reference median of 100, 90 and 120 is 100.
  assert.equal(cell('publish-fanout 1').reference.rate, 100);
  assert.deepEqual(cell('publish-fanout 1').flags, ['rate -30%']);
  // The hard flags stand apart, so a comparison of profiles shows them and no margin flag.
  assert.deepEqual(cell('publish-fanout 1').hard, []);
  assert.deepEqual(cell('publish-fanout 4').hard, ['errors 2']);
  assert.deepEqual(result.hard.map(cell => cell.hard), [['errors 2'], ['errors 1'], ['not recovered']]);
  assert.equal(cell('publish-fanout 1').reports[0].cpu_change, 0);
  assert.deepEqual(cell('publish-fanout 4').flags, ['errors 2']);
  assert.deepEqual(cell('publish-fanout 2').reports, [null]);
  assert.deepEqual(cell('publish-fanout 2').flags, []);
  assert.deepEqual(cell('append-failing 1').flags, []);
  assert.equal(Math.round(cell('append-failing 1').reports[0].rate_change * 100), -10);
  assert.deepEqual(cell('ongoing-read-history-1000000 1').flags, ['plan aggregate: consumer_queues_ongoing -> consumer_queues_ongoing_aggregate', 'buffers aggregate +40%']);
  // Twice as slow, but not 100 ms slower: jitter. 110 to 300 ms is both.
  assert.deepEqual(cell('recover-crash-socket 1').flags, []);
  assert.deepEqual(cell('recover-crash-terminate 1').flags, ['recovery 2.7x']);
  // Errors and a failed recovery count without a reference cell.
  assert.equal(cell('publish-new 1').reference, null);
  assert.deepEqual(cell('publish-new 1').flags, []);
  assert.deepEqual(cell('publish-new 4').flags, ['errors 1']);
  assert.deepEqual(cell('recover-new 1').flags, ['not recovered']);
  assert.deepEqual(result.flagged.map(cell => `${cell.workload} ${cell.writers}`), ['publish-fanout 1', 'publish-fanout 4', 'ongoing-read-history-1000000 1', 'recover-crash-terminate 1', 'publish-new 4', 'recover-new 1']);
  assert.deepEqual(compareReports(reference, report, 0.5).flagged.map(cell => cell.flags), [['errors 2'], ['plan aggregate: consumer_queues_ongoing -> consumer_queues_ongoing_aggregate'], ['recovery 2.7x'], ['errors 1'], ['not recovered']]);
  // A rerun of the flagged workloads: a margin flag stands only when both samples show it.
  const rerun = { measurements: [load('publish-fanout', 1, 95, 1000), load('publish-fanout', 4, 70, 1300), load('ongoing-read-history-1000000', 1, 3900, null, read(100, 'consumer_queues_ongoing_aggregate')), recovery('recover-crash-terminate', 120)] };
  const again = compareReports(reference, [report, rerun]);
  assert.deepEqual(cell('publish-fanout 1', again).flags, []);
  assert.deepEqual(cell('publish-fanout 1', again).reports.map(report => report.rate), [70, 95]);
  assert.deepEqual(cell('publish-fanout 4', again).flags, ['errors 2']);
  assert.deepEqual(cell('ongoing-read-history-1000000 1', again).flags, ['plan aggregate: consumer_queues_ongoing -> consumer_queues_ongoing_aggregate']);
  assert.deepEqual(cell('recover-crash-terminate 1', again).flags, []);
  assert.deepEqual(cell('append-failing 1', again).reports.map(Boolean), [true, false]);
  // A plans-only report has no writers: its plans are compared with the fewest writers.
  const plans = { measurements: [{ workload: { name: 'ongoing-read-history-1000000' }, variant: 'check', writers: 0, repetition: 1, ...read(130) }] };
  const planned = cell('ongoing-read-history-1000000 1', compareReports(reference, plans));
  assert.equal(planned.plans_only, true);
  assert.deepEqual(planned.flags, ['buffers aggregate +30%']);
  assert.equal(planned.reports[0].rate, null);
  assert.throws(() => compareReports(reference, { status: 'complete' }), /report 1 is not a capacity report/);
  assert.throws(() => compareReports({ status: 'failed' }, report), /the reference is not a capacity report/);
});

// One cell, publish-fanout with 1 writer. The report is 30 % slower and uses 50 % more CPU for
// each event, so a valid cell has both margin flags.
const validityLoad = (flags, changes = {}) => ({ workload: { name: 'publish-fanout', failing: false }, variant: 'check', writers: 1, repetition: 1, committed_events_per_second: 100,
  database_cpu_usec_per_event: 1000, latency: { p95_ms: 2, p99_ms: 3 }, sql_errors: 0, consumer_errors: 0, ...flags ? { flags } : {}, ...changes });
const slower = (flags, changes = {}) => validityLoad(flags, { committed_events_per_second: 70, database_cpu_usec_per_event: 1500, ...changes });
const validityCell = (reference, reports) =>
{
  const result = compareReports({ measurements: [reference].flat() }, [reports].flat().map(rows => ({ measurements: [rows].flat() })));
  return { result, cell: result.cells[0], notValid: cellMetrics.filter(metric => !result.cells[0].validity[metric].valid) };
};

test('each flag that the capacity run sets has a validity rule', () =>
{
  const set = [...readFileSync(new URL('./capacity.js', import.meta.url), 'utf8').matchAll(/flags\.push\(['"](\w+)['"]\)/gu)].map(match => match[1]);
  assert.deepEqual([...new Set(set)].sort(), Object.keys(flagRules).sort());
  for (const metrics of Object.values(flagRules)) assert.ok(metrics.every(metric => cellMetrics.includes(metric)));
  assert.ok(judgedMetrics.every(metric => cellMetrics.includes(metric)));
});

test('a cell with no flags is valid in each metric, and is judged', () =>
{
  // No `flags` field, as in a report that records none, and an empty list.
  for (const flags of [null, []])
  {
    const { result, cell, notValid } = validityCell(validityLoad(flags), slower(flags));
    assert.deepEqual(notValid, []);
    assert.deepEqual(cell.validity, { rate: { valid: true, reasons: [] }, cpu_usec_per_event: { valid: true, reasons: [] }, p95_ms: { valid: true, reasons: [] }, p99_ms: { valid: true, reasons: [] } });
    assert.deepEqual(cell.flags, ['rate -30%', 'cpu/event +50%']);
    assert.deepEqual(cell.not_valid, []);
    assert.deepEqual(result.not_valid, []);
    assert.equal(notValidText(cell), '');
    assert.deepEqual([cell.reference.p99_ms, cell.reports[0].p99_ms], [3, 3]);
  }
  // A recovery records no flags: its time is valid.
  const recovery = ms => ({ kind: 'recovery', workload: { name: 'recover-crash-terminate' }, variant: 'check', writers: 1, repetition: 1, recovered: true, recovery_ms: ms, sql_errors: 0, consumer_errors: 0 });
  const recovered = compareReports({ measurements: [recovery(110)] }, { measurements: [recovery(300)] });
  assert.deepEqual(recovered.cells[0].validity, { recovery_ms: { valid: true, reasons: [] } });
  assert.deepEqual(recovered.cells[0].flags, ['recovery 2.7x']);
  assert.deepEqual(recovered.not_valid, []);
});

// The metrics that each flag makes not valid, and the margin flags that stay.
const flagCases = [
  ['generator_limited', ['rate', 'cpu_usec_per_event', 'p95_ms', 'p99_ms'], []],
  ['generator_allocation_limited', ['rate', 'cpu_usec_per_event', 'p95_ms', 'p99_ms'], []],
  ['explain_pass', ['rate', 'cpu_usec_per_event', 'p95_ms', 'p99_ms'], []],
  ['seed_statistics_lost', ['rate', 'cpu_usec_per_event', 'p95_ms', 'p99_ms'], []],
  ['pacer_not_running', ['rate', 'cpu_usec_per_event', 'p95_ms', 'p99_ms'], []],
  ['database_resource_counters_unavailable', ['cpu_usec_per_event', 'p95_ms', 'p99_ms'], ['rate -30%']],
  ['cpu_quota_saturated', ['p95_ms', 'p99_ms'], ['rate -30%', 'cpu/event +50%']],
  ['insufficient_p95_samples', ['p95_ms'], ['rate -30%', 'cpu/event +50%']],
  ['insufficient_p99_samples', ['p99_ms'], ['rate -30%', 'cpu/event +50%']],
  ['pace_window_exceeded', [], ['rate -30%', 'cpu/event +50%']],
  ['pace_delivered_below_90_percent', [], ['rate -30%', 'cpu/event +50%']],
  ['log_count_differs', [], ['rate -30%', 'cpu/event +50%']],
  ['drain_abandoned', [], ['rate -30%', 'cpu/event +50%']],
  ...['proxy_in_path', 'lifecycle_count_failed', 'lifecycle_report_failed', 'no_cpuset', 'generator_not_reserved', 'generator_list_changed'].map(flag => [flag, [], ['rate -30%', 'cpu/event +50%']]),
  // A flag with no rule: no decision exists, so no metric is valid.
  ['a_new_flag', ['rate', 'cpu_usec_per_event', 'p95_ms', 'p99_ms'], []],
];

test('the test of the flags has each flag with a rule', () =>
{
  assert.deepEqual(flagCases.map(([flag]) => flag).sort(), [...Object.keys(flagRules), 'a_new_flag'].sort());
});

for (const [flag, expected, flags] of flagCases)
{
  test(`the flag ${flag} makes these metrics not valid: ${expected.join(', ') || 'none'}`, () =>
  {
    // The flag in the report, in the reference, and in one of three samples of the reference.
    const sides = [[validityLoad([]), slower([flag]), 'report 1'], [validityLoad([flag]), slower([]), 'the reference'],
      [[validityLoad([]), validityLoad([flag]), validityLoad([])], slower([]), 'the reference']];
    for (const [reference, report, side] of sides)
    {
      const { result, cell, notValid } = validityCell(reference, report);
      // A metric that is not valid gets no change and no margin flag: it is not a regression.
      assert.deepEqual({ side, notValid, flags: cell.flags }, { side, notValid: expected, flags });
      for (const metric of expected) assert.deepEqual(cell.validity[metric].reasons, [`${flag} in ${side}`]);
      assert.equal(cell.reports[0].rate_change === null, expected.includes('rate'));
      assert.equal(cell.reports[0].cpu_change === null, expected.includes('cpu_usec_per_event'));
      // It is not clean: the cell is in not_valid when a judged metric is not valid.
      assert.deepEqual(cell.not_valid, expected.filter(metric => judgedMetrics.includes(metric)));
      assert.equal(result.not_valid.length, expected.some(metric => judgedMetrics.includes(metric)) ? 1 : 0);
      // The values stay in the result.
      assert.deepEqual([cell.reference.rate, cell.reports[0].rate, cell.reports[0].cpu_usec_per_event], [100, 70, 1500]);
    }
  });
}

test('a cell with different flags on each side: each metric has its own reasons', () =>
{
  const { result, cell } = validityCell(validityLoad(['cpu_quota_saturated']), slower(['database_resource_counters_unavailable', 'insufficient_p99_samples'], { database_cpu_usec_per_event: null, sql_errors: 2 }));
  assert.deepEqual(cell.validity, {
    rate: { valid: true, reasons: [] },
    cpu_usec_per_event: { valid: false, reasons: ['database_resource_counters_unavailable in report 1'] },
    p95_ms: { valid: false, reasons: ['cpu_quota_saturated in the reference', 'database_resource_counters_unavailable in report 1'] },
    p99_ms: { valid: false, reasons: ['cpu_quota_saturated in the reference', 'database_resource_counters_unavailable in report 1', 'insufficient_p99_samples in report 1'] } });
  // The valid rate is judged, and the errors count with each flag.
  assert.deepEqual(cell.flags, ['rate -30%', 'errors 2']);
  assert.deepEqual(cell.hard, ['errors 2']);
  assert.deepEqual(cell.not_valid, ['cpu_usec_per_event']);
  assert.deepEqual(result.flagged, [cell]);
  assert.deepEqual(result.not_valid, [cell]);
  assert.equal(notValidText(cell), 'database_resource_counters_unavailable in report 1 (cpu/event, p95, p99); cpu_quota_saturated in the reference (p95, p99); insufficient_p99_samples in report 1 (p99)');
});

test('a rerun does not make a metric valid, and a cell with one side or with plans only is not judged', () =>
{
  // The first report has the flag. The rerun is valid and slow, but the rate gets no verdict.
  const rerun = validityCell(validityLoad([]), [slower(['generator_limited']), slower([])]);
  assert.deepEqual(rerun.cell.validity.rate, { valid: false, reasons: ['generator_limited in report 1'] });
  assert.deepEqual(rerun.cell.flags, []);
  assert.deepEqual(rerun.cell.reports.map(report => report.rate_change), [null, null]);
  assert.deepEqual(rerun.cell.not_valid, ['rate', 'cpu_usec_per_event']);
  assert.equal(notValidText(rerun.cell), 'generator_limited in report 1 (rate, cpu/event, p95, p99)');
  // A cell that only the report has: its validity shows, but no metric is judged.
  const alone = compareReports({ measurements: [] }, { measurements: [slower(['generator_limited'])] });
  assert.equal(alone.cells[0].validity.rate.valid, false);
  assert.deepEqual([alone.cells[0].not_valid, alone.not_valid], [[], []]);
  // A plans-only report has no rate to judge, also when the reference has the flag.
  const plans = compareReports({ measurements: [validityLoad(['generator_limited'])] }, { measurements: [{ workload: { name: 'publish-fanout' }, variant: 'check', writers: 0, repetition: 1, flags: [] }] });
  assert.equal(plans.cells[0].plans_only, true);
  assert.deepEqual([plans.cells[0].not_valid, plans.not_valid], [[], []]);
});

test('the cache volume has no suffix by default, and the suffix of BENCH_CACHE with it', () =>
{
  assert.equal(cacheVolumeName('0123456789ab'), 'eventlog-bench-0123456789ab');
  assert.equal(cacheVolumeName('0123456789ab', null), 'eventlog-bench-0123456789ab');
  assert.equal(cacheVolumeName('0123456789ab', 'cpu-6_14'), 'eventlog-bench-0123456789ab-cpu-6_14');
  assert.notEqual(cacheVolumeName('0123456789ab', 'cpu-6_14'), cacheVolumeName('0123456789ab', 'cpu-7_15'));
});

test('the independent workloads permit up to 16 writers; the fixed aggregates permit 4 (RFC 0065)', () =>
{
  const only = name => ['--profile', 'capacity', '--only', name];
  assert.deepEqual(capacityOptions([...only('lifecycle-independent'), '--writers', '1,8,16']).writers, [1, 8, 16]);
  assert.deepEqual(capacityOptions([...only('append-independent,lifecycle-independent'), '--writers', '16']).writers, [16]);
  assert.throws(() => capacityOptions([...only('lifecycle-independent'), '--writers', '17']), /between 1 and 16/u);
  assert.throws(() => capacityOptions([...only('append-distinct'), '--writers', '8']), /between 1 and 4 \(up to 16 only with independent workloads\)/u);
  assert.throws(() => capacityOptions([...only('append-independent,append-distinct'), '--writers', '8']), /between 1 and 4/u);
  assert.throws(() => capacityOptions(['--profile', 'capacity', '--writers', '8']), /between 1 and 4/u);
  // Opt-in: the default runs do not change.
  assert.ok(!workloads('capacity').some(test => test.independent));
  const lifecycle = workloads('capacity', ['lifecycle-independent'])[0];
  assert.deepEqual([lifecycle.groups, lifecycle.consumersPerGroup, lifecycle.distinctGroups, lifecycle.lifecycle, lifecycle.publish], [16, 1, true, true, true]);
  assert.equal(workloads('capacity', ['append-independent'])[0].publish, false);
});

test('the options of the open loop and their refusals (RFC 0065)', () =>
{
  const base = ['--profile', 'capacity', '--only', 'lifecycle-independent', '--writers', '8'];
  assert.deepEqual(capacityOptions([...base, '--rates', '50,100,100', '--hold-seconds', '600', '--warm-seconds', '60', '--control', '25,closed', '--queue', '0']),
    { ...capacityOptions(base), rates: [50, 100, 100], holdSeconds: 600, warmSeconds: 60, control: [25, 'closed'], queue: 0, lifecycleRows: 100000, pilot: false });
  assert.deepEqual(capacityOptions(base).rates, null);
  assert.deepEqual(capacityOptions([]).control, []);
  for (const [args, message] of [
    [[...base.slice(0, 4), '--writers', '4,8', '--rates', '50'], /one writer count/u],
    [['--profile', 'capacity', '--only', 'append-distinct', '--rates', '50'], /own aggregates/u],
    [['--rates', '50'], /own aggregates/u],
    [[...base, '--rates', '0'], /rates must be/u],
    [[...base, '--rates', '50,x'], /rates must be/u],
    [[...base, '--rates', '50', '--hold-seconds', '0'], /hold-seconds must be/u],
    [[...base, '--rates', '50', '--warm-seconds', '601'], /warm-seconds must be/u],
    [[...base, '--rates', '50', '--control', 'open'], /control must be/u],
    [[...base, '--rates', '50', '--queue', '1.5'], /queue must be/u],
    [[...base, '--hold-seconds', '600'], /need rates/u],
    [[...base, '--lifecycle-rows', '10'], /lifecycle-rows need rates/u],
    [[...base, '--rates', '50', '--lifecycle-rows', '1.5'], /lifecycle-rows must be/u],
    [[...base, '--queue', '10', '--control', 'closed'], /control, queue need rates/u],
    [[...base, '--pilot'], /pilot need rates/u],
  ]) assert.throws(() => capacityOptions(args), message, JSON.stringify(args));
  assert.deepEqual(openOptions({}, { independent: false, writers: [1] }), { rates: null, holdSeconds: null, warmSeconds: null, control: [], queue: null, lifecycleRows: null, pilot: false });
});

test('a pilot has no committed value of another profile, and a measured run has each (item 22)', () =>
{
  const args = ['--profile', 'quick', '--only', 'lifecycle-independent', '--writers', '16', '--rates', '400,960', '--hold-seconds', '120', '--cpuset', '4-6,12-14', '--memory', '4', '--cgroup-parent', 'bench.slice'];
  const refusals = options =>
  {
    const { limits, reference } = openRules(options.pilot);
    return openRefusals({ limits, reference, control: options.control, run: { ...options.limits, generator: '7,15' } });
  };
  const measured = capacityOptions(args), pilot = capacityOptions([...args, '--pilot']);
  assert.deepEqual(openRules(measured.pilot), { criteria: steadyState, limits: disturbanceLimits, reference: controlReference, lagLimit: scheduleLagLimit });
  // The control, the two CPU pairs and the profile of the S2 reference.
  assert.equal(refusals(measured).length, 4);
  assert.deepEqual(refusals(pilot), []);
  const rules = openRules(pilot.pilot);
  assert.equal(isPilot(rules.criteria), true);
  assert.deepEqual(rules.limits, { s1: null, s2: null, s3: null, s4: null });
  assert.deepEqual(rules.reference, { type: null, cpu_per_event: null });
  assert.equal(rules.lagLimit, scheduleLagLimit, 'the limit of the generator stays');
});

test('the criteria and the signal limits have the values of the pilot at the new seeds (RFC 0065)', () =>
{
  assert.deepEqual(steadyState, { duration_seconds: 600, backlog_growth: 5 / 600, commit_p99_ms: 1000, finalization_p99_ms: 5000, errors: 1 / 600 });
  assert.deepEqual(disturbanceLimits, { s1: { '4,12': 0.17, '5,13': 0.98 }, s2: 0.07, s3: { write_bytes: 31989760, write_ops: 920 }, s4: 0.05 });
  assert.equal(scheduleLagLimit, 3.19);
  assert.deepEqual(controlReference, { type: 101, cpu_per_event: 4392.8, profile: { logical_cpus: 2, cpu_quota: null, memory_gib: 1 } });
});

test('the values pass the quiet pilot holds 2, 3 and 4 at 0.5K and fail the holds at 1.2K (RFC 0065)', () =>
{
  const held = { duration_seconds: 600, backlog_growth: -0.0000014, commit_p99_ms: 14.2, finalization_p99_ms: 26.2, errors: 0 };
  // Hold 2 is nearest to a limit: its finalization p99 is 1,889 ms. Hold 4 is as hold 3.
  assert.equal(verdict({ duration_seconds: 600, backlog_growth: -0.0004, commit_p99_ms: 28.9, finalization_p99_ms: 1889, errors: 0 }, steadyState).passed, true);
  assert.equal(verdict({ duration_seconds: 600, backlog_growth: -0.0000009, commit_p99_ms: 13.6, finalization_p99_ms: 26.2, errors: 0 }, steadyState).passed, true);
  const overload = { duration_seconds: 120, backlog_growth: 0.41, commit_p99_ms: 3897.1, finalization_p99_ms: 70720.5, errors: 0.66 };
  assert.equal(verdict(held, steadyState).passed, true);
  assert.deepEqual(verdict(overload, steadyState).failed, ['duration_seconds', 'backlog_growth', 'commit_p99_ms', 'finalization_p99_ms', 'errors']);
  assert.deepEqual(verdict({ ...held, errors: 2 / 600 }, steadyState).failed, ['errors']);
});

test('make bench-compare ignores the open-loop holds', () =>
{
  const row = (kind, rate) => ({ kind, workload: { name: 'append-independent' }, variant: 'check', writers: 1, repetition: 1, flags: [], committed_events_per_second: rate, database_cpu_usec_per_event: 100, latency: { p95_ms: 1, p99_ms: 1 } });
  const closed = compareReports({ measurements: [row(undefined, 100)] }, { measurements: [row(undefined, 100)] });
  const mixed = compareReports({ measurements: [row(undefined, 100), row('open', 5)] }, { measurements: [row(undefined, 100), row('open', 900)] });
  assert.deepEqual(mixed, closed);
  assert.throws(() => compareReports({}, { measurements: [] }), /the reference is not a capacity report/u);
});
