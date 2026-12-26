import { parseArgs } from 'node:util';
import { compare } from './backlog.js';
import { cpuList, cpuQuota, expand, memorySize, sliceName } from './environment.js';

// The limits of the database container without CPUSET, CPU or MEMORY.
export const databaseLimits = { cpu: 0.5, memoryGiB: 1 };

// Forced modes of a run, to find what switches a cell between two costs (RFC 0036, OL3).
export const probes = ['no-autovacuum', 'analyze-at-1s', 'force-generic-plan', 'force-custom-plan'];

export function capacityOptions(args)
{
  const { values } = parseArgs({ args, options: {
    profile: { type: 'string', default: 'smoke' },
    seconds: { type: 'string' }, writers: { type: 'string' }, repetitions: { type: 'string' },
    output: { type: 'string' }, 'max-seconds': { type: 'string' }, only: { type: 'string' }, 'print-volume': { type: 'boolean' }, cache: { type: 'string' },
    variant: { type: 'string' }, 'plans-only': { type: 'boolean' }, 'random-page-cost': { type: 'string' }, jobs: { type: 'boolean' },
    explain: { type: 'boolean' }, probe: { type: 'string' }, 'autoanalyze-offset-ms': { type: 'string' },
    cpuset: { type: 'string' }, 'cgroup-parent': { type: 'string' }, cpu: { type: 'string' }, memory: { type: 'string' },
    rates: { type: 'string' }, 'hold-seconds': { type: 'string' }, 'warm-seconds': { type: 'string' }, control: { type: 'string' }, queue: { type: 'string' },
    'lifecycle-rows': { type: 'string' }, pilot: { type: 'boolean' },
  } });
  if (!['smoke', 'quick', 'capacity', 'history'].includes(values.profile)) throw new Error('profile must be smoke, quick, capacity or history');
  const smoke = values.profile === 'smoke';
  // quick runs before a merge: the capacity workloads below 10,000,000 rows, once each, with
  // 1 and 4 writers. It finds errors and large regressions against the last full run
  // (make bench-compare). The capacity profile repeats each cell three times, with 1, 2 and 4
  // writers, for the spread an A/B decision needs (SOP 0006).
  const quick = values.profile === 'quick';
  const number = (name, fallback, min, max) =>
  {
    const value = Number(values[name] ?? fallback);
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}`);
    return value;
  };
  const writers = [...new Set((values.writers ?? (smoke ? '1,2' : quick ? '1,4' : '1,2,4')).split(',').map(Number))];
  // More than 4 writers only when each writer has its own aggregate: each named workload is
  // independent (RFC 0065). The fixed aggregates would add contention.
  const independent = Boolean(values.only) && workloads(values.profile, values.only.split(',')).every(test => test.independent);
  const maxWriters = independent ? 16 : 4;
  if (!writers.length || writers.some(value => !Number.isInteger(value) || value < 1 || value > maxWriters)) throw new Error(`writers must be integers between 1 and ${maxWriters}${independent ? '' : ' (up to 16 only with independent workloads)'}`);
  const repetitions = number('repetitions', smoke || quick ? 1 : 3, 1, 3);
  if (!Number.isInteger(repetitions)) throw new Error('repetitions must be an integer');
  const only = values.only ? values.only.split(',') : null;
  // check runs the closed-connection check (RFC 0026), none replaces it with one that finds
  // nothing. no-aggregates drops the trigger of the aggregates projection in the run database
  // (RFC 0055, step 4). Each repetition runs every named variant, in alternating order.
  const variants = [...new Set((values.variant ?? 'check').split(','))];
  if (variants.some(variant => !['check', 'none', 'no-aggregates'].includes(variant))) throw new Error('variant must be check, none or no-aggregates');
  // Names are checked here, so a typing error fails before a database is created.
  if (only) workloads(values.profile, only);
  // Without the pacer job, paced work waits for the next publication or confirmation, so the
  // window and the delivery would not measure the pace (RFC 0035).
  if (only && !values.jobs && workloads(values.profile, only).some(test => test.paces)) throw new Error('a paced workload needs --jobs (JOBS=1): the pacer job assigns its waiting work');
  // A prefetch workload sets its own writers, rounds and window, and its report compares its own
  // designs (RFC 0069, question 8). It runs alone, so an option never has two meanings in one run.
  const prefetch = only ? workloads(values.profile, only).filter(test => test.prefetch) : [];
  if (prefetch.length)
  {
    if (prefetch.length < only.length) throw new Error('a prefetch workload runs only with other prefetch workloads');
    const refused = ['writers', 'seconds', 'variant', 'explain', 'probe', 'rates', 'plans-only'].filter(name => values[name] !== undefined);
    if (refused.length) throw new Error(`the prefetch workloads do not use ${refused.join(', ')}`);
  }
  if (values.probe !== undefined && !probes.includes(values.probe)) throw new Error(`probe must be ${probes.join(', ')}`);
  // BENCH_CACHE gives a run its own volume, so runs at the same time never share a database.
  if (values.cache !== undefined && !/^[a-z0-9][a-z0-9_.-]{0,39}$/u.test(values.cache)) throw new Error('cache must be 1 to 40 characters: a-z, 0-9, _, . and -, first a letter or a digit');
  const seconds = number('seconds', smoke ? 1 : 5, 0.2, 15);
  // A set time for one ANALYZE of the queue, in ms from the start of the window. Only with
  // no-autovacuum, so that no other analyze occurs in the window (RFC 0036, OL3).
  const offset = values['autoanalyze-offset-ms'];
  if (offset !== undefined && values.probe !== 'no-autovacuum') throw new Error('autoanalyze-offset-ms needs --probe no-autovacuum');
  if (offset !== undefined && (!/^\d+$/.test(offset) || Number(offset) < 1 || Number(offset) >= seconds * 1000)) throw new Error(`autoanalyze-offset-ms must be an integer from 1 to less than the window of ${seconds * 1000} ms`);
  // Null keeps the server setting.
  const randomPageCost = values['random-page-cost'] === undefined ? null : number('random-page-cost', null, 0.1, 100);
  // The database container (RFC 0061): CPUSET gives it those CPUs and no quota, unless CPU is
  // also set.
  const cpuset = cpuList(values.cpuset ?? null);
  const limits = { cpu: cpuQuota(values.cpu ?? null, cpuset, databaseLimits.cpu), memoryGiB: memorySize(values.memory ?? null, databaseLimits.memoryGiB), cpuset, cgroupParent: sliceName(values['cgroup-parent'] ?? null) };
  const open = openOptions(values, { independent, writers });
  return { ...open, profile: values.profile, seconds, writers, repetitions,
    maxSeconds: number('max-seconds', smoke ? 180 : quick ? 3600 : 7200, 30, 7200), output: values.output, only, variants, printVolume: values['print-volume'] ?? false,
    cache: values.cache ?? null, plansOnly: values['plans-only'] ?? false, randomPageCost, jobs: values.jobs ?? false, explain: values.explain ?? false, probe: values.probe ?? null,
    autoanalyzeOffsetMs: offset === undefined ? null : Number(offset), limits };
}

// The time of the ANALYZE of the queue in the window, in ms from its start, or null for none.
export function analyzeOffset(options)
{
  if (options.probe === 'analyze-at-1s') return 1000;
  return options.autoanalyzeOffsetMs ?? null;
}

// The ms to wait more before the ANALYZE, 0 when the offset has passed. A timer can fire up to
// 1 ms before its time on the clock of performance.now(). Thus the caller calls this function
// again after each wait, and starts the ANALYZE when the value is 0.
export function analyzeWait(elapsedMs, offsetMs)
{
  return elapsedMs >= offsetMs ? 0 : Math.ceil(offsetMs - elapsedMs);
}

// The workloads that get option A of RFC 0036 (OL3): the three cells that stage 4 measured.
// The check of option A on other reseeded workloads found lifecycle-independent slower with
// it, so its rule narrowed option A to these cells (RFC 0036, "OL3: narrowing of option A").
const statisticsWorkloads = ['publish-single-group', 'publish-fanout', 'publish-patterns-10000'];

// The rows for each group that give consumer_queues of a seed the statistics of a queue with
// work (RFC 0036, OL3, option A): 1000, about the rows of one window, for a workload of
// statisticsWorkloads with live consumers and no queue rows. Otherwise 0: the seed keeps its
// own statistics.
export function queueStatisticsRows(test)
{
  return statisticsWorkloads.includes(test.name) && !test.backlog && (test.members?.length || test.consumersPerGroup) ? 1000 : 0;
}

// The use-time check of option A (RFC 0036, OL3, item 9): the copy of a seed of
// queueStatisticsRows must start with the pages and the statistics of a queue with work.
// Before the fix, autovacuum removed them from the template about a minute after its build.
// STATISTICS has the reltuples and the relpages of consumer_queues in the copy. The result is
// the flag seed_statistics_lost, or null.
export function seedStatisticsFlag(test, statistics)
{
  if (!queueStatisticsRows(test)) return null;
  return Number(statistics?.reltuples) > 0 && Number(statistics?.relpages) > 0 ? null : 'seed_statistics_lost';
}

// The name of the cache volume of a structure: the hash, and the suffix of BENCH_CACHE if it is
// set. Each name gives its own PostgreSQL data directory.
export function cacheVolumeName(hash, cache = null)
{
  return `eventlog-bench-${hash}${cache ? `-${cache}` : ''}`;
}

// The options of the open loop (RFC 0065). RATES gives the rates of the holds, in events per
// second, with one writer count and independent workloads only. HOLD and WARM give the held span
// and the warm-up in seconds, CONTROL the S2 controls (a rate or closed), and QUEUE the size of
// the queue (default: the arrivals of 1 s). --lifecycle-rows gives the largest number of
// coordination rows that a hold reads for its full lifecycle report (default LIFECYCLE_ROWS); the
// two log rates always come from a count in SQL. --pilot (PILOT=1) only records (openRules). Without
// RATES, the other options are refused.
export function openOptions(values, { independent, writers })
{
  const names = ['hold-seconds', 'warm-seconds', 'control', 'queue', 'lifecycle-rows', 'pilot'];
  if (values.rates === undefined)
  {
    const given = names.filter(name => values[name] !== undefined);
    if (given.length) throw new Error(`${given.join(', ')} need rates (RATES)`);
    return { rates: null, holdSeconds: null, warmSeconds: null, control: [], queue: null, lifecycleRows: null, pilot: false };
  }
  if (!independent) throw new Error('rates need workloads with their own aggregates: ONLY=append-independent or lifecycle-independent');
  if (writers.length !== 1) throw new Error('rates need one writer count');
  const rates = values.rates.split(',').map(Number);
  if (rates.some(rate => !Number.isFinite(rate) || rate <= 0 || rate > 100000)) throw new Error('rates must be numbers above 0 and at most 100000');
  const seconds = (name, min, max) =>
  {
    if (values[name] === undefined) return null;
    const value = Number(values[name]);
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}`);
    return value;
  };
  const control = values.control === undefined ? [] : values.control.split(',').map(item => item === 'closed' ? 'closed' : Number(item));
  if (control.some(item => item !== 'closed' && !(Number.isFinite(item) && item > 0 && item <= 100000))) throw new Error('control must be closed or rates above 0');
  const queue = values.queue === undefined ? null : Number(values.queue);
  if (queue !== null && !(Number.isInteger(queue) && queue >= 0 && queue <= 1000000)) throw new Error('queue must be an integer between 0 and 1000000');
  const lifecycleRows = values['lifecycle-rows'] === undefined ? LIFECYCLE_ROWS : Number(values['lifecycle-rows']);
  if (!(Number.isInteger(lifecycleRows) && lifecycleRows >= 0 && lifecycleRows <= 10000000)) throw new Error('lifecycle-rows must be an integer between 0 and 10000000');
  return { rates, holdSeconds: seconds('hold-seconds', 1, 3600), warmSeconds: seconds('warm-seconds', 0, 600), control, queue, lifecycleRows, pilot: values.pilot ?? false };
}

// The default limit of the coordination rows of the full lifecycle report of a hold: a hold of
// 600 s at 300 events/s has about 600,000 rows, which the generator must not read during a run.
export const LIFECYCLE_ROWS = 100000;

// The steady-state criteria of an open-loop hold and the limits of the disturbance signals
// (RFC 0065). disturbanceLimits.s1 has one limit for each CPU pair, { <pair>: limit }. The pilot
// proposes them with pilotSignalLimits in qa/capacity-open.js. Null only records, as GATE_LIMIT
// does. The pilot proposes the values, and a commit sets them before the measured run (SOP 0006).
// The values are from the pilot at the new seeds (RFC 0065, "Pilot at the new seeds", runs
// 45f0f86b, 8df7a21b and aaea787c). The coordinator set them under the statement of the developer
// of 2026-12-23 (RFC 0065, "Steady-state criteria"), and the developer has not reviewed them. The
// growth and the errors are their floors, the finalization limit and the statement timeout
// divided by the held span of 600 s.
export const steadyState = { duration_seconds: 600, backlog_growth: 5 / 600, commit_p99_ms: 1000, finalization_p99_ms: 5000, errors: 1 / 600 };
export const disturbanceLimits = { s1: { '4,12': 0.17, '5,13': 0.98 }, s2: 0.07, s3: { write_bytes: 31989760, write_ops: 920 }, s4: 0.05 };
export const scheduleLagLimit = 3.19;
// The reference of S2: the control type that the pilot keeps, and the median database CPU time
// for each event of its quiet controls (controlLimits in qa/capacity-open.js). Null in the pilot:
// a control then records its CPU time with no ratio. profile is the database of the pilot: 2
// logical CPUs, no CPU quota and 1 GiB. A run of another profile has no reference (item 22).
export const controlReference = { type: 101, cpu_per_event: 4392.8, profile: { logical_cpus: 2, cpu_quota: null, memory_gib: 1 } };

// The rules of an open-loop run (RFC 0065). A measured run uses the committed values, which are from
// one profile. With --pilot (PILOT=1), no criterion, no signal limit and no S2 reference applies:
// each hold only records, so a run of another profile has no verdict and no lower bound (RFC 0065,
// "CPU and RAM profiles"). The limit of the schedule lag stays, because it is a limit of the
// generator, not of the database.
export function openRules(pilot)
{
  if (!pilot) return { criteria: steadyState, limits: disturbanceLimits, reference: controlReference, lagLimit: scheduleLagLimit };
  const none = values => Object.fromEntries(Object.keys(values).map(name => [name, null]));
  return { criteria: none(steadyState), limits: none(disturbanceLimits), reference: { type: null, cpu_per_event: null }, lagLimit: scheduleLagLimit };
}

// The CPUs that the database can use, from its cgroup counters: the quota in CPUs (null for
// no quota) and the logical CPUs of its list. A counter that is not known gives the value that
// was asked.
export function effectiveAllocation(counters, limits)
{
  const quota = counters?.cpu_max === undefined || counters?.cpu_max === null ? limits.cpu ?? null : counters.cpu_max === 'max' ? null : counters.cpu_max;
  const cpus = expand(counters?.cpuset_effective ?? limits.cpuset ?? null);
  return { cpu_quota: quota, cpus: cpus === null ? null : cpus.join(','), logical_cpus: cpus === null ? null : cpus.length };
}

// The CPU use of the database between two samples, each with its own time (at_ms) and the
// CPU counters of its cgroup. CPU seconds per second count logical CPUs, not cores: the two
// threads of one core do less work than two cores. The use of the quota, and its saturation
// at 95 % or more, exist only with a quota; the share of the logical CPUs only with a list.
export function cpuUse(before, after, allocation)
{
  if (!before || !after || !Number.isFinite(before.usage_usec) || !Number.isFinite(after.usage_usec) || !(after.at_ms > before.at_ms)) return null;
  const seconds = (after.at_ms - before.at_ms) / 1000;
  const perSecond = (after.usage_usec - before.usage_usec) / 1e6 / seconds;
  const quota = typeof allocation?.cpu_quota === 'number' ? allocation.cpu_quota : null;
  return { interval_seconds: seconds, cpu_seconds_per_second: perSecond, cpu_quota: quota,
    cpu_quota_utilization_percent: quota === null ? null : perSecond / quota * 100, cpu_quota_saturated: quota !== null && perSecond / quota >= 0.95,
    logical_cpus: allocation?.logical_cpus ?? null, logical_cpu_share_percent: allocation?.logical_cpus ? perSecond / allocation.logical_cpus * 100 : null,
    throttled_usec_delta: Number.isFinite(after.throttled_usec) && Number.isFinite(before.throttled_usec) ? after.throttled_usec - before.throttled_usec : null };
}


// An opt-in workload runs only when ONLY names it, so the default runs keep their meaning.
export function workloads(profile, only = null, optIn = false)
{
  if (only)
  {
    const names = workloads(profile, null, true).map(test => test.name);
    const unknown = only.filter(name => !names.includes(name));
    if (unknown.length) throw new Error(`unknown workloads in the ${profile} profile: ${unknown.join(', ')}`);
    return workloads(profile, null, true).filter(test => only.includes(test.name));
  }
  const base = { publish: true, independent: false, sharedAggregate: false, distinctGroups: false, groups: 0, consumersPerGroup: 0, backlog: 0, unfinished: null, churn: 0, stuck: false, members: null, recover: null, ending: null, paddingBytes: 128, failing: false, lifecycle: false, read: null, quiet: false, patterns: 0, paces: null, timeline: false, prefetch: null, optIn: false, repetitions: 3 };
  const cases = [
    { name: 'append-distinct', publish: false },
    { name: 'append-shared', publish: false, sharedAggregate: true },
    // Every append names an event without a contract, so each call raises an error.
    { name: 'append-failing', publish: false, failing: true },
    { name: 'publish-no-subscriptions' },
    { name: 'publish-unassigned', groups: 4 },
    { name: 'publish-single-group', groups: 1, consumersPerGroup: 2 },
    { name: 'publish-fanout', groups: 4, consumersPerGroup: 2 },
    // Each aggregate also has many subscriptions of other groups, each with its own pattern,
    // and none of them match: the cost of matching at publication (RFC 0038).
    ...[100, 1000, 10000].map(patterns => ({ name: `publish-patterns-${patterns}`, groups: 1, consumersPerGroup: 2, patterns })),
    // Each writer's aggregate has its own group, so writers never wait for each other's group
    // lock. Each publication does the same work as in publish-single-group (RFC 0019).
    { name: 'publish-distinct-groups', groups: 4, consumersPerGroup: 2, distinctGroups: true },
    // Queue history grows with every publication, so the sizes reach far beyond a test run.
    { name: 'publish-history-1000', groups: 1, consumersPerGroup: 2, backlog: 1000 },
    { name: 'publish-history-10000', groups: 1, consumersPerGroup: 2, backlog: 10000 },
    { name: 'publish-history-100000', groups: 1, consumersPerGroup: 2, backlog: 100000 },
    { name: 'publish-history-1000000', groups: 1, consumersPerGroup: 2, backlog: 1000000 },
    // At this size the queue indexes no longer fit in the database's memory. Each seed takes
    // minutes, so it runs once.
    { name: 'publish-history-10000000', groups: 1, consumersPerGroup: 2, backlog: 10000000, repetitions: 1 },
    // Each event is published, confirmed and finalized: the writes of the whole lifecycle.
    // One consumer, which confirms and finalizes each event when it is notified. The writer
    // waits until the event is finalized.
    { name: 'lifecycle-history-1000', groups: 1, consumersPerGroup: 1, backlog: 1000, lifecycle: true },
    { name: 'lifecycle-history-100000', groups: 1, consumersPerGroup: 1, backlog: 100000, lifecycle: true },
    { name: 'lifecycle-history-1000000', groups: 1, consumersPerGroup: 1, backlog: 1000000, lifecycle: true },
    { name: 'lifecycle-history-10000000', groups: 1, consumersPerGroup: 1, backlog: 10000000, lifecycle: true, repetitions: 1 },
    // Reads of the ongoing, the unconfirmed and the unassigned list, cycling through their
    // filters. Work that a consumer confirmed before its connection closed stays unfinished,
    // so the larger cases keep 1 % of the history unfinished. Half of the unfinished work
    // belongs to the live consumers, and half to a closed one. A live consumer has at most
    // one unconfirmed event in a group (RFC 0023). For the unassigned list, the closed
    // consumer's half waits for a consumer. Otherwise it is confirmed, so it is a dead letter
    // (RFC 0029).
    ...['ongoing', 'unconfirmed', 'unassigned', 'dead-letters'].flatMap(read => [
      { name: `${read}-read-history-1000000`, groups: 1, consumersPerGroup: 2, backlog: 1000000, read },
      { name: `${read}-read-history-1000000-unfinished-10000`, groups: 1, consumersPerGroup: 2, backlog: 1000000, unfinished: 10000, read },
      // Many unconfirmed rows exist only as stuck work: a closed consumer's work in a group
      // that no assignment has checked since (RFC 0027). This is its worst case.
      ...read === 'unconfirmed' ? [] : [{ name: `${read}-read-history-10000000-unfinished-100000`, groups: 1, consumersPerGroup: 2, backlog: 10000000, unfinished: 100000, read, repetitions: 1 }],
    ]).map(test => test.read === 'unconfirmed' && test.unfinished ? { ...test, name: 'unconfirmed-read-history-1000000-stuck-5000', stuck: true } : test),
    // The assignment statistics of the overview (RFC 0051), on the history of 70 days, so about
    // 10 % of the assignments are in the last 7 days. It reads the time of each event, so it is
    // side A and side B of step 3 of RFC 0056.
    { name: 'statistics-assignment-read-history-1000000', groups: 1, consumersPerGroup: 2, backlog: 1000000, read: 'statistics-assignment' },
    // Ten aggregates, each with its own group. The quiet one, capacity-0 in capacity-group-0, has
    // half of the history but only 10 unfinished rows. The nine busy ones share the other half
    // and the rest of the unfinished rows. Reads filter by the quiet and by a busy aggregate and
    // group (RFC 0033). The unconfirmed list reads stuck work, because a live consumer has at
    // most one unconfirmed event.
    ...['ongoing', 'unconfirmed', 'unassigned', 'dead-letters'].flatMap(read => [[1000000, 100000], [100000, 10000]].map(([backlog, unfinished]) => ({ name: `${read}-read-quiet-${backlog}-unfinished-${unfinished}`, groups: 10, consumersPerGroup: 2, distinctGroups: true, backlog, unfinished, quiet: true, stuck: read === 'unconfirmed', read }))),
    { name: 'publish-large-body', groups: 1, consumersPerGroup: 2, paddingBytes: 9000 },
    // Two paced groups get every event, published above their pace: 50 and 10 events in each
    // second (RFC 0035). The report gives the largest number of assignments in any window, and
    // the fraction of the pace delivered. Opt-in, and only with the pacer job (JOBS=1).
    { name: 'publish-paced', groups: 2, consumersPerGroup: 2, paces: [[50, 1], [10, 1]], timeline: true, optIn: true },
    // Each writer has its own aggregate capacity-<writer>, 1 to 16 (RFC 0065). In the lifecycle
    // workload, each aggregate has its own group with one consumer. Opt-in: the closed loop, or
    // the open loop with RATES.
    { name: 'append-independent', publish: false, independent: true, optIn: true, repetitions: 1 },
    { name: 'lifecycle-independent', groups: 16, consumersPerGroup: 1, distinctGroups: true, lifecycle: true, independent: true, optIn: true, repetitions: 1 },
    // One consumer, or two in prefetch-mixed-pair, that processes 4 events at the same time (RFC
    // 0069, question 8). Each round runs each design one time: the limits of the group are the
    // only difference. drain has a backlog, and open has random arrivals with a rate for each
    // second. The designs and the rules are in qa/capacity-prefetch.js.
    ...[
      ['short-drain', { processing: 'short', load: 'drain' }],
      ['slow-drain', { processing: 'slow', load: 'drain' }],
      ['mixed-drain', { processing: 'mixed', load: 'drain' }],
      ['short-open', { processing: 'short', load: 'open', rate: 100 }],
      ['slow-open', { processing: 'slow', load: 'open', rate: 14 }],
      ['mixed-open', { processing: 'mixed', load: 'open', rate: 45 }],
      ['mixed-pair', { processing: 'mixed', load: 'open', rate: 90 }, { consumersPerGroup: 2 }],
      ['paced', { processing: 'short', load: 'drain', designs: ['none', 'prefetch', 'strict', 'deep'] }, { paces: [[100, 1]], repetitions: 1 }],
    ].map(([name, prefetch, changes]) => ({ name: `prefetch-${name}`, groups: 1, consumersPerGroup: 1, lifecycle: true, optIn: true, ...changes,
      prefetch: { designs: ['none', 'prefetch', 'control', 'strict', 'deep'], rate: null, warm_seconds: prefetch.load === 'open' ? 3 : 2, window_seconds: prefetch.load === 'open' ? 20 : 15, rounds: 2, ...prefetch } })),
    // Each restart of a consumer leaves its offline consumer rows (ADR B05), so a group
    // collects them. The selection and the closed-connection check read the group's rows.
    { name: 'publish-churn-1000', groups: 1, consumersPerGroup: 2, churn: 1000 },
    { name: 'publish-churn-100000', groups: 1, consumersPerGroup: 2, churn: 100000 },
    { name: 'lifecycle-churn-100000', groups: 1, consumersPerGroup: 1, churn: 100000, lifecycle: true },
    // A consumer process ends while it holds an unconfirmed event, ended by the server or by
    // closing its socket (RFC 0027). In the quiet group, consumer 0 is in groups 0 and 1, with
    // consumer 2 in group 0 and consumer 1 in group 1, and only group 0 gets publications.
    ...['terminate', 'socket'].flatMap(ending => [
      { name: `recover-crash-${ending}`, groups: 1, consumersPerGroup: 2, lifecycle: true, recover: 'crash', ending },
      { name: `recover-quiet-group-${ending}`, groups: 2, consumersPerGroup: 2, distinctGroups: true, members: [[0, 2], [0, 1]], lifecycle: true, recover: 'quiet', ending },
    ]),
  ].map(test => ({ ...base, ...test }));
  if (profile === 'capacity') return optIn ? cases : cases.filter(test => !test.optIn);
  // The 10,000,000-row seeds take about 10 minutes to build for each new structure, and each
  // has a 1,000,000-row sibling on the same path. They stay in the full run.
  if (profile === 'quick') return cases.filter(test => test.backlog < 10000000 && (optIn || !test.optIn));
  if (profile === 'history') return cases.filter(test => test.backlog);
  // The smoke form of a prefetch workload has one round and a short window. It gives no decision.
  // Each paced cell can wait a minute for the pacer, so two designs fit in the time of a smoke.
  const prefetch = cases.filter(test => optIn && test.prefetch).map(test => ({ ...test, prefetch: { ...test.prefetch, warm_seconds: 1, window_seconds: 3, rounds: 1, ...test.paces ? { designs: ['prefetch', 'deep'] } : {} } }));
  return [...cases.filter(test => ['append-distinct', 'publish-no-subscriptions', 'publish-unassigned', 'publish-fanout', 'publish-history-1000', 'lifecycle-history-1000', 'ongoing-read-history-1000000', 'unconfirmed-read-history-1000000', 'unassigned-read-history-1000000', 'dead-letters-read-history-1000000', 'statistics-assignment-read-history-1000000', 'publish-churn-1000', 'recover-crash-terminate', 'recover-quiet-group-terminate'].includes(test.name))
    .map(test => test.backlog ? { ...test, name: test.name.replace(/\d+$/, '100'), backlog: 100 } : test), ...prefetch];
}

export function percentiles(values)
{
  const sorted = [...values].sort((a, b) => a - b);
  const at = fraction => sorted.length ? sorted[Math.ceil(fraction * sorted.length) - 1] : null;
  return { samples: sorted.length, p50_ms: at(0.5), p95_ms: at(0.95), p99_ms: at(0.99),
    p95_sufficient_samples: sorted.length >= 200, p99_sufficient_samples: sorted.length >= 1000 };
}

// Database CPU time for each committed event. Load from other processes slows the database,
// but it then commits fewer events in the same CPU time, so this changes far less than the
// commit rate does. Null when the counters or the events are missing.
export function cpuPerEvent(before, after, events)
{
  if (!before || !after || !events) return null;
  return (after.usage_usec - before.usage_usec) / events;
}

export function measuredTotals(events, end)
{
  const inWindow = events.filter(event => event.finished <= end);
  return { in_window_commits: inWindow.length, drain_commits: events.length - inWindow.length,
    latency: percentiles(inWindow.map(event => event.finished - event.started)) };
}

// The change of the statistics of each table or index across a window (RFC 0036, OL3). A
// number is a counter, so the change is after less before, except the size estimates, which
// keep their two values. A table that autovacuum analyzed in the window is marked, with the
// end of its last autoanalyze in ms from the start of the window.
export function statsDelta(before, after, start, end)
{
  const sizes = ['reltuples', 'relpages'];
  return Object.fromEntries(Object.entries(after).map(([name, row]) =>
  {
    const old = before[name] ?? {};
    const delta = {};
    for (const [key, value] of Object.entries(row))
    {
      if (sizes.includes(key)) delta[key] = [old[key] ?? null, value];
      else if (typeof value === 'number') delta[key] = value - (old[key] ?? 0);
    }
    const analyzed = row.last_autoanalyze ? new Date(row.last_autoanalyze).getTime() : null;
    if ('last_autoanalyze' in row)
    {
      const inWindow = analyzed !== null && analyzed >= start && analyzed <= end;
      delta.autoanalyzed_in_window = inWindow;
      delta.autoanalyzed_at_ms = inWindow ? analyzed - start : null;
    }
    return [name, delta];
  }));
}

// The commits in each second of the window, so a switch of cost inside a window shows.
export function commitsBySecond(events, start, seconds)
{
  const counts = new Array(Math.ceil(seconds)).fill(0);
  for (const event of events)
  {
    const second = Math.floor((event.finished - start) / 1000);
    if (second >= 0 && second < counts.length) counts[second] += 1;
  }
  return counts;
}

// The statement and the plan shape of one auto_explain notice without ANALYZE: the plan
// nodes with their indexes, without costs, so two plans of one statement differ only when
// the planner chose another path.
export function planShape(notice)
{
  const statement = notice.match(/Query Text: ([^\n]*)/)?.[1]?.trim() ?? null;
  const nodes = notice.split('\n').map(line => line.trim()).filter(line => line.includes('(cost='))
    .map(line => line.replace(/^->\s*/, '').replace(/\s*\(cost=.*$/, ''));
  return { statement, shape: nodes.join(' > ') };
}

// The different plan shapes of each queue statement in an explain pass, with the count and
// the first and last time of each.
export function planShapes(samples)
{
  const shapes = new Map();
  for (const { at, statement, shape } of samples)
  {
    if (!shape || !`${statement} ${shape}`.includes('consumer_queues')) continue;
    const key = `${statement}\u0000${shape}`;
    const entry = shapes.get(key) ?? { statement, shape, count: 0, first_ms: at, last_ms: at };
    entry.count += 1;
    entry.first_ms = Math.min(entry.first_ms, at);
    entry.last_ms = Math.max(entry.last_ms, at);
    shapes.set(key, entry);
  }
  return [...shapes.values()].sort((x, y) => (x.statement ?? '').localeCompare(y.statement ?? '') || y.count - x.count);
}

// The numbers of one auto_explain notice with ANALYZE, BUFFERS and TIMING: the scan of the
// queue, the buffers and removed rows of the whole plan, and its duration (RFC 0033).
export function planNumbers(notice)
{
  const lines = notice.split('\n').map(line => line.trim());
  const scan = lines.find(line => /Scan/.test(line) && line.includes('consumer_queues')) ?? null;
  // A sequential scan has no index. The statistics read has no index that leads with its filter.
  const sequential = /Seq Scan on consumer_queues/.test(scan ?? '') ? 'seq scan' : null;
  const number = (pattern, text = notice) => Number(text.match(pattern)?.[1] ?? 0);
  return {
    // A bitmap scan names its index on a line of its own.
    index: scan?.match(/using (\S+)/)?.[1] ?? (notice.match(/Bitmap Index Scan on (\S+)/) ? `bitmap ${notice.match(/Bitmap Index Scan on (\S+)/)[1]}` : sequential),
    sorted: lines.some(line => /^(->\s+)?(Incremental )?Sort\s+\(/.test(line)),
    actual_rows: scan ? number(/actual (?:time=[\d.]+\.\.[\d.]+ )?rows=([\d.]+)/, scan) : null,
    buffers: number(/Buffers: shared hit=(\d+)/) + number(/Buffers: shared (?:hit=\d+ )?read=(\d+)/),
    rows_removed: number(/Rows Removed by Filter: (\d+)/),
    // The parts of the buffers, the temporary blocks of a sort that did not fit in work_mem,
    // and the method of the first sort (RFC 0053).
    shared_hit: number(/Buffers: shared hit=(\d+)/),
    shared_read: number(/Buffers: shared (?:hit=\d+ )?read=(\d+)/),
    temp_blocks: number(/temp read=(\d+)/) + number(/temp (?:read=\d+ )?written=(\d+)/),
    sort_method: notice.match(/Sort Method: ([\w-]+(?: [\w-]+)*)/)?.[1] ?? null,
    execution_ms: /duration: [\d.]+ ms/.test(notice) ? number(/duration: ([\d.]+) ms/) : null,
  };
}

// The largest number of times, in milliseconds, in any window [t, t + seconds). The stored
// times are the recorded times of the events, so the stored times of a paced group never
// exceed the pace in such a window (RFC 0035, RFC 0056).
export function windowMaximum(times, seconds)
{
  const sorted = [...times].sort((a, b) => a - b);
  let largest = 0;
  for (let last = 0, first = 0; last < sorted.length; last++)
  {
    while (sorted[last] - sorted[first] >= seconds * 1000) first++;
    largest = Math.max(largest, last - first + 1);
  }
  return largest;
}

// One paced group's delivery: the window maximum over all its assignment times, and the
// assignments from `from` to `to`, in milliseconds, against the pace over that time.
export function paceDelivery(times, [events, seconds], from, to)
{
  const largest = windowMaximum(times, seconds);
  const assigned = times.filter(time => time >= from && time < to).length;
  const expected = events * (to - from) / 1000 / seconds;
  return { events, seconds, window_maximum: largest, above_pace: largest > events, assigned_in_window: assigned,
    expected_in_window: expected, delivered_fraction: expected > 0 ? assigned / expected : null };
}

// The largest number of times in any window [t, t + seconds), and the start of the first such
// window: the time of its first entry, in milliseconds (issue #24).
export function windowPeak(times, seconds)
{
  const sorted = [...times].sort((a, b) => a - b);
  let count = 0, at = null;
  for (let last = 0, first = 0; last < sorted.length; last++)
  {
    while (sorted[last] - sorted[first] >= seconds * 1000) first++;
    if (last - first + 1 > count)
    {
      count = last - first + 1;
      at = sorted[first];
    }
  }
  return { count, at_ms: at };
}

// The coordination events of the delivery attempts of the named consumer groups (issue #24):
// one row for each event and group. An assignment is an "event queued" with a consumer, or an
// "event assigned". The time is recorded_at of the event: the database clock after the group
// lock and before the commit, cut to the millisecond, so the timeline has one row for each
// millisecond. It is not the commit time, the arrival of a notification or the start of the
// work. In one group the event ID order is the commit order, so the rows come in that order. An
// ID in a body is in its one text form (RFC 0056), so equal IDs have equal text. $1 is the
// groups, $2 the earliest time.
export const lifecycleEventsQuery = `SELECT
  e.event_id::TEXT AS id,
  e.event,
  (pg_catalog.date_part('epoch', pg_catalog.date_trunc('milliseconds', e.recorded_at)) * 1000)::FLOAT8 AS at_ms,
  e.event_body ->> 'event_id' AS queued_event_id,
  g.consumer_group_name,
  g.consumer_id
FROM
  log AS e
  CROSS JOIN LATERAL (
    SELECT
      normalize_lowercased_text (a.name) AS consumer_group_name,
      a.consumer_id
    FROM
      ROWS FROM (pg_catalog.jsonb_array_elements_text(e.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(COALESCE(e.event_body -> 'consumer_ids', '[]'::JSONB))) AS a (name, consumer_id)
    WHERE
      e.event IN ('event queued', 'event assigned')
      AND a.consumer_id IS NOT NULL
    UNION ALL
    SELECT
      normalize_lowercased_text (e.event_body ->> 'consumer_group_name'),
      e.event_body ->> 'consumer_id'
    WHERE
      e.event NOT IN ('event queued', 'event assigned')) AS g
WHERE
  e.aggregate = 'system consumer coordination'
  AND e.event IN ('event queued', 'event assigned', 'event confirmed', 'event finalized', 'event released', 'event recovered', 'event dead-lettered')
  AND e.event_id >= event_id_lower_bound ($2::TIMESTAMPTZ)
  AND g.consumer_group_name = ANY ($1::TEXT[])
ORDER BY
  e.event_id;`;

// The two log rates of an open-loop hold (RFC 0065), as counts in SQL, with the same rows as
// lifecycleEventsQuery and lifecycleReport: assignments are the queued and assigned rows with a
// consumer, and finalizations each finalized row, paired or not. $2 and $3 give the held span
// [from, to) in ms since the epoch; $4 the lower bound of the full read, so rows is the number of
// rows that lifecycleEventsQuery returns.
export const lifecycleCountsQuery = `SELECT
  COUNT(*) FILTER (WHERE e.event IN ('event queued', 'event assigned')
    AND pg_catalog.date_trunc('milliseconds', e.recorded_at) >= pg_catalog.to_timestamp($2::FLOAT8 / 1000)
    AND pg_catalog.date_trunc('milliseconds', e.recorded_at) < pg_catalog.to_timestamp($3::FLOAT8 / 1000))::INTEGER AS assignments,
  COUNT(*) FILTER (WHERE e.event = 'event finalized'
    AND pg_catalog.date_trunc('milliseconds', e.recorded_at) >= pg_catalog.to_timestamp($2::FLOAT8 / 1000)
    AND pg_catalog.date_trunc('milliseconds', e.recorded_at) < pg_catalog.to_timestamp($3::FLOAT8 / 1000))::INTEGER AS finalizations,
  COUNT(*)::INTEGER AS rows
FROM
  log AS e
  CROSS JOIN LATERAL (
    SELECT
      normalize_lowercased_text (a.name) AS consumer_group_name
    FROM
      ROWS FROM (pg_catalog.jsonb_array_elements_text(e.event_body -> 'consumer_group_names'), pg_catalog.jsonb_array_elements_text(COALESCE(e.event_body -> 'consumer_ids', '[]'::JSONB))) AS a (name, consumer_id)
    WHERE
      e.event IN ('event queued', 'event assigned')
      AND a.consumer_id IS NOT NULL
    UNION ALL
    SELECT
      normalize_lowercased_text (e.event_body ->> 'consumer_group_name')
    WHERE
      e.event NOT IN ('event queued', 'event assigned')) AS g
WHERE
  e.aggregate = 'system consumer coordination'
  AND e.event IN ('event queued', 'event assigned', 'event confirmed', 'event finalized', 'event released', 'event recovered', 'event dead-lettered')
  AND e.event_id >= event_id_lower_bound ($4::TIMESTAMPTZ)
  AND g.consumer_group_name = ANY ($1::TEXT[]);`;

// The records of the duration rule of an open-loop hold (RFC 0065), at the start and at the end
// of the held span: the checkpointer row, the vacuum counts of log and consumer_queues over all
// their partitions (by the root of each partition, by name, so the search path does not count),
// with the number of tables of each, and the size of the database.
export const holdStatsQuery = `SELECT
  (
    SELECT
      pg_catalog.to_jsonb(c)
    FROM
      pg_catalog.pg_stat_checkpointer AS c) AS checkpointer,
  (
    SELECT
      pg_catalog.jsonb_object_agg(t.parent, t.counts)
    FROM (
      SELECT
        c.relname AS parent,
        pg_catalog.jsonb_build_object('tables', COUNT(*), 'autovacuum_count', SUM(s.autovacuum_count), 'autoanalyze_count', SUM(s.autoanalyze_count), 'vacuum_count', SUM(s.vacuum_count), 'analyze_count', SUM(s.analyze_count)) AS counts
      FROM
        pg_catalog.pg_stat_all_tables AS s
        INNER JOIN pg_catalog.pg_class AS c ON c.oid = COALESCE(pg_catalog.pg_partition_root(s.relid), s.relid)
      WHERE
        c.relname IN ('log', 'consumer_queues')
      GROUP BY
        c.relname) AS t) AS tables,
  pg_catalog.pg_database_size(pg_catalog.current_database())::FLOAT8 AS database_bytes;`;

const attemptEnds = { 'event released': 'released', 'event recovered': 'recovered', 'event dead-lettered': 'dead_lettered' };

// The delivery attempts of the rows of lifecycleEventsQuery (issue #24). An assignment starts
// delivery attempt n of a queued event in its group. A confirmation or a finalization belongs to
// the open attempt only when the consumer is the same and that stage is not set. A finalization,
// a release, a recovery or a dead letter ends the attempt. Thus no time pairs across attempts.
// A row with no open attempt is unpaired: for example a recovery of a row that a seed wrote
// with no coordination event. A delivery attempt is not the attempt number of the model, which
// counts recoveries only. An ID is a decimal number as text, so the sort compares the numbers:
// as text, 10 is before 9 (RFC 0056).
export function lifecycleAttempts(rows)
{
  const attempts = [], unpaired = [], open = new Map(), numbers = new Map();
  for (const row of [...rows].sort((a, b) => compare(a.id, b.id)))
  {
    const key = `${row.consumer_group_name}\u0000${row.queued_event_id}`;
    const attempt = open.get(key);
    if (row.event === 'event queued' || row.event === 'event assigned')
    {
      if (attempt)
      {
        attempt.end = 'replaced';
        attempt.ended_ms = row.at_ms;
      }
      numbers.set(key, (numbers.get(key) ?? 0) + 1);
      const next = { consumer_group_name: row.consumer_group_name, queued_event_id: row.queued_event_id, delivery_attempt: numbers.get(key), consumer_id: row.consumer_id,
        assigned_ms: row.at_ms, confirmed_ms: null, finalized_ms: null, end: null, ended_ms: null };
      attempts.push(next);
      open.set(key, next);
      continue;
    }
    const stage = row.event === 'event confirmed' ? 'confirmed_ms' : row.event === 'event finalized' ? 'finalized_ms' : null;
    if (!attempt || attempt.consumer_id !== row.consumer_id || (stage && attempt[stage] !== null))
    {
      unpaired.push(row);
      continue;
    }
    if (stage) attempt[stage] = row.at_ms;
    if (stage === 'confirmed_ms') continue;
    attempt.end = attemptEnds[row.event] ?? 'finalized';
    attempt.ended_ms = row.at_ms;
    open.delete(key);
  }
  return { attempts, unpaired };
}

// The report of one consumer group over the period [from, to), in milliseconds (issue #24): the
// count, the rate and the peak of each stage in one window of `seconds`, the counts of all three
// stages at the peak of each, the intervals of each attempt, and the attempts that did not
// complete. A stage event counts when its time is in the period, also when its attempt is not
// complete, and also when it is unpaired. An interval needs both events in one attempt, and
// belongs to the period of its later event. spanning_start counts the intervals whose first
// event is before `from`, and spanning_end those whose first event is in the period and whose
// later event is at or after `to`. not_confirmed and not_finalized count the attempts that
// started in the period and have no such event in the read. Thus, for the assignments of the
// period: count = samples - spanning_start + spanning_end + not_confirmed (or not_finalized).
// Peaks are absolute times in milliseconds. With `timeline`, one row for each millisecond that
// has an event, as an offset from `from`: the rolling count of each stage in [t, t + seconds).
// Above 5000 rows, only their number is stored.
export function lifecycleReport(attempts, unpaired, { group, from, to, seconds = 1, pace = null, timeline = false })
{
  const own = attempts.filter(attempt => attempt.consumer_group_name === group);
  const inPeriod = time => time !== null && time >= from && time < to;
  const stages = { assignment: 'assigned_ms', confirmation: 'confirmed_ms', finalization: 'finalized_ms' };
  const unpairedOwn = unpaired.filter(row => row.consumer_group_name === group && inPeriod(row.at_ms));
  const unpairedOf = event => unpairedOwn.filter(row => row.event === event).map(row => row.at_ms);
  const times = Object.fromEntries(Object.entries(stages).map(([stage, field]) => [stage, own.map(attempt => attempt[field]).filter(inPeriod)]));
  times.confirmation.push(...unpairedOf('event confirmed'));
  times.finalization.push(...unpairedOf('event finalized'));
  const count = (list, at) => list.filter(time => time >= at && time < at + seconds * 1000).length;
  const report = { consumer_group_name: group, from_ms: from, to_ms: to, window_seconds: seconds, pace };
  for (const [stage, list] of Object.entries(times))
  {
    report[stage] = { count: list.length, per_second: to > from ? list.length / ((to - from) / 1000) : null, peak: windowPeak(list, seconds) };
  }
  report.peaks = Object.fromEntries(Object.keys(stages).map(stage =>
  {
    const at = report[stage].peak.at_ms;
    return [stage, at === null ? null : { at_ms: at, assigned: count(times.assignment, at), confirmed: count(times.confirmation, at), finalized: count(times.finalization, at) }];
  }));
  if (timeline)
  {
    const starts = [...new Set(Object.values(times).flat())].sort((a, b) => a - b);
    if (starts.length > 5000) report.timeline_rows_omitted = starts.length;
    else report.timeline = starts.map(at => [at - from, count(times.assignment, at), count(times.confirmation, at), count(times.finalization, at)]);
  }
  const interval = (first, later) =>
  {
    const pairs = own.filter(attempt => attempt[first] !== null && inPeriod(attempt[later]));
    return { ...percentiles(pairs.map(attempt => attempt[later] - attempt[first])), spanning_start: pairs.filter(attempt => attempt[first] < from).length,
      spanning_end: own.filter(attempt => inPeriod(attempt[first]) && attempt[later] !== null && attempt[later] >= to).length };
  };
  report.latency = { assignment_to_confirmation: interval('assigned_ms', 'confirmed_ms'), confirmation_to_finalization: interval('confirmed_ms', 'finalized_ms'), assignment_to_finalization: interval('assigned_ms', 'finalized_ms') };
  const started = own.filter(attempt => inPeriod(attempt.assigned_ms));
  report.incomplete = { not_confirmed: started.filter(attempt => attempt.confirmed_ms === null).length, not_finalized: started.filter(attempt => attempt.finalized_ms === null).length,
    released: own.filter(attempt => attempt.end === 'released' && inPeriod(attempt.ended_ms)).length, recovered: own.filter(attempt => attempt.end === 'recovered' && inPeriod(attempt.ended_ms)).length,
    dead_lettered: own.filter(attempt => attempt.end === 'dead_lettered' && inPeriod(attempt.ended_ms)).length,
    unpaired: Object.fromEntries([...new Set(unpairedOwn.map(row => row.event))].sort().map(event => [event, unpairedOwn.filter(row => row.event === event).length])) };
  return report;
}

// The conditions that two capacity reports must share to compare their cells (issue #14): the
// limits in effect, the CPUs, the versions, the settings, the protocol of a window, the seed,
// the collector, the isolation label and the CPU quota of the load generator. Not the profile,
// the repetitions, the writers, ONLY, the deadline, the source, the loads or the counters: a
// quick run and a rerun differ from the full reference on purpose.
export const conditionFields = ['cpu_quota', 'memory_bytes', 'swap_bytes', 'pids', 'logical_cpus', 'cores', 'cpu_model', 'postgres', 'plv8', 'settings', 'window_seconds', 'jobs', 'probe',
  'autoanalyze_offset_ms', 'explain', 'random_page_cost', 'seed_version', 'collector', 'isolation', 'generator_cpu_quota'];

// The conditions of a report, or null for a report of format 1, which does not record them. A
// field that the report does not record is undefined. Null is a known value, such as no quota.
export function reportConditions(report)
{
  if (!(report?.format_version >= 2)) return null;
  const { database_limits: limits = {}, environment = {}, config = {} } = report;
  return { cpu_quota: limits.cpu, memory_bytes: limits.memory_bytes, swap_bytes: limits.swap_bytes, pids: limits.pids,
    logical_cpus: environment.allocation?.logical_cpus, cores: environment.allocation?.cores, cpu_model: environment.cpu_model, postgres: environment.postgres, plv8: environment.plv8,
    settings: environment.settings, window_seconds: config.seconds, jobs: config.jobs, probe: config.probe,
    autoanalyze_offset_ms: config.autoanalyzeOffsetMs ?? null, explain: config.explain, random_page_cost: config.randomPageCost,
    seed_version: report.cache?.seed_version, collector: environment.start?.database?.collector, isolation: environment.isolation,
    generator_cpu_quota: environment.generator_allocation?.cpu_quota };
}

// Tells if the reports have the conditions of the reference. A condition that differs, or that
// a report does not record, is a reason, so the comparison is inconclusive. The fields of vary
// can differ on purpose, for a comparison of profiles; they are listed apart.
export function reportCompatibility(reference, reports, vary = [])
{
  const unknown = vary.filter(field => !conditionFields.includes(field));
  if (unknown.length) throw new Error(`VARY names fields that are not conditions: ${unknown.join(', ')}. The conditions are ${conditionFields.join(', ')}`);
  const sides = [reference, ...Array.isArray(reports) ? reports : [reports]];
  const names = sides.map((side, index) => index ? `report ${index}` : 'the reference');
  const conditions = sides.map(reportConditions);
  const reasons = [], varied = [];
  conditions.forEach((side, index) =>
  {
    if (side === null) reasons.push(`${names[index]} records no conditions (report format ${sides[index]?.format_version ?? 1})`);
  });
  if (conditions.every(Boolean))
  {
    for (const field of conditionFields)
    {
      for (let index = 1; index < sides.length; index++)
      {
        const before = conditions[0][field], after = conditions[index][field];
        if (before === undefined || after === undefined) reasons.push(`${field} is not known in ${before === undefined ? names[0] : names[index]}`);
        else if (JSON.stringify(before) !== JSON.stringify(after)) (vary.includes(field) ? varied : reasons).push(`${field}: ${JSON.stringify(before)} in the reference, ${JSON.stringify(after)} in ${names[index]}`);
      }
    }
  }
  return { compatible: !reasons.length, reasons: [...new Set(reasons)], varied };
}

// The metrics of a load cell, and the metrics that a comparison judges against the margin. It
// only shows the others.
export const cellMetrics = ['rate', 'cpu_usec_per_event', 'p95_ms', 'p99_ms'];
export const judgedMetrics = ['rate', 'cpu_usec_per_event'];

// The metrics of a cell that each flag of a measurement makes not valid (SOP 0006, step 6;
// RFC 0036, L1). Each flag that qa/capacity.js sets has a rule here. A flag with no metric is a
// result of the workload, not a limit of the measurement. Errors, the plans and the buffers of a
// list read, and a recovery stay valid with each flag.
export const flagRules = {
  // The load generator, not the database, set the limit of the window.
  generator_limited: cellMetrics, generator_allocation_limited: cellMetrics,
  // The plans of an explain pass cost time.
  explain_pass: cellMetrics,
  // The copy of a seed of option A started with no statistics of a queue with work, so the
  // window measured other plans (RFC 0036, OL3, item 9).
  seed_statistics_lost: cellMetrics,
  // No pacer job assigned the paced work, so the window did not do the work of the workload.
  pacer_not_running: cellMetrics,
  // The CPU time has no value, and the use of the quota is not known.
  database_resource_counters_unavailable: ['cpu_usec_per_event', 'p95_ms', 'p99_ms'],
  // At the quota, the latency shows the throttling of the container.
  cpu_quota_saturated: ['p95_ms', 'p99_ms'],
  insufficient_p95_samples: ['p95_ms'], insufficient_p99_samples: ['p99_ms'],
  pace_window_exceeded: [], pace_delivered_below_90_percent: [],
  // Only in an open-loop hold (RFC 0065), which bench-compare does not compare: the log has
  // another count than the commits that the generator saw, or the drain did not finish each
  // arrival.
  log_count_differs: [], drain_abandoned: [],
  // Only in an open-loop hold: the runner used the published port of the database, a read of the
  // log failed, or the CPUs of the run were not reserved, or changed (RFC 0065).
  proxy_in_path: [], lifecycle_count_failed: [], lifecycle_report_failed: [], no_cpuset: [], generator_not_reserved: [], generator_list_changed: [],
};

// The metrics of a cell that are not valid, as text: each reason once, with its metrics.
export function notValidText(cell)
{
  const labels = { rate: 'rate', cpu_usec_per_event: 'cpu/event', p95_ms: 'p95', p99_ms: 'p99', recovery_ms: 'recovery' };
  const metrics = new Map();
  for (const [metric, { reasons }] of Object.entries(cell.validity)) for (const reason of reasons) metrics.set(reason, [...metrics.get(reason) ?? [], labels[metric]]);
  return [...metrics].map(([reason, names]) => `${reason} (${names.join(', ')})`).join('; ');
}

// Compares one or more reports with a reference report, cell by cell: the same workload,
// variant and writer count. Each side's repetitions are reduced to their median, so a full
// run serves as the reference for a quick run (SOP 0006). A cell is flagged when a report
// commits fewer events each second, or spends more database CPU for each event, than the
// reference by more than the margin; when a list read changed its index or sort, or reads
// more buffers than the margin; and when a recovery took more than twice the reference's
// time and more than 100 ms longer. With several reports, such as a quick run and a rerun of
// its flagged workloads, these flags stand only when every report that holds the cell shows
// them: about one sample in twenty is more than 20 % off its median. Errors and a failed
// recovery are flagged from any report, also in a cell that the reference lacks. These hard
// flags are also in `hard`, because a comparison of profiles shows only them. The p95 and
// the p99 latency are shown, not flagged: they move with the load on the machine more than
// the rate does. A plans-only report (writers 0) is compared with the reference cell with the
// fewest writers, which carries the same plans.
// Each metric of a cell has a validity (flagRules). A metric is valid only when no sample of the
// cell, in the reference or in a report, has a flag that makes it not valid. A flag with no rule
// makes each metric not valid. A measurement with no `flags` field has no flags. A metric that
// is not valid gets no change and no margin flag. A matched cell with a load sample in a report
// and a judged metric that is not valid is in `not_valid`: it is not a regression, and it is
// not clean.
export function compareReports(reference, reports, margin = 0.25)
{
  [reference, ...Array.isArray(reports) ? reports : [reports]].forEach((source, index) =>
  {
    if (!Array.isArray(source?.measurements)) throw new Error(`${index ? `report ${index}` : 'the reference'} is not a capacity report`);
  });
  // An open-loop hold has no closed-loop cell to compare (RFC 0065). A prefetch cell is compared
  // only with the other designs of its round (RFC 0069).
  const closed = source => ({ ...source, measurements: source.measurements.filter(row => !['open', 'prefetch'].includes(row.kind)) });
  reference = closed(reference);
  const sides = [reference, ...(Array.isArray(reports) ? reports : [reports]).map(closed)];
  const key = (row, writers = row.writers) => `${row.workload.name}\t${row.variant}\t${writers}`;
  const referenceRows = Map.groupBy(reference.measurements, row => key(row));
  const lowest = row =>
  {
    const counts = reference.measurements.filter(other => other.workload.name === row.workload.name && other.variant === row.variant).map(other => other.writers);
    return counts.length ? Math.min(...counts) : row.writers;
  };
  const groups = sides.map((source, index) => Map.groupBy(source.measurements, row => key(row, index && row.writers === 0 && !referenceRows.has(key(row)) ? lowest(row) : row.writers)));
  const median = values => percentiles(values.filter(value => Number.isFinite(value))).p50_ms;
  const change = (before, after) => Number.isFinite(before) && Number.isFinite(after) && before > 0 ? after / before - 1 : null;
  const percent = value => `${value > 0 ? '+' : ''}${Math.round(value * 100)}%`;
  const cells = [];
  for (const id of new Set(groups.flatMap(side => [...side.keys()])))
  {
    const [before, ...after] = groups.map(side => side.get(id) ?? []);
    const present = after.filter(rows => rows.length);
    const rows = before.length ? before : present[0];
    const test = rows[0].workload;
    const kind = rows[0].kind === 'recovery' ? 'recovery' : 'load';
    const summary = side =>
    {
      if (!side.length) return null;
      const errors = side.reduce((sum, row) => sum + (row.sql_errors ?? 0) + (row.consumer_errors ?? 0), 0);
      if (kind === 'recovery') return { recovered: side.every(row => row.recovered), recovery_ms: median(side.map(row => row.recovery_ms)), errors };
      const first = side[0];
      return { rate: median(side.map(row => test.failing ? row.failures_per_second : row.committed_events_per_second)),
        cpu_usec_per_event: median(side.map(row => row.database_cpu_usec_per_event)), p95_ms: median(side.map(row => row.latency?.p95_ms)), p99_ms: median(side.map(row => row.latency?.p99_ms)), errors,
        plans: first.plans ? Object.fromEntries(Object.entries(first.plans).map(([label, plan]) => [label, { index: plan.index, sorted: plan.sorted, buffers: median(side.map(row => row.plans?.[label]?.buffers)) }])) : null };
    };
    const cell = { workload: test.name, variant: rows[0].variant, writers: Number(id.split('\t')[2]), kind, plans_only: present.some(rows => rows[0].writers === 0 && rows[0].writers !== Number(id.split('\t')[2])),
      reference: summary(before), reports: after.map(summary), flags: [], not_valid: [] };
    cells.push(cell);
    const reasons = metric => [before, ...after].flatMap((side, index) => [...new Set(side.flatMap(row => row.flags ?? []))]
      .filter(flag => (Object.hasOwn(flagRules, flag) ? flagRules[flag] : cellMetrics).includes(metric)).map(flag => `${flag} in ${index ? `report ${index}` : 'the reference'}`));
    cell.validity = Object.fromEntries((kind === 'recovery' ? ['recovery_ms'] : cellMetrics).map(metric => [metric, { valid: !reasons(metric).length, reasons: reasons(metric) }]));
    // Hard evidence from any report, with or without a reference cell.
    const hard = [];
    for (const report of cell.reports.filter(Boolean))
    {
      if (kind === 'recovery' && !report.recovered) hard.push('not recovered');
      if (report.errors) hard.push(`errors ${report.errors}`);
    }
    cell.hard = [...new Set(hard)];
    if (!cell.reference || !present.length)
    {
      cell.flags = cell.hard;
      continue;
    }
    // A plans-only report has no rate and no CPU time to judge.
    if (kind === 'load' && present.some(rows => rows.some(row => row.writers > 0))) cell.not_valid = judgedMetrics.filter(metric => !cell.validity[metric].valid);
    // Flags within the margin, kept only when every report shows the same kind.
    const judged = cell.reports.filter(Boolean).map(report =>
    {
      const flags = [];
      if (kind === 'recovery')
      {
        if (report.recovered && Number.isFinite(cell.reference.recovery_ms) && report.recovery_ms > 2 * cell.reference.recovery_ms && report.recovery_ms > cell.reference.recovery_ms + 100) flags.push(['recovery', `recovery ${(report.recovery_ms / cell.reference.recovery_ms).toFixed(1)}x`]);
        return flags;
      }
      report.rate_change = cell.validity.rate.valid ? change(cell.reference.rate, report.rate) : null;
      report.cpu_change = cell.validity.cpu_usec_per_event.valid ? change(cell.reference.cpu_usec_per_event, report.cpu_usec_per_event) : null;
      if (report.rate_change !== null && report.rate_change < -margin) flags.push(['rate', `rate ${percent(report.rate_change)}`]);
      if (report.cpu_change !== null && report.cpu_change > margin) flags.push(['cpu/event', `cpu/event ${percent(report.cpu_change)}`]);
      for (const [label, plan] of Object.entries(report.plans ?? {}))
      {
        const expected = cell.reference.plans?.[label];
        if (!expected) continue;
        if (plan.index !== expected.index || plan.sorted !== expected.sorted) flags.push([`plan ${label}`, `plan ${label}: ${expected.index}${expected.sorted ? ' + sort' : ''} -> ${plan.index}${plan.sorted ? ' + sort' : ''}`]);
        const buffers = change(expected.buffers, plan.buffers);
        if (buffers !== null && buffers > margin) flags.push([`buffers ${label}`, `buffers ${label} ${percent(buffers)}`]);
      }
      return flags;
    });
    const agreed = judged[0].filter(([flag]) => judged.every(flags => flags.some(([other]) => other === flag)));
    cell.flags = [...new Set([...agreed.map(([, text]) => text), ...hard])];
  }
  return { margin, cells, flagged: cells.filter(cell => cell.flags.length), hard: cells.filter(cell => cell.hard.length), not_valid: cells.filter(cell => cell.not_valid.length) };
}
