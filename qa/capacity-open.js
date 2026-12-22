// The open-loop generator and the rules of a hold (RFC 0065, "Parallel runs"). A pure module: the
// clock and the send function are parameters, so a test gives them (SOP 0021, step 2). Each time
// is in milliseconds of the given clock.

// The SQLSTATE values of a rejected operation: a lock that is not available, and a statement
// timeout. Another error is a failure.
export const rejectedStates = ['55P03', '57014'];

// The CPU time of another container of bench.slice above which an interval is not quiet: 5 % of
// one CPU. An idle container uses 0.12 % (RFC 0061).
export const S4_LIMIT = 0.05;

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
// after stop(), release nothing. Each record keeps k, scheduled, queued, sent, done and outcome.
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
  const start = (record, connection) =>
  {
    record.connection = connection;
    record.sent = clock();
    let called = false;
    send(connection, record, error =>
    {
      if (called) return;
      called = true;
      record.done = clock();
      record.outcome = outcomeOf(error);
      record.sqlstate = error?.code ?? null;
      if (waiting.length && !stopped) start(waiting.shift(), connection);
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
    records,
    inFlight: () => records.filter(record => record.sent !== null && record.done === null).length,
    waiting: () => waiting.length,
  };
}

// The counts of the arrivals that are scheduled in [from, to). offered = admitted + dropped, and
// admitted = committed + rejected + failed + not_sent + in_flight. A queued arrival that the stop
// left is not sent. in_flight is 0 after the drain.
export function holdCounts(records, from, to)
{
  const span = records.filter(({ scheduled }) => scheduled >= from && scheduled < to);
  const count = test => span.filter(test).length;
  return {
    offered: span.length,
    admitted: count(({ outcome }) => outcome !== 'dropped'),
    dropped: count(({ outcome }) => outcome === 'dropped'),
    committed: count(({ outcome }) => outcome === 'committed'),
    rejected: count(({ outcome }) => outcome === 'rejected'),
    failed: count(({ outcome }) => outcome === 'failed'),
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

// The open work at the end of each step in (from, to]: the commits less the finalizations up to
// that time. The times are in ms.
export function openWork(committed, finalized, from, to, step = 1000)
{
  const points = [];
  for (let at = from + step; at <= to; at += step)
    points.push({ at, open: committed.filter(time => time <= at).length - finalized.filter(time => time <= at).length });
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
// open work divided by the offered rate. A workload with no finalization gives no
// finalizationP99 (undefined), so that criterion does not apply.
export function holdMeasures({ counts, latency, growth, heldSeconds })
{
  const errors = counts.offered ? (counts.dropped + counts.rejected + counts.failed) / counts.offered : null;
  return { duration_seconds: heldSeconds, backlog_growth: growth, commit_p99_ms: latency.from_arrival.p99_ms,
    finalization_p99_ms: latency.to_finalization === undefined ? undefined : latency.to_finalization.p99_ms, errors };
}

// The criteria of holdMeasures. duration_seconds is a lower limit; the others are upper limits.
// A measure at its limit passes.
const lowerLimits = ['duration_seconds'];

// The verdict of one hold. A criterion with a null limit only records, as the start gate does.
// A measure that is undefined does not apply. A null measure with a limit fails: it was not
// measured.
export function verdict(measures, criteria)
{
  const checks = Object.entries(criteria).filter(([name]) => measures[name] !== undefined).map(([name, limit]) =>
  {
    const measure = measures[name];
    const passed = limit === null ? true : measure === null ? false : lowerLimits.includes(name) ? measure >= limit : measure <= limit;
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

// An interval is quiet when the CPU time of each other container of bench.slice is below the S4
// limit.
export function quiet(interval, s4 = S4_LIMIT)
{
  return Object.values(interval.s4 ?? {}).every(share => share < s4);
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
// up to a whole percent. Null with no quiet interval.
export function signalLimits(intervals, s4 = S4_LIMIT)
{
  const calm = intervals.filter(interval => quiet(interval, s4));
  if (!calm.length) return { s1: null, s3: null, s4 };
  const largest = values => Math.max(0, ...values);
  return {
    s1: wholePercentUp(2 * largest(calm.flatMap(({ s1 }) => Object.values(s1)))),
    s3: { write_bytes: 2 * largest(calm.map(({ s3 }) => s3.write_bytes)), write_ops: 2 * largest(calm.map(({ s3 }) => s3.write_ops)) },
    s4,
  };
}

// The control of S2 from the controls of the pilot, each { type, cpu_per_event, quiet }. The
// reference of a type is the median of its quiet controls. The pilot keeps the type with the
// narrower quiet range of ratios. Its limit is 2 times the largest quiet deviation from 1, up to
// a whole percent. If each range is above 5 %, S2 only records (limit null).
export function controlLimits(controls)
{
  const types = [...new Set(controls.map(({ type }) => type))].map(type =>
  {
    const values = controls.filter(control => control.type === type && control.quiet).map(({ cpu_per_event: value }) => value);
    const reference = median(values);
    const ratios = reference ? values.map(value => value / reference) : [];
    return { type, reference, quiet: values.length, range: ratios.length ? Math.max(...ratios) - Math.min(...ratios) : null,
      limit: ratios.length ? wholePercentUp(2 * Math.max(...ratios.map(ratio => Math.abs(ratio - 1)))) : null };
  }).filter(({ range }) => range !== null).sort((a, b) => a.range - b.range);
  const best = types[0];
  if (!best || best.range > 0.05) return { type: best?.type ?? null, reference: best?.reference ?? null, limit: null, types };
  return { type: best.type, reference: best.reference, limit: best.limit, types };
}

// The disturbance of one hold (RFC 0065). intervals: the 10 s intervals of the held span, each
// { s1: { <pair>: share }, s3: { write_bytes, write_ops }, s4: { <container>: share } }.
// controls: the S2 controls before and after the hold, each a ratio to the reference. limits:
// { s1, s2, s3: { write_bytes, write_ops }, s4 }; a null limit only records. Each measure is the
// largest value; the deviation of S2 is rounded to 9 decimals, so 0.98 is 0.02 from 1. The hold is
// disturbed when one signal is above its limit.
export function disturbance(intervals, controls, limits)
{
  const largest = values => values.length ? Math.max(...values) : null;
  const signals = {
    s1: { measure: largest(intervals.flatMap(({ s1 }) => Object.values(s1 ?? {}))), limit: limits.s1 },
    s2: { measure: largest(controls.map(ratio => Number(Math.abs(ratio - 1).toFixed(9)))), limit: limits.s2 },
    s3_bytes: { measure: largest(intervals.map(({ s3 }) => s3?.write_bytes ?? 0)), limit: limits.s3?.write_bytes ?? null },
    s3_ops: { measure: largest(intervals.map(({ s3 }) => s3?.write_ops ?? 0)), limit: limits.s3?.write_ops ?? null },
    s4: { measure: largest(intervals.flatMap(({ s4 }) => Object.values(s4 ?? {}))), limit: limits.s4 },
  };
  for (const signal of Object.values(signals)) signal.above = signal.limit !== null && signal.limit !== undefined && signal.measure !== null && signal.measure > signal.limit;
  const reasons = Object.entries(signals).filter(([, { above }]) => above).map(([name, { measure, limit }]) => `${name} is ${measure}, above the limit of ${limit}`);
  return { disturbed: reasons.length > 0, signals, reasons };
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

// The result of one hold. A failed hold that a neighbor disturbed has no verdict: not valid. A
// passed hold stays held with the disturbed mark, because a neighbor only takes resources.
export function holdResult({ passed, disturbed })
{
  if (passed) return { result: 'held', disturbed };
  return { result: disturbed ? 'not valid' : 'not held', disturbed };
}

// The limit of a hold that is not held: the generator when it has a generator flag, else the
// database when it used 90 % or more of its logical CPUs (the rule of generator_limited), else
// not known, with the failed criteria.
export function limitOf({ flags = [], databaseCores = null, databaseCpus = null, failed = [] })
{
  if (flags.some(flag => ['generator_limited', 'generator_allocation_limited', 'generator_schedule_late'].includes(flag))) return 'generator';
  if (Number.isFinite(databaseCores) && databaseCpus > 0 && databaseCores / databaseCpus >= 0.9) return 'database';
  return `not known: ${failed.length ? failed.join(', ') : 'no failed criterion'}`;
}

// The next step of a sweep (RFC 0065). rates: the rates of the run. holds: the holds so far, in
// order, each { rate, result, limit }. The sweep runs the rates in ascending order and stops at
// the first hold that is not held. A not valid hold gets one rerun; a second not valid hold
// stops the sweep. Then the highest held rate gets one more hold. A hold that cannot end before
// the deadline does not start. Returns { next, limit, lower_bound }: next is null at the end.
export function sweep(rates, holds, { now, deadline, holdMs })
{
  const order = [...new Set(rates)].sort((a, b) => a - b);
  let index = 0, rerun = false, limit = null, repeated = false;
  for (const hold of holds)
  {
    if (limit !== null)
    {
      repeated = true;
      continue;
    }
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
  const held = holds.filter(({ result }) => result === 'held').map(({ rate }) => rate);
  const twice = held.filter((rate, position) => held.indexOf(rate) !== position);
  const result = next => ({ next, limit, lower_bound: twice.length ? Math.max(...twice) : null });
  let next = null;
  if (limit === null) next = { rate: order[index], reason: rerun ? 'rerun' : 'sweep' };
  else if (!repeated && held.length) next = { rate: Math.max(...held), reason: 'repeat' };
  if (next && now + holdMs > deadline)
  {
    limit ??= 'time';
    return result(null);
  }
  return result(next);
}
