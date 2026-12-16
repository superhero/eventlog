import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capacityOptions, workloads, percentiles, measuredTotals, cpuPerEvent, planNumbers, windowMaximum, paceDelivery, compareReports, statsDelta, commitsBySecond, planShape, planShapes, effectiveAllocation, cpuUse, reportCompatibility } from './capacity-core.js';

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

test('the change of the statistics across a window, and the commits in each second', () =>
{
  const before = { consumer_queues: { seq_scan: 3, idx_scan: 10, reltuples: 0, relpages: 0, last_autoanalyze: null } };
  const after = { consumer_queues: { seq_scan: 5, idx_scan: 40, reltuples: 120, relpages: 2, last_autoanalyze: new Date(1500) } };
  assert.deepEqual(statsDelta(before, after, 1000, 2000), { consumer_queues: { seq_scan: 2, idx_scan: 30, reltuples: [0, 120], relpages: [0, 2], autoanalyzed_in_window: true } });
  assert.equal(statsDelta(after, after, 2000, 3000).consumer_queues.autoanalyzed_in_window, false);
  assert.deepEqual(statsDelta({}, { consumer_queues_due: { idx_scan: 4 } }, 0, 1), { consumer_queues_due: { idx_scan: 4 } });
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
