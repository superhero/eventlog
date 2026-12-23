// The rules of the cause search of item 17 (RFC 0061, "Rules of the cause search"), as pure
// functions, so a test proves each limit with synthetic input (SOP 0021, step 7). qa/latency.js
// uses them in each measurement window.
//
// A call is { writer, submitted, ended, error }: the index of the writer, the times in ms from
// the start of the window, and the SQLSTATE or null. ended is null while the call is open, and
// for an unfinished call.

// A call is late when it is open for more than 20 ms. A call that started before the release of
// the fixture lock is late only when it is open 100 ms after the release: the largest value in
// the 41 held windows of 2026-12-16 with no failure is 52 ms.
export const LATE_MS = 20;
export const HELD_LATE_MS = 100;
// A long event: a call open for more than 100 ms (after the release, for a call that started
// before it), or a failed call.
export const LONG_MS = 100;
// A call that started at most 1 ms after another call started at the same time: the start
// barrier sends the first call of each writer within microseconds.
export const PASS_MARGIN_MS = 1;
// The sampler reads the backends each 10 ms while a call is late, at most 100 times in a window.
export const SAMPLE_INTERVAL_MS = 10;
export const MAX_SAMPLES = 100;

// The time from which a call counts as open: the release for a call that started before it.
const openFrom = (call, release) => release !== null && call.submitted < release ? release : call.submitted;

// True when a call is late at the time now (ms from the start of the window).
export function lateAt(call, now, release = null)
{
  const limit = release !== null && call.submitted < release ? HELD_LATE_MS : LATE_MS;
  return now - openFrom(call, release) > limit;
}

// The late calls of a window. end: the time that an unfinished call counts to.
export function lateCalls(calls, { release = null, end } = {})
{
  return calls.filter(call => lateAt(call, call.ended ?? end, release));
}

// True when a call is a long event of rule R1.
export function longCall(call, { release = null, end } = {})
{
  return call.error !== null && call.error !== undefined || (call.ended ?? end) - openFrom(call, release) > LONG_MS;
}

// The late calls that a call of another writer passed: it started more than 1 ms later and
// ended first. Only the writers of one shared aggregate wait in one queue.
export function passedCalls(calls, { shared, release = null, end } = {})
{
  if (!shared) return [];
  return lateCalls(calls, { release, end }).map(call =>
  {
    const until = call.ended ?? end;
    const passers = calls.filter(other => other.writer !== call.writer && other.ended !== null && other.submitted > call.submitted + PASS_MARGIN_MS && other.ended < until);
    return { ...call, passed_by: passers.length };
  }).filter(call => call.passed_by > 0);
}

// A sample is { at_ms, backends: [{ pid, writer, state, wait_event_type, wait_event,
// blocking_pids }] }. writer is the index of the writer, or null for another backend.
const waitOf = backend => backend.wait_event_type ? `${backend.wait_event_type}:${backend.wait_event}` : null;

// The class of a window: passed, or the most frequent wait of the root backends (the active
// writers that wait for no other backend), or none. A root on a CPU (no wait event) counts as
// none, and a Lock wait does not count. A tie takes the first name in sort order.
export function windowClass(calls, samples, options = {})
{
  if (passedCalls(calls, options).length) return 'passed';
  const counts = new Map();
  for (const sample of samples)
  {
    for (const backend of sample.backends)
    {
      const wait = waitOf(backend) ?? 'none';
      if (backend.writer === null || backend.state !== 'active' || backend.blocking_pids.length || wait.startsWith('Lock:')) continue;
      counts.set(wait, (counts.get(wait) ?? 0) + 1);
    }
  }
  const sorted = [...counts].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
  return sorted.length ? sorted[0][0] : 'none';
}

// The backend that blocks a call, from the first sample in the open time of the call where its
// writer waits for another backend, with the wait of that backend (null: no wait event, so it
// runs on a CPU). The sampler sends its query at at_ms and has the result read_ms later, so a
// sample counts only when the two times are in the open time. The chain of blocking backends is
// followed to a backend that waits for no other. null when no sample names one.
export function blockerOf(call, samples, end)
{
  const until = call.ended ?? end;
  for (const sample of samples)
  {
    if (sample.at_ms < call.submitted || sample.at_ms + (sample.read_ms ?? 0) > until) continue;
    const own = sample.backends.find(backend => backend.writer === call.writer);
    if (!own?.blocking_pids.length) continue;
    const seen = new Set([own.pid]);
    let blocker = sample.backends.find(backend => backend.pid === own.blocking_pids[0]);
    while (blocker?.blocking_pids.length && !seen.has(blocker.pid))
    {
      seen.add(blocker.pid);
      const next = blocker.blocking_pids[0];
      blocker = sample.backends.find(backend => backend.pid === next);
    }
    if (blocker && !blocker.blocking_pids.length) return { at_ms: sample.at_ms, pid: blocker.pid, writer: blocker.writer, state: blocker.state, wait: waitOf(blocker) };
  }
  return null;
}

// The long events of one window, each judged alone (rule R1): each long call, with its class
// and its blocker.
export function longEvents(calls, samples, options = {})
{
  const cls = windowClass(calls, samples, options);
  return calls.filter(call => longCall(call, options)).map(call => ({ ...call, class: cls, blocker: blockerOf(call, samples, options.end) }));
}

// Rule R1: the cause is found when the probe gives the timeline, or when a long event has the
// class passed or a canceled call (57014), and a sample names the backend that blocks it.
// Otherwise the result lists the classes, so the pressure changes of the windows of class
// none decide between H2 and H3.
export function searchResult(events, { probe = false } = {})
{
  if (probe) return { found: true, by: 'probe', event: null };
  const event = events.find(one => (one.class === 'passed' || one.error === '57014') && one.blocker !== null);
  if (event) return { found: true, by: 'samples', event };
  return { found: false, by: null, event: null, classes: [...new Set(events.map(one => one.class))].sort() };
}

// The calls of one writer from the raw latencies and client delays of a report of 2026-12-16,
// which has no start time of a call: each call starts after the delay that follows the call
// before it. extra: calls that the raw values do not hold, such as a canceled call, as
// { index, length, error }: the call at that position, with its length in ms.
export function callsFromRaw(writer, latencies, delays, extra = [])
{
  const lengths = latencies.map(length => ({ length, error: null }));
  for (const call of [...extra].sort((a, b) => a.index - b.index)) lengths.splice(call.index, 0, { length: call.length, error: call.error });
  const calls = [];
  let time = 0;
  for (const [index, call] of lengths.entries())
  {
    if (index > 0) time += delays[index - 1] ?? 0;
    calls.push({ writer, submitted: time, ended: time + call.length, error: call.error });
    time += call.length;
  }
  return calls;
}

// The lines of the server log for the cause search: each cancel with its CONTEXT and STATEMENT
// lines, and each checkpoint line. A line that starts with a tab continues the line before it.
export function serverEvents(text)
{
  const cancels = [];
  const checkpoints = [];
  let current = null;
  for (const line of text.split('\n'))
  {
    if (/canceling statement|lock timeout|deadlock detected/u.test(line))
    {
      current = [line];
      cancels.push(current);
    }
    else if (current && (/^\S.*\b(CONTEXT|STATEMENT|DETAIL|HINT):/u.test(line) || line.startsWith('\t'))) current.push(line);
    else
    {
      current = null;
      if (/checkpoint (starting|complete)/u.test(line)) checkpoints.push(line);
    }
  }
  return { cancels: cancels.map(lines => lines.join('\n')), checkpoints };
}

// The test of the checkpoint before each window (RFC 0061, "Rule of the test of the checkpoint
// before each window"). The commit counts of the WAL record of a window with K writers: 1, K
// and 2 × K. The first commits are the first K.
export const walMarks = writers => [...new Set([1, writers, 2 * writers])];

// The change of each WAL counter of pg_stat_wal and of the WAL rows of pg_stat_io, from before
// the window to after the drain, or null when one value is not a number. The times of
// pg_stat_io are null when track_wal_io_timing is off: PostgreSQL does not count them.
export function walChanges(before, after, timing)
{
  const keys = ['wal_records', 'wal_fpi', 'wal_bytes', 'wal_buffers_full', 'writes', 'fsyncs', 'write_time', 'fsync_time'];
  const number = value => typeof value === 'number' && Number.isFinite(value);
  return Object.fromEntries(keys.map(key => [key, (timing || !key.endsWith('_time')) && number(before?.[key]) && number(after?.[key]) ? after[key] - before[key] : null]));
}

// A window of the test: { group, long, fpi }. group: the section, the condition and the
// template. long: the window has a long event of R1. fpi: the count of full-page images of the
// database copy in the first commits, or null when it is not known.
export function checkpointWindow(measurement)
{
  return { database: measurement.database, group: measurement.wal?.group ?? null, long: (measurement.long_events?.length ?? 0) > 0, fpi: measurement.wal?.first_commits?.fpi ?? null, first_ms: measurement.wal?.first_calls_ms ?? null };
}

// The outcome: holds when each window with a long event has more full-page images in its
// first commits than the largest value of the windows of its group with no long event. does
// not hold when one has a count at or below that value. not tested when no window has a long
// event, or such a window or its group has no value.
export function checkpointTest(windows)
{
  const known = value => typeof value === 'number' && Number.isFinite(value);
  const judged = windows.filter(window => window.long).map(window =>
  {
    const others = windows.filter(other => !other.long && other.group !== null && other.group === window.group && known(other.fpi)).map(other => other.fpi);
    return { database: window.database, group: window.group, fpi: window.fpi, others: others.length, others_max: others.length ? Math.max(...others) : null };
  });
  if (!judged.length) return { outcome: 'not tested', reason: 'no window with a long event', windows: judged };
  if (judged.some(window => !known(window.fpi) || window.others_max === null)) return { outcome: 'not tested', reason: 'a window with a long event or its group has no value', windows: judged };
  return { outcome: judged.every(window => window.fpi > window.others_max) ? 'holds' : 'does not hold', reason: null, windows: judged };
}

// Rule 2 of the test, which needs no long event: the time of the first K commits of a window,
// the largest length of the first call of each writer (an unfinished call counts to end).
// null when a writer has no call.
export function firstCallsTime(calls, writers, end)
{
  const lengths = Array.from({ length: writers }, (_, writer) =>
  {
    const first = calls.filter(call => call.writer === writer).sort((a, b) => a.submitted - b.submitted)[0];
    return first ? (first.ended ?? end) - first.submitted : null;
  });
  return lengths.some(length => length === null) ? null : Math.max(...lengths);
}

// A value at a fraction of the sorted values: the value at the index floor(fraction × (n − 1)).
const at = (values, fraction) =>
{
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(fraction * (sorted.length - 1))];
};

// Rule 2: in each group, the windows split at the median count of full-page images: the upper
// half above the median, the lower half at or below it. A group has an effect when the median
// first-K time of the upper half is above the p75 of the lower half. holds when at least 3 of 4
// of the groups with both halves have an effect. not tested when no group has both halves.
// A window is { group, fpi, first_ms }; a window with no value does not count.
export function fpiTimeTest(windows)
{
  const known = value => typeof value === 'number' && Number.isFinite(value);
  const groups = new Map();
  for (const window of windows.filter(one => one.group !== null && known(one.fpi) && known(one.first_ms))) groups.set(window.group, [...groups.get(window.group) ?? [], window]);
  const judged = [...groups].map(([group, members]) =>
  {
    const middle = at(members.map(one => one.fpi), 0.5);
    const upper = members.filter(one => one.fpi > middle).map(one => one.first_ms);
    const lower = members.filter(one => one.fpi <= middle).map(one => one.first_ms);
    const both = upper.length > 0 && lower.length > 0;
    const upperMedian = both ? at(upper, 0.5) : null;
    const lowerP75 = both ? at(lower, 0.75) : null;
    return { group, windows: members.length, median_fpi: middle, upper: upper.length, lower: lower.length, upper_median_ms: upperMedian, lower_p75_ms: lowerP75, effect: both ? upperMedian > lowerP75 : null };
  }).sort((a, b) => a.group < b.group ? -1 : 1);
  const split = judged.filter(one => one.effect !== null);
  const effects = split.filter(one => one.effect).length;
  const outcome = split.length === 0 ? 'not tested' : 4 * effects >= 3 * split.length ? 'holds' : 'does not hold';
  return { outcome, groups_split: split.length, groups_with_effect: effects, groups: judged };
}

// The disk question goes to the developer only when neither rule holds.
export const diskQuestion = (first, second) => first.outcome !== 'holds' && second.outcome !== 'holds';
