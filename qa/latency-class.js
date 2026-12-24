import { disturbanceLimits } from './capacity-core.js';
import { longCall, rootBackend } from './latency-core.js';

// The rules of the trust in a latency result (RFC 0061, "Rules of the trust in a latency
// result", T1 to T7), as pure functions, so a test proves each limit with synthetic input. A
// value that is not known always gives the weaker answer: no attribution, or the class
// "upper bound".

// T4: a flush or a write of the device is slow above 10 ms. The largest commit in the two probes
// of 2026-12-23 was 7.84 ms, and a commit has one write and one flush.
export const SLOW_REQUEST_MS = 10;
// A slow write counts only when the database wrote less than this share of the bytes of the device
// in the window. Otherwise its own writes, for example from a change of the code, can be the cause.
export const OWN_WRITE_SHARE = 0.5;
export const MIN_FLUSH_SAMPLES = 3;
// T3: the largest time of one clock read for track_wal_io_timing.
export const TIMING_LOOP_NS = 100;
// T1: the limits of a reference. The neighbor CPU and the throttle rate are R5 of RFC 0061. The
// writes of the other cgroups are S3 of RFC 0065, for each 10 s.
export const REFERENCE_LIMITS = { neighbor_cpu_share: disturbanceLimits.s4, package_throttles_per_minute: 5, other_writes_per_10s: disturbanceLimits.s3 };

const FLUSH_WAITS = new Set(['IO:WalSync', 'LWLock:WALWrite']);
// The SQLSTATEs of a time limit: the statement timeout and the lock timeout.
const TIME_LIMITS = new Set(['57014', '55P03']);
const known = value => typeof value === 'number' && Number.isFinite(value);

// The time of one clock read in ns from the output of pg_test_timing, or null.
export function timingLoopNs(text)
{
  const match = /^(?:Per loop|Average loop) time including overhead: (\d+(?:\.\d+)?) ns/mu.exec(text ?? '');
  return match ? Number(match[1]) : null;
}

// The block device that a cgroup wrote most to, as "<major>:<minor>", from the text of io.stat,
// or null.
export function databaseDevice(text)
{
  const devices = [...(text ?? '').matchAll(/^(\d+:\d+) .*\bwbytes=(\d+)/gmu)].map(([, device, bytes]) => ({ device, bytes: Number(bytes) }));
  const largest = devices.sort((a, b) => b.bytes - a.bytes)[0];
  return largest?.bytes > 0 ? largest.device : null;
}

// The counters of one device in the text of /proc/diskstats: the write operations, their bytes
// and time, and the flushes and their time, or null. A kernel before 5.5 has no flush fields.
export function diskCounters(text, device)
{
  if (!device) return null;
  const [major, minor] = device.split(':');
  for (const line of (text ?? '').split('\n'))
  {
    const fields = line.trim().split(/\s+/u);
    if (fields[0] !== major || fields[1] !== minor) continue;
    if (fields.length < 20) return null;
    const value = index => Number(fields[index]);
    return { writes: value(7), write_bytes: value(9) * 512, write_ms: value(10), flushes: value(18), flush_ms: value(19) };
  }
  return null;
}

// The change of the counters of the device between two reads, or null.
export function diskChange(before, after)
{
  if (!before || !after) return null;
  const change = Object.fromEntries(['writes', 'write_bytes', 'write_ms', 'flushes', 'flush_ms'].map(key => [key, after[key] - before[key]]));
  return Object.values(change).every(value => known(value) && value >= 0) ? change : null;
}

// The change of the device in the open time of a call. reads: { at_ms, ...diskCounters } in
// ascending order. The first read at or after the start leaves out the flushes before it, and the
// last read at or before the end is the read at the end of the call, so the fast flushes after a
// slow one do not hide it.
export function diskInSpan(reads, from, until)
{
  const inside = reads.filter(read => read.at_ms >= from && read.at_ms <= until);
  return inside.length < 2 ? null : diskChange(inside[0], inside.at(-1));
}

// T4: is a long event limited by the disk? call: a call of qa/latency-core.js. The facts stay in
// the report, so a reader can apply the rule again. A flush of the WAL is a write to the device
// and a flush of its cache, so one of the two must be slow. ownShare: the bytes that the database
// wrote, as a share of the bytes of the device in the window, or null.
export function attributeCall(call, samples, reads, { release = null, end, ownShare = null } = {})
{
  const from = release !== null && call.submitted < release ? release : call.submitted;
  const until = call.ended ?? end;
  const own = samples.filter(sample => sample.at_ms >= from && sample.at_ms + (sample.read_ms ?? 0) <= until);
  const flushing = own.filter(sample =>
  {
    const root = rootBackend(sample, call.writer);
    return root?.state === 'active' && FLUSH_WAITS.has(`${root.wait_event_type}:${root.wait_event}`);
  }).length;
  const disk = diskInSpan(reads, from, until);
  const facts = { open_ms: until - from, samples: own.length, flush_samples: flushing, disk, mean_flush_ms: disk?.flushes > 0 ? disk.flush_ms / disk.flushes : null,
    mean_write_ms: disk?.writes > 0 ? disk.write_ms / disk.writes : null, own_write_share: ownShare };
  const slow = (mean, total) => mean !== null && mean > SLOW_REQUEST_MS && total >= facts.open_ms / 2;
  const slowFlush = slow(facts.mean_flush_ms, disk?.flush_ms);
  const slowWrite = slow(facts.mean_write_ms, disk?.write_ms);
  const reasons = [];
  if (call.error !== null && call.error !== undefined && !TIME_LIMITS.has(call.error)) reasons.push(`the error ${call.error} is not a time limit`);
  if (own.length < MIN_FLUSH_SAMPLES) reasons.push(`only ${own.length} samples in the open time`);
  else if (!(flushing > own.length / 2)) reasons.push(`${flushing} of ${own.length} samples wait for the WAL flush`);
  if (disk === null) reasons.push('the counters of the device are not known');
  else if (!slowFlush && !slowWrite) reasons.push(`the device was not slow: ${disk.flushes} flushes took ${disk.flush_ms} ms, and ${disk.writes} writes took ${disk.write_ms} ms`);
  else if (!slowFlush && !known(ownShare)) reasons.push('the share of the database in the writes is not known');
  else if (!slowFlush && !(ownShare < OWN_WRITE_SHARE)) reasons.push(`the database wrote ${(100 * ownShare).toFixed(0)} % of the bytes of the device`);
  return { disk_limited: reasons.length === 0, by: reasons.length ? null : slowFlush ? 'flush' : 'write', reasons, ...facts };
}

// The attribution of one window: disk_limited when a long event is limited by the disk, and
// failure_disk_limited when the window has failed calls and each one is. An unfinished call is a
// failed call.
export function attributeWindow(calls, samples, reads, options = {})
{
  const events = calls.filter(call => longCall(call, options) || call.ended === null)
    .map(call => ({ writer: call.writer, submitted: call.submitted, failed: call.ended === null || (call.error ?? null) !== null, ...attributeCall(call, samples, reads, options) }));
  const failed = events.filter(event => event.failed);
  return { disk_limited: events.some(event => event.disk_limited), failure_disk_limited: failed.length ? failed.every(event => event.disk_limited) : null, events };
}

// T5: the status and the exit code of a run. Only a complete run exits 0. failure: null, or { disk_limited } of the stop.
export function runStatus({ failure = null, problems = [], diskLimitedWindows = 0 })
{
  if (failure) return { status: failure.disk_limited === true ? 'disk-limited' : 'failed', exit: 1 };
  if (problems.length) return { status: 'not valid', exit: 1 };
  return diskLimitedWindows > 0 ? { status: 'disk-limited', exit: 1 } : { status: 'complete', exit: 0 };
}

// The other containers of QA runs, from container records { name, run }: each one whose label
// eventlog.qa.run is not the label of this run.
export const otherRuns = (records, ownRun) => records.filter(record => record.run !== ownRun);

// The conditions of a reference that are known before the run and at its end. Each reason names
// the value.
function hostReasons({ isolation, generator, neighbors, dirty })
{
  const reasons = [];
  if (isolation !== 'reserved') reasons.push(`the database is ${isolation ?? 'not known'}, not reserved`);
  if (generator?.label !== 'reserved') reasons.push(`the generator is ${generator?.label ?? 'not known'}, not reserved`);
  if (!Array.isArray(generator?.shared)) reasons.push('the CPUs that the generator shares with the database are not known');
  else if (generator.shared.length) reasons.push(`the generator can use the CPUs ${generator.shared.join(',')} of the database`);
  if (!Array.isArray(neighbors)) reasons.push('the other QA containers are not known');
  else if (neighbors.length) reasons.push(`${neighbors.length} other QA containers: ${neighbors.slice(0, 5).map(one => one.name ?? 'no name').join(', ')}${neighbors.length > 5 ? ' and more' : ''}`);
  if (dirty !== false) reasons.push(dirty === true ? 'the tree has a local change' : 'the state of the tree is not known');
  return reasons;
}

// T7: the reasons to refuse the start of a run that asks for a reference.
export const referenceRefusal = facts => hostReasons(facts);

// T1: the class of a run from its evidence. evidence: { status, problems, isolation,
// isolation_end, generator, neighbors, dirty, neighbor_cpu_share, package_throttles_per_minute,
// other_writes_per_10s, unmeasured_windows, receipt_label }. receipt_label is undefined when no
// adapter gave one.
export function runClass(evidence)
{
  if (!['complete', 'disk-limited', 'not valid'].includes(evidence.status) || evidence.completed !== true) return { class: 'none', reasons: [`the run did not complete: ${evidence.status ?? 'no status'}`] };
  const reasons = hostReasons(evidence);
  const above = (value, limit, name) =>
  {
    if (!known(value)) reasons.push(`${name}: not known`);
    else if (value > limit) reasons.push(`${name}: ${value}, above ${limit}`);
  };
  if (!Array.isArray(evidence.problems)) reasons.push('the environment problems are not known');
  else if (evidence.problems.length) reasons.push(`${evidence.problems.length} environment problems`);
  if (evidence.status === 'disk-limited') reasons.push('a long event was limited by the disk');
  if (evidence.isolation_end !== 'reserved') reasons.push(`at the end, the database is ${evidence.isolation_end ?? 'not known'}, not reserved`);
  above(evidence.neighbor_cpu_share, REFERENCE_LIMITS.neighbor_cpu_share, 'the CPU share of the neighbors');
  above(evidence.package_throttles_per_minute, REFERENCE_LIMITS.package_throttles_per_minute, 'the package throttle events for each minute');
  above(evidence.other_writes_per_10s?.write_bytes, REFERENCE_LIMITS.other_writes_per_10s.write_bytes, 'the bytes that other cgroups wrote for each 10 s');
  above(evidence.other_writes_per_10s?.write_ops, REFERENCE_LIMITS.other_writes_per_10s.write_ops, 'the writes of other cgroups for each 10 s');
  if (evidence.unmeasured_windows !== 0) reasons.push(`${evidence.unmeasured_windows ?? 'an unknown number of'} windows with no flush time or no disk counters`);
  if (evidence.receipt_label !== undefined && evidence.receipt_label !== 'alone') reasons.push(`the label of the receipt is "${evidence.receipt_label}"`);
  return { class: reasons.length ? 'upper bound' : 'reference', reasons };
}

// The trust block of a report: the class with its evidence.
export const trust = evidence => ({ ...runClass(evidence), evidence });

// The adapter knows the label of the receipt only after the run. It can only make the class
// weaker: a class of a report that is not a reference stays.
export function withReceiptLabel(block, label)
{
  return trust({ ...block.evidence, receipt_label: label ?? null });
}

// The writes of the other cgroups for each 10 s, from an interval of signalInterval, or null.
export function writesPer10s(interval)
{
  if (!interval?.s3 || !(interval.ms > 0)) return null;
  return { write_bytes: interval.s3.write_bytes * 10_000 / interval.ms, write_ops: interval.s3.write_ops * 10_000 / interval.ms };
}

// T6: is a comparison of this run with an earlier run a proof? Only between two references.
export function comparisonProof(current, baseline)
{
  const reasons = [['this run', current], ['the baseline', baseline]].filter(([, cls]) => cls !== 'reference').map(([name, cls]) => `${name} has ${cls ? `the class "${cls}"` : 'no class'}`);
  return { proof: reasons.length === 0, reasons };
}
