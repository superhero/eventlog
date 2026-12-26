// The open-loop generator and the rules of a hold (RFC 0065, "Parallel runs"). A pure module: the
// clock and the send function are parameters, so a test gives them (SOP 0021, step 2). Each time
// is in milliseconds of the given clock.

// The SQLSTATE values of a rejected operation: a lock that is not available, and a statement
// timeout. Another error is a failure.
export const rejectedStates = ['55P03', '57014'];

// The CPU time of another container of bench.slice above which an interval is not quiet: 5 % of
// one CPU. An idle container uses 0.12 % (RFC 0061).
export const S4_LIMIT = 0.05;

// The quiet controls of each type that the pilot needs (RFC 0065).
export const MIN_CONTROLS = 5;

// The smallest limit of the schedule lag: two ticks of 1 ms.
export const LAG_FLOOR_MS = 2;

// The scheduled time of arrival k. Each time comes from k, so no rounding error adds up.
export function arrivalTime(t0, rate, k)
{
  return t0 + (k * 1000) / rate;
}

// The arrivals from arrival next that are due at now, each with its own scheduled time. A late
// tick releases all of them.
export function dueArrivals(t0, rate, next, now)
{
  const due = [];
  for (let k = next; arrivalTime(t0, rate, k) <= now; k++) due.push({ k, scheduled: arrivalTime(t0, rate, k) });
  return due;
}

// The default size of the queue: the arrivals of one statement timeout (1 s).
export function queueSize(rate, seconds = 1)
{
  return Math.max(1, Math.ceil(rate * seconds));
}

// The outcome of one sent operation from its error: committed with no error, rejected for a
// SQLSTATE of rejectedStates, failed for another error.
export function outcomeOf(error)
{
  if (error === null || error === undefined) return 'committed';
  return rejectedStates.includes(error.code) ? 'rejected' : 'failed';
}

// The open-loop generator. tick(now) releases each due arrival: to an idle connection, else to
// the queue, else it is dropped. send(connection, record, done) starts one operation on
// connection i (aggregate capacity-<i>) and calls done(error) at the commit; the connection is
// then free and takes the first arrival of the queue. Arrivals at or after stopAt, and ticks
// after stop(), release nothing; the queue still drains. abandon(reason) ends the drain: each
// arrival with no outcome fails, so it counts in the errors (RFC 0065). Each record keeps k,
// scheduled, queued, sent, done and outcome.
export function openLoop({ rate, writers, queue = queueSize(rate), t0, clock, send, stopAt = Infinity })
{
  if (!(rate > 0)) throw new Error('rate must be above 0');
  if (!Number.isInteger(writers) || writers < 1 || writers > 16) throw new Error('writers must be an integer between 1 and 16');
  if (!Number.isInteger(queue) || queue < 0) throw new Error('queue must be an integer of 0 or more');
  const idle = Array.from({ length: writers }, (_, index) => index);
  const waiting = [];
  const records = [];
  let next = 0;
  let stopped = false;
  // The arrivals that are sent and not done, as a counter: the drain asks for it each 5 ms, and
  // a hold of 600 s has hundreds of thousands of records.
  let flying = 0;
  const start = (record, connection) =>
  {
    record.connection = connection;
    record.sent = clock();
    flying++;
    let called = false;
    send(connection, record, error =>
    {
      if (called || record.outcome !== null) return;
      called = true;
      flying--;
      record.done = clock();
      record.outcome = outcomeOf(error);
      record.sqlstate = error?.code ?? null;
      if (waiting.length) start(waiting.shift(), connection);
      else idle.push(connection);
    });
  };
  const tick = (now = clock()) =>
  {
    if (stopped) return 0;
    const due = dueArrivals(t0, rate, next, Math.min(now, stopAt - 1e-9));
    for (const { k, scheduled } of due)
    {
      const record = { k, scheduled, queued: false, connection: null, sent: null, done: null, outcome: null, sqlstate: null };
      records.push(record);
      if (idle.length) start(record, idle.shift());
      else if (waiting.length < queue)
      {
        record.queued = true;
        waiting.push(record);
      }
      else record.outcome = 'dropped';
    }
    next += due.length;
    return due.length;
  };
  return {
    tick,
    stop: () =>
    {
      stopped = true;
    },
    abandon: (reason = 'not done at the end of the drain') =>
    {
      stopped = true;
      waiting.length = 0;
      for (const record of records) if (record.outcome === null)
      {
        record.outcome = 'failed';
        record.abandoned = reason;
      }
    },
    records,
    inFlight: () => flying,
    waiting: () => waiting.length,
  };
}

// The counts of the arrivals that are scheduled in [from, to). offered = admitted + dropped, and
// admitted = committed + rejected + failed + not_sent + in_flight. not_sent and in_flight are 0
// after abandon(): the arrivals that the drain did not finish are failed. In a lifecycle
// workload, a committed event that is not finalized after the drain is failed too (RFC 0065):
// not_finalized counts these events, and committed does not include them. The outcome of the
// record does not change, so the commit rate stays the same.
export function holdCounts(records, from, to, lifecycle = false)
{
  const span = records.filter(({ scheduled }) => scheduled >= from && scheduled < to);
  const count = test => span.filter(test).length;
  const unfinished = ({ outcome, finalized }) => lifecycle && outcome === 'committed' && !Number.isFinite(finalized);
  const notFinalized = count(unfinished);
  return {
    offered: span.length,
    admitted: count(({ outcome }) => outcome !== 'dropped'),
    dropped: count(({ outcome }) => outcome === 'dropped'),
    committed: count(({ outcome }) => outcome === 'committed') - notFinalized,
    rejected: count(({ outcome }) => outcome === 'rejected'),
    failed: count(({ outcome }) => outcome === 'failed') + notFinalized,
    not_finalized: notFinalized,
    not_sent: count(({ outcome, sent }) => outcome === null && sent === null),
    in_flight: count(({ outcome, sent }) => outcome === null && sent !== null),
  };
}

// The nearest-rank percentiles and the maximum, in ms. Null values with no sample.
export function summary(values)
{
  const sorted = [...values].sort((a, b) => a - b);
  const at = fraction => sorted.length ? sorted[Math.ceil(fraction * sorted.length) - 1] : null;
  return { samples: sorted.length, p50_ms: at(0.5), p95_ms: at(0.95), p99_ms: at(0.99), max_ms: sorted.length ? sorted.at(-1) : null };
}

// The latency of the committed arrivals in [from, to): from the scheduled arrival and from the
// send to the commit, and from the scheduled arrival to the finalization (a record with a
// finalized time). The schedule lag is the send less the scheduled time of each arrival that
// did not wait in the queue.
export function holdLatency(records, from, to)
{
  const span = records.filter(({ scheduled, outcome }) => scheduled >= from && scheduled < to && outcome === 'committed');
  return {
    from_arrival: summary(span.map(({ scheduled, done }) => done - scheduled)),
    from_send: summary(span.map(({ sent, done }) => done - sent)),
    to_finalization: summary(span.filter(({ finalized }) => Number.isFinite(finalized)).map(({ scheduled, finalized }) => finalized - scheduled)),
    schedule_lag: summary(records.filter(({ scheduled, sent, queued }) => scheduled >= from && scheduled < to && sent !== null && !queued).map(({ scheduled, sent }) => sent - scheduled)),
  };
}

// The open work at the end of each step in (from, to]: the starts less the ends up to that time.
// For a lifecycle workload, the starts are the commits and the ends the finalizations. For an
// append workload, the starts are the admissions and the ends the commits (RFC 0065). The times
// are in ms.
export function openWork(starts, ends, from, to, step = 1000)
{
  const a = [...starts].sort((x, y) => x - y), b = [...ends].sort((x, y) => x - y);
  const points = [];
  let i = 0, j = 0;
  for (let at = from + step; at <= to; at += step)
  {
    while (i < a.length && a[i] <= at) i++;
    while (j < b.length && b[j] <= at) j++;
    points.push({ at, open: i - j });
  }
  return points;
}

// The least-squares slope of the open work, in events per second. Null with fewer than two
// points.
export function slope(points)
{
  if (points.length < 2) return null;
  const xs = points.map(({ at }) => at / 1000), ys = points.map(({ open }) => open);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
  const sxx = xs.reduce((sum, x) => sum + (x - mx) ** 2, 0);
  return sxx === 0 ? null : xs.reduce((sum, x, index) => sum + (x - mx) * (ys[index] - my), 0) / sxx;
}

// The measures of one hold for the steady-state criteria (RFC 0065). growth is the slope of the
// open work divided by the offered rate. A workload with no finalization gives no finalization
// p99 (undefined); its verdict leaves that criterion out of applies.
export function holdMeasures({ counts, latency, growth, heldSeconds })
{
  const errors = counts.offered ? (counts.dropped + counts.rejected + counts.failed) / counts.offered : null;
  return { duration_seconds: heldSeconds, backlog_growth: growth, commit_p99_ms: latency.from_arrival.p99_ms,
    finalization_p99_ms: latency.to_finalization === undefined ? undefined : latency.to_finalization.p99_ms, errors };
}

// The criteria of holdMeasures. duration_seconds is a lower limit; the others are upper limits.
// A measure at its limit passes.
const lowerLimits = ['duration_seconds'];

// The verdict of one hold. applies names the criteria of the workload, for example no
// finalization for an append workload. A criterion with a null limit only records, as the start
// gate does. A measure that is not a finite number, with a limit, fails: it was not measured.
export function verdict(measures, criteria, applies = Object.keys(criteria))
{
  const checks = applies.map(name =>
  {
    const limit = criteria[name] ?? null;
    const measure = measures[name] ?? null;
    const passed = limit === null ? true : !Number.isFinite(measure) ? false : lowerLimits.includes(name) ? measure >= limit : measure <= limit;
    return { name, measure, limit, passed };
  });
  return { passed: checks.every(({ passed }) => passed), failed: checks.filter(({ passed }) => !passed).map(({ name }) => name), checks };
}

// Round a share up to a whole percent. toFixed removes the error of the binary fraction, so
// 0.07 stays 7 %.
export function wholePercentUp(share)
{
  return Math.ceil(Number((share * 100).toFixed(9))) / 100;
}

// An interval is quiet when the CPU time of each other container of bench.slice is known and
// below the S4 limit. An interval with no S4 record, or with a share that is not known, is not
// quiet. An empty record (no other container) is quiet.
export function quiet(interval, s4 = S4_LIMIT)
{
  if (!interval?.s4 || typeof interval.s4 !== 'object') return false;
  return Object.values(interval.s4).every(share => Number.isFinite(share) && share < s4);
}

// The median of a list, or null.
function median(values)
{
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// The limits of S1 and S3 from the quiet intervals of the pilot: 2 times the largest value, S1
// for each CPU pair and up to a whole percent, because the noise of S1 depends on the CPU time
// of the pair. Each limit has a floor, so quiet zeros do not give 0: 1 % for S1, and one page
// (4096 bytes) and one operation for S3. Null with no quiet interval; a pair with no known
// quiet value has no S1 limit.
export function pilotSignalLimits(intervals, s4 = S4_LIMIT)
{
  const calm = intervals.filter(interval => quiet(interval, s4));
  if (!calm.length) return { s1: null, s3: null, s4 };
  const largest = values => Math.max(0, ...values);
  const pairs = [...new Set(calm.flatMap(({ s1 }) => Object.keys(s1 ?? {})))];
  const known = pair => calm.map(({ s1 }) => s1?.[pair]).filter(value => Number.isFinite(value));
  return {
    s1: Object.fromEntries(pairs.filter(pair => known(pair).length).map(pair => [pair, Math.max(0.01, wholePercentUp(2 * largest(known(pair))))])),
    s3: { write_bytes: Math.max(4096, 2 * largest(calm.map(({ s3 }) => s3.write_bytes))), write_ops: Math.max(1, 2 * largest(calm.map(({ s3 }) => s3.write_ops))) },
    s4,
  };
}

// The control of S2 from the controls of the pilot, each { type, cpu_per_event, quiet }. The
// reference of a type is the median of its quiet controls. The pilot keeps the type with the
// narrower quiet range of ratios. Its limit is 2 times the largest quiet deviation from 1, up to
// a whole percent, 1 % at the least. A type needs MIN_CONTROLS quiet controls. If no type has
// them, or each range is above 5 %, S2 only records (limit null).
export function controlLimits(controls)
{
  const types = [...new Set(controls.map(({ type }) => type))].map(type =>
  {
    const values = controls.filter(control => control.type === type && control.quiet).map(({ cpu_per_event: value }) => value);
    const reference = median(values);
    const ratios = reference ? values.map(value => value / reference) : [];
    return { type, reference, quiet: values.length, range: ratios.length ? Math.max(...ratios) - Math.min(...ratios) : null,
      limit: ratios.length ? Math.max(0.01, wholePercentUp(2 * Math.max(...ratios.map(ratio => Math.abs(ratio - 1))))) : null };
  }).filter(({ range, quiet: count }) => range !== null && count >= MIN_CONTROLS).sort((a, b) => a.range - b.range);
  const best = types[0];
  if (!best || best.range > 0.05) return { type: best?.type ?? null, reference: best?.reference ?? null, limit: null, types };
  return { type: best.type, reference: best.reference, limit: best.limit, types };
}

// The disturbance of one hold (RFC 0065). intervals: the 10 s intervals of the held span, each
// { s1: { <pair>: share }, s3: { write_bytes, write_ops }, s4: { <container>: share } }.
// controls: the S2 controls before and after the hold, each a ratio to the reference. limits:
// { s1: { <pair>: limit }, s2, s3: { write_bytes, write_ops }, s4 }; a null limit only records.
// S1 is one signal for each CPU pair, named "s1 <pair>". Each measure is the
// largest value; the deviation of S2 is rounded to 9 decimals, so 0.98 is 0.02 from 1. The hold is
// disturbed when one signal is above its limit. A signal with a limit and no value (no interval,
// or no control) is not known. An interval with an empty S4 record (no other container) gives an
// S4 of 0; an interval with no S4 record gives an S4 that is not known.
export function disturbance(intervals, controls, limits)
{
  // The largest value, or NaN when a value is not a finite number or the list is empty: then the
  // signal is not known.
  const largest = values => values.length && values.every(value => Number.isFinite(value)) ? Math.max(...values) : NaN;
  const pairs = [...new Set([...Object.keys(limits.s1 ?? {}), ...intervals.flatMap(({ s1 }) => Object.keys(s1 ?? {}))])];
  const signals = {
    ...Object.fromEntries(pairs.map(pair => [`s1 ${pair}`, { measure: largest(intervals.map(({ s1 }) => s1?.[pair] ?? NaN)), limit: limits.s1?.[pair] ?? null }])),
    s2: { measure: largest(controls.map(ratio => Number.isFinite(ratio) ? Number(Math.abs(ratio - 1).toFixed(9)) : NaN)), limit: limits.s2 },
    s3_bytes: { measure: largest(intervals.map(({ s3 }) => s3?.write_bytes ?? NaN)), limit: limits.s3?.write_bytes ?? null },
    s3_ops: { measure: largest(intervals.map(({ s3 }) => s3?.write_ops ?? NaN)), limit: limits.s3?.write_ops ?? null },
    s4: { measure: largest(intervals.flatMap(({ s4 }) => s4 && typeof s4 === 'object' ? Object.values(s4).length ? Object.values(s4) : [0] : [NaN])), limit: limits.s4 },
  };
  for (const signal of Object.values(signals))
  {
    const judged = signal.limit !== null && signal.limit !== undefined;
    signal.unknown = judged && Number.isNaN(signal.measure);
    signal.above = judged && !signal.unknown && signal.measure !== null && signal.measure > signal.limit;
    if (Number.isNaN(signal.measure)) signal.measure = null;
  }
  const reasons = Object.entries(signals).filter(([, { above }]) => above).map(([name, { measure, limit }]) => `${name} is ${measure}, above the limit of ${limit}`);
  const unknown = Object.entries(signals).filter(([, signal]) => signal.unknown).map(([name]) => name);
  return { disturbed: reasons.length > 0, unknown, signals, reasons };
}

// The generator flags of a hold. generator_limited as in qa/capacity.js: the generator used 90 %
// or more of its quota. generator_schedule_late: the p99 of the schedule lag is above the limit,
// and the limit is at least LAG_FLOOR_MS. A null lag limit only records.
export function generatorFlags({ generatorCores, quota, lagP99, lagLimit })
{
  const flags = [];
  if (Number.isFinite(generatorCores) && generatorCores / (quota ?? 1) >= 0.9) flags.push('generator_limited');
  if (lagLimit !== null && lagP99 !== null && lagP99 > Math.max(lagLimit, LAG_FLOOR_MS)) flags.push('generator_schedule_late');
  return flags;
}

// The lag limit from the quiet pilot holds: 2 times the largest p99, LAG_FLOOR_MS at the least.
export function lagLimit(quietLagP99s)
{
  return quietLagP99s.length ? Math.max(LAG_FLOOR_MS, 2 * Math.max(...quietLagP99s)) : null;
}

// The result of one hold. A failed hold that a neighbor disturbed, or with a signal that is not
// known, has no verdict: not valid. A passed hold stays held with the disturbed mark, because a
// neighbor only takes resources.
export function holdResult({ passed, disturbed, unknown = [] })
{
  if (passed) return { result: 'held', disturbed };
  return { result: disturbed || unknown.length ? 'not valid' : 'not held', disturbed };
}

// The limit of a hold that is not held: the generator when it has a generator flag, else the
// database when it used 90 % or more of its logical CPUs (the rule of generator_limited), else
// the connections or the storage when arrivals were dropped (each connection was busy and the
// queue full: the commits were slow, for example at each flush), else not known, with the failed
// criteria.
export function limitOf({ flags = [], databaseCores = null, databaseCpus = null, failed = [], dropped = 0 })
{
  if (flags.some(flag => ['generator_limited', 'generator_allocation_limited', 'generator_schedule_late'].includes(flag))) return 'generator';
  if (Number.isFinite(databaseCores) && databaseCpus > 0 && databaseCores / databaseCpus >= 0.9) return 'database';
  if (dropped > 0) return 'connections or storage';
  return `not known: ${failed.length ? failed.join(', ') : 'no failed criterion'}`;
}

// The next step of a sweep (RFC 0065). rates: the rates of the run. holds: the holds so far, in
// order, each { rate, result, limit }. The sweep runs the rates in ascending order, each one
// time, and stops at the first hold that is not held. A not valid hold gets one rerun; a second
// not valid hold stops the sweep. Then the second holds: the highest held rate is held again. A
// second hold that is not held, or not valid two times, moves to the next lower held rate. The
// lower bound is the first rate with a held second hold. A hold that cannot end before the
// deadline does not start. In a pilot (no criterion has a value), each rate runs in the given
// order, repeated rates too, with no stop and no second hold. Returns { next, limit,
// lower_bound, lower_bound_reason }: next is null at the end.
export function sweep(rates, holds, { now, deadline, holdMs, pilot = false })
{
  const late = () => now + holdMs > deadline;
  if (pilot)
  {
    const next = holds.length < rates.length ? { rate: rates[holds.length], reason: 'pilot' } : null;
    return next && late() ? { next: null, limit: 'time', lower_bound: null, lower_bound_reason: 'pilot' }
      : { next, limit: next ? null : 'pilot', lower_bound: null, lower_bound_reason: 'pilot' };
  }
  const order = [...new Set(rates)].sort((a, b) => a - b);
  let index = 0, rerun = false, limit = null, used = 0;
  for (const hold of holds)
  {
    if (limit !== null) break;
    used++;
    if (hold.result === 'held')
    {
      rerun = false;
      index++;
      if (index === order.length) limit = 'not reached';
    }
    else if (hold.result === 'not valid')
    {
      if (rerun) limit = 'not found: disturbed';
      rerun = true;
    }
    else limit = hold.limit ?? 'not known';
  }
  const candidates = [...new Set(holds.slice(0, used).filter(({ result }) => result === 'held').map(({ rate }) => rate))].sort((a, b) => b - a);
  let candidate = 0, again = false, lower = null, reason = null;
  for (const hold of holds.slice(used))
  {
    if (lower !== null || candidate >= candidates.length) break;
    if (hold.result === 'held') lower = hold.rate;
    else if (hold.result === 'not valid' && !again) again = true;
    else
    {
      reason = hold.result === 'not valid' ? `the second hold of ${candidates[candidate]} was not valid two times` : `the second hold of ${candidates[candidate]} was not held`;
      candidate++;
      again = false;
    }
  }
  let next = null;
  if (limit === null) next = { rate: order[index], reason: rerun ? 'rerun' : 'sweep' };
  else if (lower === null && candidate < candidates.length) next = { rate: candidates[candidate], reason: again ? 'rerun' : 'second hold' };
  if (next && late())
  {
    limit ??= 'time';
    next = null;
    if (lower === null) reason = 'time';
  }
  if (lower === null && next === null && reason === null) reason = candidates.length ? 'not known' : 'no held rate';
  return { next, limit, lower_bound: lower, lower_bound_reason: lower === null ? reason : null };
}

// The report of one hold (RFC 0065), from its records and records of the host. records: the
// records of openLoop, a lifecycle record with its finalized time. from and to: the held span in
// ms. lifecycle: the workload finalizes each event, so the open work is the commits less the
// finalizations; else the admissions less the ends (commit, rejection or failure). criteria and applies: the steady-state
// criteria and the names that apply. intervals and controls: the input of disturbance, with
// limits. generator: { cores, quota }, database: { cores, cpus }, and lagLimit for the flags.
// invalid: the flags that make the hold not valid whatever its verdict, for example
// log_count_differs (the log does not have the committed events). A pilot judges nothing, so its
// result is "recorded", not "held". Its limit is the limit that the measures show, or null.
export function holdReport({ records, from, to, rate, lifecycle, criteria, applies, intervals = [], controls = [], limits, generator = {}, database = {}, lagLimit: lag = null, invalid = [] })
{
  const span = records.filter(({ scheduled }) => scheduled >= from && scheduled < to);
  const counts = holdCounts(records, from, to, lifecycle);
  const latency = holdLatency(records, from, to);
  const committed = span.filter(({ outcome }) => outcome === 'committed');
  const [starts, ends] = lifecycle
    ? [committed.map(({ done }) => done), committed.filter(({ finalized }) => Number.isFinite(finalized)).map(({ finalized }) => finalized)]
    : [span.filter(({ outcome }) => outcome !== 'dropped').map(({ scheduled }) => scheduled), span.filter(({ outcome, done }) => outcome !== 'dropped' && Number.isFinite(done)).map(({ done }) => done)];
  const points = openWork(starts, ends, from, to);
  const work = slope(points);
  const growth = work === null ? null : work / rate;
  // The clock gives a binary fraction, so the difference of a hold of 600 s can be 599.9999999999999.
  // toFixed removes this error only: a hold that is 1 microsecond too short still fails.
  const heldSeconds = Number(((to - from) / 1000).toFixed(9));
  const measures = holdMeasures({ counts, latency: lifecycle ? latency : { ...latency, to_finalization: undefined }, growth, heldSeconds });
  const judged = verdict(measures, criteria, applies);
  const flags = generatorFlags({ generatorCores: generator.cores ?? null, quota: generator.quota ?? null, lagP99: latency.schedule_lag.p99_ms, lagLimit: lag });
  const signals = disturbance(intervals, controls, limits);
  const judgedResult = holdResult({ passed: judged.passed, disturbed: signals.disturbed, unknown: signals.unknown });
  const { disturbed } = judgedResult;
  const pilot = isPilot(criteria);
  const result = invalid.length ? 'not valid' : pilot ? 'recorded' : judgedResult.result;
  const shown = limitOf({ flags, databaseCores: database.cores ?? null, databaseCpus: database.cpus ?? null, failed: judged.failed, dropped: counts.dropped });
  const limit = result === 'not held' || (result === 'recorded' && !shown.startsWith('not known')) ? shown : null;
  return { kind: 'open', rate, counts, latency, open_work: points, measures, verdict: judged, flags, disturbance: signals, result, disturbed, limit, invalid };
}

// The limit of the drain after the stop, in ms: the queue of 1 s, the query timeout of 2 s of a
// writer and the finalization wait of 5 s, with 2 s of margin.
export const DRAIN_MS = 10000;

// The time of the setup of one hold, in ms: the clone, the connections and the warm-up calls of
// one event for each writer. An estimate with margin, for the deadline of the sweep only.
export const SETUP_MS = 60000;

// A run with no value for each criterion is a pilot (RFC 0065): each rate runs, and the verdict
// only records.
export function isPilot(criteria)
{
  return Object.values(criteria).every(value => value === null);
}

// The times of one hold in seconds (RFC 0065, "Rules of the steady-state values"): the warm-up is
// 1 time autovacuum_naptime, and the held span 2 times checkpoint_timeout, unless WARM and HOLD
// give them. settings: the values of the server in seconds.
export function holdTimes({ warmSeconds = null, holdSeconds = null, settings = {} })
{
  const warm = warmSeconds ?? settings.autovacuum_naptime ?? null;
  const hold = holdSeconds ?? (Number.isFinite(settings.checkpoint_timeout) ? 2 * settings.checkpoint_timeout : null);
  if (!Number.isFinite(warm) || !Number.isFinite(hold) || warm < 0 || hold <= 0) throw new Error(`the times of a hold are not known: warm-up ${warm}, held span ${hold}`);
  return { warm_seconds: warm, hold_seconds: hold, warm_source: warmSeconds === null ? 'autovacuum_naptime' : 'WARM', hold_source: holdSeconds === null ? '2 x checkpoint_timeout' : 'HOLD' };
}

// The seconds of one S2 control (RFC 0065): 15 s for the closed loop, 30 s for an open loop.
export function controlSeconds(type)
{
  return type === 'closed' ? 15 : 30;
}

// The time that one hold can take, in ms, for the deadline of the sweep: the setup, the warm-up,
// the held span and the drain, and each control before and after the hold, each on its own copy
// with its setup and its drain.
export function holdBudgetMs({ warm_seconds: warm, hold_seconds: hold }, control = [])
{
  return SETUP_MS + (warm + hold) * 1000 + DRAIN_MS + 2 * control.reduce((total, type) => total + SETUP_MS + controlSeconds(type) * 1000 + DRAIN_MS, 0);
}

// The times of the samples of the signals in the held span [from, to), in ms: each step of 10 s
// from the start, and the end. A last interval below minMs is not sampled, because /proc/stat
// counts in ticks of 10 ms: an interval of a few ticks gives noise, and the largest value would
// take it. The ticks of that remainder are then in no interval.
export function sampleTimes(from, to, step = 10000, minMs = 1000)
{
  const times = [];
  for (let at = from; at <= to; at += step) times.push(at);
  if (to - times.at(-1) >= minMs) times.push(to);
  return times;
}

// The S2 measure of one control (RFC 0065): the CPU time of the database, in microseconds, for
// each committed event, and its ratio to the reference. With no reference (the pilot), or no
// event, the ratio is null. quiet: the S4 rule over the control.
export function controlResult({ type, when, usecBefore, usecAfter, events, reference = null, quiet: calm = false })
{
  const known = Number.isFinite(usecBefore) && Number.isFinite(usecAfter) && usecAfter >= usecBefore && events > 0;
  const cpu = known ? (usecAfter - usecBefore) / events : null;
  return { type, when, events, cpu_per_event: cpu, ratio: cpu !== null && reference > 0 ? cpu / reference : null, quiet: calm };
}

// The ratios of the controls for disturbance: only the controls of the reference type. A control
// with no ratio gives NaN, so S2 is unknown when it has a limit. With no reference, no ratio.
export function controlRatios(controls, reference)
{
  if (!reference?.type || !(reference.cpu_per_event > 0)) return [];
  return controls.filter(({ type }) => type === reference.type).map(({ ratio }) => ratio ?? NaN);
}

// The four rates of a hold (RFC 0065), in events per second of the held span [from, to), each
// from its own count: the commits of the generator, the assignments of the log (each publication
// gets its assignment), the notifications that the consumers got, and the finalizations of the
// log. log: the counts of the log in the same span, { assignments, finalizations }, from a count
// in SQL; null for a workload with no consumer group. A count that is not known (null) gives a
// null rate. notices: the times of the notifications.
export function fourRates({ records, from, to, log = null, notices = [] })
{
  const seconds = (to - from) / 1000;
  const inSpan = time => Number.isFinite(time) && time >= from && time < to;
  const rate = count => Number.isFinite(count) ? count / seconds : null;
  return {
    commits: records.filter(({ outcome, done }) => outcome === 'committed' && inSpan(done)).length / seconds,
    assignments: log ? rate(log.assignments) : null,
    notifications: log ? notices.filter(inSpan).length / seconds : null,
    finalizations: log ? rate(log.finalizations) : null,
  };
}

// The counts of the times in each step of step ms from `from`, up to `to`, for example the
// commits of each 10 s from the start of the warm-up (the duration rule of RFC 0065). The last
// step can be shorter; its ms gives its length.
export function stepCounts(times, from, to, step = 10000)
{
  const steps = [];
  for (let at = from; at < to; at += step) steps.push({ from_ms: at - from, ms: Math.min(step, to - at), count: 0 });
  for (const time of times) if (Number.isFinite(time) && time >= from && time < to) steps[Math.floor((time - from) / step)].count++;
  return steps;
}

// The reservation of an open-loop run (RFC 0065). start and end: the CPU list and the label of
// the generator at the start (before the database starts) and at the end of the run. A run
// with a criterion value needs CPUSET and a generator with the label reserved, and refuses a
// change of the list; a pilot only flags each hold.
export function reservationFacts({ pilot, cpuset, start, end = start })
{
  const problems = [];
  if (!cpuset) problems.push('no_cpuset');
  if (start?.label !== 'reserved') problems.push('generator_not_reserved');
  if (end?.cpus !== start?.cpus || end?.label !== start?.label) problems.push('generator_list_changed');
  return pilot ? { refusals: [], flags: problems } : { refusals: problems, flags: [] };
}

// The refusals of an open-loop run before the database starts (RFC 0065). An S2 limit needs a
// control of the reference type in CONTROL, or S2 is never known. The committed limits are from
// one pilot, so a run must match it (item 22): each CPU pair of the run (the database and the
// generator) needs its S1 limit, the database needs the profile of the S2 reference, and an S3
// or S4 limit needs the slice, which S3 and S4 read. run is { cpuset, generator, cpu,
// memoryGiB, cgroupParent }; with no run, only CONTROL is examined.
export function openRefusals({ limits, reference, control = [], run = null })
{
  const problems = [];
  const has = value => value !== null && value !== undefined;
  if (has(limits.s2) && !control.includes(reference?.type)) problems.push(`S2 has a limit, but CONTROL (${control.join(',') || 'none'}) has no control of the reference type ${reference?.type ?? 'null'}`);
  if (!run) return problems;
  if (limits.s1 && typeof limits.s1 === 'object')
  {
    for (const pair of [run.cpuset, run.generator].filter(Boolean))
      if (!has(limits.s1[pair])) problems.push(`S1 has no limit for the CPU pair ${pair}: the limits are for ${Object.keys(limits.s1).join(' and ') || 'no pair'}`);
  }
  const profile = reference?.profile;
  if (has(limits.s2) && profile)
  {
    const cpus = run.cpuset ? run.cpuset.split(',').flatMap(part =>
    {
      const [from, to = from] = part.split('-').map(Number);
      return Array.from({ length: to - from + 1 }, (_, index) => from + index);
    }).length : null;
    const quota = run.cpu ?? null;
    if (cpus !== profile.logical_cpus || quota !== profile.cpu_quota || run.memoryGiB !== profile.memory_gib)
      problems.push(`S2 has a reference of ${profile.logical_cpus} logical CPUs, the CPU quota ${profile.cpu_quota ?? 'none'} and ${profile.memory_gib} GiB, but the database has ${cpus ?? 'no CPU list'}, the CPU quota ${quota ?? 'none'} and ${run.memoryGiB} GiB`);
  }
  if ((limits.s3 || has(limits.s4)) && !run.cgroupParent) problems.push('S3 and S4 have a limit, but the database has no slice (CGROUP_PARENT), so they are not known');
  return problems;
}

// Runs the arrivals of an open loop to stopAt, then drains it (RFC 0065). clock gives the time in
// ms; wait(ms) lets the I/O run, and can throw to cancel. The loop ticks each 1 ms. After the
// stop, the queue and the open operations drain up to drainMs, and settled() adds a condition,
// for example the finalizations. Then abandon() fails each arrival with no outcome. Returns the
// drain time and the number of arrivals that the drain did not finish.
export async function runLoop(loop, { clock, wait, stopAt, drainMs = DRAIN_MS, settled = () => true })
{
  while (clock() < stopAt)
  {
    loop.tick(clock());
    await wait(1);
  }
  // The last tick releases each arrival before stopAt, also when the loop has no stopAt.
  loop.tick(Math.min(clock(), stopAt - 1e-9));
  loop.stop();
  const stopped = clock();
  while ((loop.inFlight() || loop.waiting() || !settled()) && clock() - stopped < drainMs) await wait(5);
  const abandoned = loop.records.filter(({ outcome }) => outcome === null).length;
  loop.abandon();
  return { drain_ms: clock() - stopped, abandoned };
}

// The holds of one open-loop run (RFC 0065). hold(next) runs one hold and returns its report, with
// result and limit; sweep decides each next step. clock gives the time in ms, and deadline the
// last end of a hold. Returns the holds and the end of the sweep.
export async function runSweep({ rates, pilot, deadline, holdMs, clock, hold })
{
  const holds = [];
  for (;;)
  {
    const step = sweep(rates, holds, { now: clock(), deadline, holdMs, pilot });
    if (!step.next) return { holds, limit: step.limit, lower_bound: step.lower_bound, lower_bound_reason: step.lower_bound_reason };
    holds.push({ ...await hold(step.next), rate: step.next.rate, reason: step.next.reason });
  }
}
