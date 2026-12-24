import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GATE_LIMIT, allowedCpus, counterDelta, runCollector, runCommit, finishGenerator, generatorFacts, generatorRecord, neighborFacts, ioWrites, ownCgroup, signalCounters, signalInterval, usageUsec, volumeProblems, ancestorLimits, atMemoryLimit, busyShares, cgroupDirectory, cgroupFiles, cleanupProblems, containerProblems, counterReader, cpuList, cpuQuota, environmentProblems, expand, finishEnvironment, hostCounters, hostSettings, lifeSegments, neighborProblems, postgresImage, segmentMemoryFacts, segmentProblems, hostLimits, isolation, mandatoryCounters, memoryFacts, memorySize, parseDatabaseCounters, parseSections, sliceName, spanChanges, spanCounters, spanDelta, spanFacts, startGate } from './environment.js';

const defaults = { cpu: 0.5, memoryGiB: 1, cpuset: null, cgroupParent: null };
const reserved = { cpu: null, memoryGiB: 1, cpuset: '4-6', cgroupParent: 'bench.slice' };

// The text of the cgroup files of a database container on sds-01, 2026-12-12.
const quotaFiles = {
  cpu_stat: 'usage_usec 347013754\nuser_usec 240477476\nsystem_usec 106536278\nnice_usec 0\ncore_sched.force_idle_usec 0\nnr_periods 7203\nnr_throttled 6155\nthrottled_usec 1365489398\nnr_bursts 0\nburst_usec 0\n',
  cpuset_effective: '0-15\n',
  cpu_max: '50000 100000\n',
  memory_current: '1073602560\n',
  memory_max: '1073741824\n',
  memory_events: 'low 0\nhigh 0\nmax 670175\noom 0\noom_kill 0\noom_group_kill 0\n',
  swap_max: '0\n',
  swap_current: '0\n',
  memory_stat: 'anon 1000\nworkingset_refault_file 12417744\npgscan 42193290\n',
  cpu_pressure: 'some avg10=20.87 avg60=24.39 avg300=20.63 total=156489504\nfull avg10=20.87 avg60=24.39 avg300=20.62 total=156343364\n',
  io_pressure: 'some avg10=6.52 avg60=4.53 avg300=3.47 total=28616612\nfull avg10=6.52 avg60=4.51 avg300=3.45 total=28402146\n',
  memory_pressure: 'some avg10=0.00 avg60=0.11 avg300=0.09 total=2121620\nfull avg10=0.00 avg60=0.11 avg300=0.09 total=2119596\n',
};
const reservedFiles = { ...quotaFiles, cpuset_effective: '4-6\n', cpu_max: 'max 100000\n' };
const record = files => ({ host: {}, database: { ...parseDatabaseCounters(files), collector: 'host' } });
const throttled = (files, count) => ({ ...files, cpu_stat: files.cpu_stat.replace(/nr_throttled \d+/u, `nr_throttled ${count}`) });

test('a CPU list is checked', () =>
{
  assert.equal(cpuList(null), null);
  assert.equal(cpuList('4-6'), '4-6');
  assert.equal(cpuList('4-7,12-15'), '4-7,12-15');
  assert.equal(cpuList('4,12'), '4,12');
  for (const wrong of ['4-', '', 'a', '4-6,', '6-4', '4 6']) assert.throws(() => cpuList(wrong), /is not a CPU list, such as 4-6 or 4,12/u);
});

test('a slice name is checked', () =>
{
  assert.equal(sliceName(null), null);
  assert.equal(sliceName('bench.slice'), 'bench.slice');
  for (const wrong of ['bench', 'a-b.slice', '../x.slice', '']) assert.throws(() => sliceName(wrong), /is not a slice name, such as bench.slice/u);
});

test('the quota is the standard without a CPU list, none with one, or the number asked', () =>
{
  assert.equal(cpuQuota(null, null, 0.5), 0.5);
  assert.equal(cpuQuota(null, '4,12', 0.5), null);
  assert.equal(cpuQuota('2', '4,12', 0.5), 2);
  for (const wrong of ['0.05', '9', 'two', '']) assert.throws(() => cpuQuota(wrong, null, 0.5), /is not a number from 0.1 to 8/u);
});

test('a memory size is whole bytes from 0.25 to 64 GiB', () =>
{
  assert.equal(memorySize(null, 1), 1);
  assert.equal(memorySize('4', 1), 4);
  assert.equal(memorySize('0.5', 1), 0.5);
  for (const wrong of ['0.1', '65', '1.0000001', 'a', '']) assert.throws(() => memorySize(wrong, 1), /is not a size in GiB from 0.25 to 64/u);
});

test('a CPU list expands to its numbers', () =>
{
  assert.deepEqual(expand('4-7,12-15'), [4, 5, 6, 7, 12, 13, 14, 15]);
  assert.deepEqual(expand('6,4-5'), [4, 5, 6]);
  assert.equal(expand(null), null);
});

test('the host limits set no swap, 4096 PIDs, and only the given CPU fields', () =>
{
  assert.deepEqual(hostLimits(defaults), { Memory: 1024 ** 3, MemorySwap: 1024 ** 3, PidsLimit: 4096, NanoCpus: 500000000 });
  assert.deepEqual(hostLimits(reserved), { Memory: 1024 ** 3, MemorySwap: 1024 ** 3, PidsLimit: 4096, CpusetCpus: '4-6', CgroupParent: 'bench.slice' });
  assert.equal(hostLimits({ ...reserved, cpu: 8 }).NanoCpus, 8e9);
});

test('docker inspect agrees with the limits, or each difference is named', () =>
{
  const inspect = { HostConfig: { Memory: 1024 ** 3, MemorySwap: 1024 ** 3, PidsLimit: 4096, NanoCpus: 500000000, CpusetCpus: '', CgroupParent: '' }, Config: { Healthcheck: { Test: ['NONE'] } } };
  assert.deepEqual(containerProblems(inspect, defaults), []);
  assert.deepEqual(containerProblems({ ...inspect, HostConfig: { ...inspect.HostConfig, NanoCpus: 0, CpusetCpus: '4-6', CgroupParent: 'bench.slice' } }, reserved), []);
  const old = { HostConfig: { ...inspect.HostConfig, MemorySwap: 2 * 1024 ** 3 }, Config: { Healthcheck: { Test: ['CMD-SHELL', 'pg_isready'] } } };
  assert.equal(containerProblems(old, defaults).length, 2);
  assert.match(containerProblems(inspect, reserved).join('; '), /CpusetCpus is "", not "4-6"/u);
});

test('the cgroup files give the counters', () =>
{
  const counters = parseDatabaseCounters(quotaFiles);
  assert.equal(counters.usage_usec, 347013754);
  assert.equal(counters.nr_throttled, 6155);
  assert.equal(counters.cpu_max, 0.5);
  assert.equal(counters.memory_max, 1073741824);
  assert.equal(counters.memory_events_max, 670175);
  assert.equal(counters.swap_max, 0);
  assert.equal(counters.workingset_refault_file, 12417744);
  assert.equal(counters.cpu_pressure_some_us, 156489504);
  assert.equal(parseDatabaseCounters(reservedFiles).cpu_max, 'max');
  assert.equal(parseDatabaseCounters({}).cpu_max, null);
});

test('the default run with its quota has no problem, also with quota pauses', () =>
{
  assert.deepEqual(environmentProblems(defaults, record(quotaFiles), record(throttled(quotaFiles, 9000))), []);
  assert.deepEqual(environmentProblems(defaults, record({}), record({})), []);
});

test('a reserved run has a problem when the CPU list, the swap or the quota differs', () =>
{
  assert.deepEqual(environmentProblems(reserved, record(reservedFiles), record(reservedFiles)), []);
  assert.deepEqual(environmentProblems(reserved, record({ ...reservedFiles, cpuset_effective: '6,4-5' }), record(reservedFiles)), []);
  assert.match(environmentProblems(reserved, record(reservedFiles), record({ ...reservedFiles, cpuset_effective: '0-15' })).join(), /at the end, the CPU list in effect is 0-15/u);
  assert.match(environmentProblems(reserved, record({}), record({})).join(), /CPU list in effect is not known/u);
  assert.match(environmentProblems(reserved, record({ ...reservedFiles, swap_max: 'max' }), record(reservedFiles)).join(), /swap limit is max/u);
  assert.match(environmentProblems(reserved, record(quotaFiles), record(quotaFiles)).join(), /CPU quota is 0.5, but no quota was asked/u);
  assert.match(environmentProblems(reserved, record(reservedFiles), record(throttled(reservedFiles, 6156))).join(), /1 quota pauses/u);
});

// RFC 0072, rule 12: with a CPU list, each record must come from the host collector. The sql and
// exec records are the counterexamples. A record with no collector is a problem too.
test('a reserved run has a problem when a record does not come from the host collector', () =>
{
  const from = (collector, files = reservedFiles) => ({ database: { ...parseDatabaseCounters(files), collector } });
  assert.deepEqual(environmentProblems(reserved, from('host'), from('host')), []);
  assert.match(environmentProblems(reserved, from('sql'), from('host')).join(), /at the start, the counters come from the sql collector, not from the host collector/u);
  assert.match(environmentProblems(reserved, from('host'), from('exec')).join(), /at the end, the counters come from the exec collector, not from the host collector/u);
  assert.match(environmentProblems(reserved, from(undefined), from('host')).join(), /at the start, the counters come from the unknown collector, not from the host collector/u);
  assert.match(environmentProblems(reserved, from('host'), from(null)).join(), /at the end, the counters come from the unknown collector/u);
  // With no CPU list, each collector is allowed, and a record with no collector too.
  assert.deepEqual(environmentProblems(defaults, from('sql', quotaFiles), from('exec', quotaFiles)), []);
  assert.deepEqual(environmentProblems(defaults, from(undefined, quotaFiles), from(undefined, quotaFiles)), []);
});

test('a run on a CPU list forces the host collector, and a run with no CPU list does not', () =>
{
  assert.equal(runCollector(reserved), 'host');
  assert.equal(runCollector(defaults), null);
  assert.equal(runCollector(null), null);
});

test('the change of a counter between two reads is null when a value is not known or went down', () =>
{
  assert.equal(counterDelta({ throttled_usec: 100 }, { throttled_usec: 350 }, 'throttled_usec'), 250);
  assert.equal(counterDelta({ throttled_usec: 100 }, { throttled_usec: 100 }, 'throttled_usec'), 0);
  assert.equal(counterDelta({ throttled_usec: null }, { throttled_usec: 350 }, 'throttled_usec'), null);
  assert.equal(counterDelta({ throttled_usec: 100 }, {}, 'throttled_usec'), null);
  // A restart makes a new cgroup, and its counters start again from 0.
  assert.equal(counterDelta({ throttled_usec: 350 }, { throttled_usec: 10 }, 'throttled_usec'), null);
});

// The memory files of a database container that had a limit event and an OOM kill.
const memoryFiles = {
  ...quotaFiles,
  memory_peak: '1073741824\n',
  memory_events_local: 'low 0\nhigh 0\nmax 12\noom 1\noom_kill 1\noom_group_kill 0\n',
  memory_stat: 'anon 600\nfile 300\nkernel 50\nshmem 200\nworkingset_refault_anon 7\nworkingset_refault_file 12417744\npgscan 42193290\npgsteal 41000000\n',
  io_stat: '8:0 rbytes=1000 wbytes=2000 rios=10 wios=20 dbytes=0 dios=0\n259:0 rbytes=24 wbytes=48 rios=1 wios=2 dbytes=0 dios=0\n',
};

test('the cgroup files give the memory, I/O and full pressure counters', () =>
{
  const counters = parseDatabaseCounters(memoryFiles);
  assert.equal(counters.memory_peak, 1073741824);
  assert.equal(counters.memory_events_oom_kill, 0);
  assert.equal(counters.memory_events_local_max, 12);
  assert.equal(counters.memory_events_local_oom_kill, 1);
  assert.deepEqual([counters.anon, counters.file, counters.kernel, counters.shmem], [600, 300, 50, 200]);
  assert.deepEqual([counters.workingset_refault_anon, counters.pgsteal], [7, 41000000]);
  assert.deepEqual([counters.io_read_bytes, counters.io_write_bytes, counters.io_reads, counters.io_writes], [1024, 2048, 11, 22]);
  assert.equal(counters.io_pressure_full_us, 28402146);
  assert.equal(parseDatabaseCounters({ ...memoryFiles, io_stat: '' }).io_read_bytes, 0);
  assert.equal(parseDatabaseCounters({}).io_read_bytes, null);
  assert.equal(parseDatabaseCounters({}).memory_events_oom_kill, null);
  // Each key of a row is the text of one cgroup file.
  assert.deepEqual(Object.keys(cgroupFiles).filter(key => !(key in memoryFiles)), []);
});

test('the memory facts are the changes of the counters, and the sizes at the end', () =>
{
  const later = { ...memoryFiles, memory_events: memoryFiles.memory_events.replace('max 670175', 'max 670180'), io_stat: '8:0 rbytes=1500 wbytes=2000 rios=15 wios=20\n' };
  const facts = memoryFacts(record(memoryFiles), record(later));
  assert.equal(facts.at_memory_limit, true);
  assert.equal(facts.limit_events, 5);
  assert.equal(facts.oom_kill, 0);
  assert.equal(facts.io_read_bytes, 476);
  assert.equal(facts.end.shmem, 200);
  assert.equal(memoryFacts(record({}), record(later)).limit_events, null);
  // A restart of the container makes a new cgroup: a counter that went down gives no change.
  assert.equal(memoryFacts(record(later), record(memoryFiles)).limit_events, null);
});

test('a new OOM kill is a problem, but limit events alone are not', () =>
{
  const limited = { ...quotaFiles, memory_events: quotaFiles.memory_events.replace('max 670175', 'max 680000') };
  assert.deepEqual(environmentProblems(defaults, record(quotaFiles), record(limited)), []);
  const killed = { ...limited, memory_events: limited.memory_events.replace('oom_kill 0', 'oom_kill 2') };
  assert.match(environmentProblems(defaults, record(quotaFiles), record(killed)).join(), /the database had 2 OOM kills/u);
  assert.deepEqual(environmentProblems(defaults, record({}), record(killed)), []);
});

test('the OOM rule and the memory facts cover each life of the container in a run', () =>
{
  const events = (max, kills) => ({ ...quotaFiles, memory_events: quotaFiles.memory_events.replace('max 670175', `max ${max}`).replace('oom_kill 0', `oom_kill ${kills}`) });
  // The second life starts again from 0, so one change over the whole run gives nothing.
  const block = { start: record(events(100, 0)), restarts: [{ before: record(events(130, 1)), after: record(events(0, 0)) }], end: record(events(20, 0)) };
  const segments = lifeSegments(block);
  assert.equal(segments.length, 2);
  assert.equal(lifeSegments({ start: 1, end: 2 }).length, 1);
  assert.deepEqual(segmentProblems(defaults, segments), ['in life 1 of 2 of the container, the database had 1 OOM kills']);
  assert.deepEqual(environmentProblems(defaults, block.start, block.end), []);
  const facts = segmentMemoryFacts(segments);
  assert.equal(facts.limit_events, 50);
  assert.equal(facts.oom_kill, 1);
  assert.equal(facts.at_memory_limit, true);
  assert.equal(facts.lives, 2);
  assert.equal(segmentMemoryFacts([{ start: record({}), end: record(events(20, 0)) }, ...segments]).limit_events, null);
});

test('the end of a run records the isolation, a failed end record and the error as problems', async () =>
{
  const reserved = () => ({ label: 'reserved', reasons: [] });
  const done = await finishEnvironment(defaults, { isolation: 'reserved', start: record(quotaFiles) }, { read: async () => record(quotaFiles), isolationEnd: reserved });
  assert.deepEqual(done.problems, []);
  assert.equal(done.memory.lives, 1);
  const changed = await finishEnvironment(defaults, { isolation: 'reserved', start: record(quotaFiles) }, { read: async () => record(quotaFiles), isolationEnd: () => ({ label: 'pinned', reasons: [] }) });
  assert.deepEqual(changed.problems, ['the isolation changed from reserved at the start to pinned at the end']);
  const failed = await finishEnvironment(defaults, { isolation: 'reserved', start: record(quotaFiles) }, { read: () => new Promise(() =>
  {}), isolationEnd: reserved, timeoutMs: 10, error: new Error('the database stopped') });
  assert.equal(failed.end, undefined);
  assert.deepEqual(failed.problems, ['the end record failed: no record after 10 ms', 'the run failed: the database stopped']);
  // A run that failed before the start record has only its error.
  assert.deepEqual((await finishEnvironment(defaults, {}, { read: async () => record(quotaFiles), isolationEnd: reserved, error: new Error('the gate failed') })).problems, ['the run failed: the gate failed']);
});

// A cgroup tree of a host in a temporary directory: the files of each directory, by path.
const cgroupTree = tree =>
{
  const root = mkdtempSync(join(tmpdir(), 'eventlog-cgroup-'));
  for (const [path, files] of Object.entries(tree))
  {
    mkdirSync(join(root, path), { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(join(root, path, file), text);
  }
  return root;
};
const containerFiles = Object.fromEntries(Object.entries(cgroupFiles).filter(([key]) => key in reservedFiles).map(([key, file]) => [file, reservedFiles[key]]));

test('the host collector finds the cgroup directory of the container and reads its ancestors', async () =>
{
  const root = cgroupTree({ 'bench.slice': { 'cpu.max': 'max 100000\n', 'memory.max': 'max\n', 'cpuset.cpus.effective': '4-7,12-15\n' }, 'bench.slice/docker-abc.scope': { 'cgroup.procs': '', ...containerFiles }, 'docker/def': { 'cgroup.procs': '' } });
  try
  {
    assert.equal(cgroupDirectory('abc', 'bench.slice', root), join(root, 'bench.slice/docker-abc.scope'));
    // The cgroupfs driver.
    assert.equal(cgroupDirectory('def', null, root), join(root, 'docker/def'));
    assert.equal(cgroupDirectory('abc', null, root), null);
    assert.deepEqual(ancestorLimits(join(root, 'bench.slice/docker-abc.scope'), root), [{ path: 'bench.slice', cpu_max: 'max', memory_max: 'max', swap_max: null, cpuset_effective: '4-7,12-15' }]);
    const record = await counterReader({ id: 'abc', cgroupParent: 'bench.slice', root })();
    assert.equal(record.collector, 'host');
    assert.equal(record.cpuset_effective, '4-6');
    assert.equal(record.memory_max, 1073741824);
    assert.equal(record.ancestors.length, 1);
    assert.ok(record.read_ms >= 0 && record.at_ms > 0);
  }
  finally
  {
    rmSync(root, { recursive: true, force: true });
  }
});

test('without the host files, the sql or the exec collector reads the same counters', async () =>
{
  const root = cgroupTree({});
  try
  {
    const client = { query: async () => ({ rows: [reservedFiles] }) };
    const sql = await counterReader({ id: 'abc', client, root })();
    assert.equal(sql.collector, 'sql');
    assert.equal(sql.ancestors, null);
    const output = Object.entries(containerFiles).map(([file, text]) => `==> ${file}\n${text}`).join('');
    const exec = await counterReader({ id: 'abc', container: { exec: async () => ({ exitCode: 0, output }) }, root })();
    assert.equal(exec.collector, 'exec');
    const strip = ({ collector, read_ms, at_ms, ancestors, ...counters }) => counters;
    assert.deepEqual(strip(exec), strip(sql));
    // A file that does not exist has no section, so its counters are null.
    assert.deepEqual(parseSections('==> memory.max\nmax\n==> other\n1\n'), { memory_max: 'max' });
    assert.equal(parseDatabaseCounters(parseSections('')).memory_max, null);
  }
  finally
  {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a wrong mask: another slice can use a reserved CPU, or an ancestor does not have it', () =>
{
  const masks = mask => cgroupTree({ 'system.slice': { 'cpuset.cpus.effective': mask }, 'user.slice': { 'cpuset.cpus.effective': '0-3,8-11\n' }, 'init.scope': { 'cpuset.cpus.effective': '0-3,8-11\n' } });
  const reservedRoot = masks('0-3,8-11\n'), wrongRoot = masks('0-15\n'), emptyRoot = cgroupTree({});
  try
  {
    assert.deepEqual(isolation('4,12', [4, 12], reservedRoot), { label: 'reserved', reasons: [] });
    assert.deepEqual(isolation('4,12', [4, 12], wrongRoot), { label: 'pinned', reasons: ['system.slice can use the CPUs 4,12'] });
    assert.equal(isolation('4,12', [4, 12], emptyRoot).label, 'pinned');
    assert.deepEqual(isolation(null, []), { label: 'shared', reasons: [] });
  }
  finally
  {
    for (const root of [reservedRoot, wrongRoot, emptyRoot]) rmSync(root, { recursive: true, force: true });
  }
  const pair = { ...reserved, cpuset: '4,12' };
  const ancestors = cpuset => ({ host: {}, database: { ...parseDatabaseCounters({ ...reservedFiles, cpuset_effective: '4,12\n' }), collector: 'host', ancestors: [{ path: 'bench.slice', cpu_max: 'max', memory_max: 'max', swap_max: null, cpuset_effective: cpuset }] } });
  assert.deepEqual(environmentProblems(pair, ancestors('4-7,12-15'), ancestors('4-7,12-15')), []);
  assert.match(environmentProblems(pair, ancestors('4-7'), ancestors('4-7')).join(), /the ancestor bench.slice has the CPUs 4-7, not each CPU asked/u);
});

test('unexpected activity on a reserved CPU fails the start gate after three tries', async () =>
{
  // Each read of /proc/stat adds 50 busy and 50 idle ticks to cpu4, and 100 idle ticks to cpu12.
  let reads = 0;
  const stat = () =>
  {
    reads++;
    return `cpu  0 0 0 0 0 0 0 0 0 0\ncpu4 ${50 * reads} 0 0 ${50 * reads} 0 0 0 0 0 0\ncpu12 0 0 0 ${100 * reads} 0 0 0 0 0 0\n`;
  };
  const wait = async () =>
  {};
  const failed = await startGate({ cpus: [4, 12], limit: 0.05, stat, wait });
  assert.equal(failed.passed, false);
  assert.equal(failed.tries.length, 3);
  assert.match(failed.reason, /the start gate failed 3 times: CPU 4 was 50.0 % busy, above the limit of 5.0 %/u);
  assert.deepEqual(failed.tries[0].shares, { 4: 0.5, 12: 0 });
  // Without a limit, the gate records one try and passes.
  const recorded = await startGate({ cpus: [4, 12], limit: null, stat, wait });
  assert.equal(recorded.passed, true);
  assert.equal(recorded.tries.length, 1);
  // The limit from the pilot of 2026-12-16 (RFC 0061).
  assert.equal(GATE_LIMIT, 0.05);
  // iowait is not busy time, and a counter that goes down gives no share.
  assert.deepEqual(busyShares('cpu4 10 0 0 10 80 0 0 0\n', 'cpu4 20 0 0 20 160 0 0 0\n', [4, 5]), { 4: 0.1, 5: null });
  assert.deepEqual(busyShares('cpu4 20 0 0 20 0 0 0 0\n', 'cpu4 10 0 0 40 0 0 0 0\n', [4]), { 4: null });
});

test('a missing mandatory counter is a problem only on a CPU list', () =>
{
  const missing = { ...reservedFiles, memory_events: 'low 0\n' };
  assert.deepEqual(mandatoryCounters.filter(key => parseDatabaseCounters(reservedFiles)[key] === null), []);
  assert.match(environmentProblems(reserved, record(missing), record(reservedFiles)).join(), /at the start, the mandatory counter memory_events_max is not known/u);
  assert.deepEqual(environmentProblems(defaults, record({ ...quotaFiles, memory_events: 'low 0\n' }), record(quotaFiles)), []);
  // A quota or a memory limit that differs from the one asked.
  assert.match(environmentProblems({ ...defaults, cpu: 2 }, record(quotaFiles), record(quotaFiles)).join(), /the CPU quota is 0.5, not the quota asked, 2/u);
  assert.match(environmentProblems({ ...defaults, memoryGiB: 4 }, record(quotaFiles), record(quotaFiles)).join(), /the memory limit is 1073741824, not 4294967296/u);
});

test('a failed cleanup: a container of an earlier run can still use a CPU of the run', () =>
{
  const container = (name, cpuset, parent = '', labels = { 'eventlog.qa.run': 'micro' }) => ({ Name: name, Config: { Labels: labels }, HostConfig: { CpusetCpus: cpuset, CgroupParent: parent } });
  assert.deepEqual(cleanupProblems([container('/old', '4-6'), container('/other', '0-3'), container('/service', '4,12', '', {})], [4, 12]), ['the container /old of an earlier run can still use the CPUs 4']);
  assert.deepEqual(cleanupProblems([container('/slice', '', 'bench.slice')], [4, 12], 'bench.slice'), ['the container /slice of an earlier run can still use the CPUs 4,12']);
  assert.deepEqual(cleanupProblems([container('/slice', '', 'bench.slice')], [4, 12]), []);
});

test('a new memory limit event marks the run', () =>



{
  const more = { ...quotaFiles, memory_events: quotaFiles.memory_events.replace('max 670175', 'max 670176') };
  assert.equal(atMemoryLimit(record(quotaFiles), record(more)), true);
  assert.equal(atMemoryLimit(record(quotaFiles), record(quotaFiles)), false);
  assert.equal(atMemoryLimit(record({}), record(quotaFiles)), null);
});

test('QA_POSTGRES_IMAGE replaces the image of the test database', () =>
{
  const saved = process.env.QA_POSTGRES_IMAGE;
  try
  {
    delete process.env.QA_POSTGRES_IMAGE;
    assert.equal(postgresImage(), 'eventlog-qa-postgres:local');
    assert.equal(postgresImage('other:local'), 'other:local');
    process.env.QA_POSTGRES_IMAGE = '';
    assert.equal(postgresImage(), 'eventlog-qa-postgres:local');
    process.env.QA_POSTGRES_IMAGE = 'eventlog-qa-postgres:abc123';
    assert.equal(postgresImage(), 'eventlog-qa-postgres:abc123');
    assert.equal(postgresImage('eventlog-qa-postgres:local'), 'eventlog-qa-postgres:abc123');
  }
  finally
  {
    if (saved === undefined) delete process.env.QA_POSTGRES_IMAGE;
    else process.env.QA_POSTGRES_IMAGE = saved;
  }
});

test('a forced collector reads only with its own means, or throws', async () =>
{
  const root = cgroupTree({ 'bench.slice/docker-abc.scope': { 'cgroup.procs': '', ...containerFiles } });
  try
  {
    const client = { query: async () => ({ rows: [reservedFiles] }) };
    const output = Object.entries(containerFiles).map(([file, text]) => `==> ${file}\n${text}`).join('');
    const container = { exec: async () => ({ exitCode: 0, output }) };
    const read = collector => counterReader({ id: 'abc', cgroupParent: 'bench.slice', client, container, root, collector })();
    assert.equal((await read('host')).collector, 'host');
    // The host files exist, but the forced collector does not use them.
    assert.equal((await read('sql')).collector, 'sql');
    assert.equal((await read('exec')).collector, 'exec');
    assert.equal((await read(null)).collector, 'host');
    assert.throws(() => counterReader({ id: 'xyz', cgroupParent: 'bench.slice', client, root, collector: 'host' }), /the host collector finds no cgroup directory of the container xyz/u);
    assert.throws(() => counterReader({ id: 'abc', container, root, collector: 'sql' }), /the sql collector needs a client/u);
    assert.throws(() => counterReader({ id: 'abc', client, root, collector: 'exec' }), /the exec collector needs a container/u);
    assert.throws(() => counterReader({ id: 'abc', client, root, collector: 'perf' }), /the collector "perf" is not host, sql or exec/u);
  }
  finally
  {
    rmSync(root, { recursive: true, force: true });
  }
});

// The CPU files of a host in a temporary directory: the feedback counters, the base frequency,
// the highest performance level and the thermal counts of each CPU, by number.
const cpuTree = cpus => cgroupTree(Object.fromEntries(Object.keys(cpus).map(cpu => [`cpu${cpu}`, {}]).concat(Object.entries(cpus).flatMap(([cpu, values]) => [
  [`cpu${cpu}/acpi_cppc`, values.ref === undefined ? {} : { feedback_ctrs: `ref:${values.ref} del:${values.del}\n`, highest_perf: '49\n', reference_perf: `${values.reference ?? 36}\n`, nominal_perf: '36\n' }],
  [`cpu${cpu}/cpufreq`, { base_frequency: '3600000\n' }],
  [`cpu${cpu}/topology`, { thread_siblings_list: `${values.siblings}\n`, ...values.coreId !== undefined && { core_id: `${values.coreId}\n`, physical_package_id: '0\n' } }],
  [`cpu${cpu}/thermal_throttle`, { core_throttle_count: `${values.core}\n`, core_throttle_total_time_ms: `${values.core * 10}\n`, package_throttle_count: `${values.package}\n`, package_throttle_total_time_ms: '0\n' }],
]))));
// A /proc/stat text with the busy ticks of each CPU: user, nice, system, idle, iowait, irq,
// softirq, steal.
const procStat = busy => Object.entries(busy).map(([cpu, ticks]) => `cpu${cpu} ${ticks} 0 0 1000 0 0 0 0`).join('\n');

test('the span counters give the mean frequency, the throttle counts, the other work and the neighbors', () =>
{
  // ref and del are above 2^53, so they must not lose digits.
  const before = cpuTree({ 7: { ref: '9007199254740993', del: '9007199254740993', core: 1, package: 4, siblings: '7,15' }, 15: { ref: '1000', del: '1000', core: 0, package: 4, siblings: '7,15' } });
  // The ref changes of the two CPUs differ, so the mean frequency of the pair is weighted by ref.
  const after = cpuTree({ 7: { ref: '9007199254741993', del: '9007199254742293', core: 3, package: 5, siblings: '7,15' }, 15: { ref: '4000', del: '5500', core: 0, package: 5, siblings: '7,15' } });
  const slices = [cgroupTree({ 'bench.slice': { 'cpu.stat': 'usage_usec 1000000\nuser_usec 1\n' } }), cgroupTree({ 'bench.slice': { 'cpu.stat': 'usage_usec 1900000\nuser_usec 1\n' } })];
  try
  {
    const first = spanCounters([7, 15], { cgroupParent: 'bench.slice', root: slices[0], cpuFiles: before, stat: () => procStat({ 7: 100, 15: 50 }) });
    const last = spanCounters([7, 15], { cgroupParent: 'bench.slice', root: slices[1], cpuFiles: after, stat: () => procStat({ 7: 130, 15: 70 }) });
    assert.equal(first.cpus[7].ref, '9007199254740993');
    assert.equal(first.slice_usage_usec, 1000000);
    const changes = spanChanges(first, last);
    assert.deepEqual([changes.cpus[7].ref, changes.cpus[7].del, changes.cpus[15].ref, changes.cpus[15].del], [1000, 1300, 3000, 4500]);
    // The database used 300,000 µs: the run cores were busy 500,000 µs, and the slice used
    // 900,000 µs.
    const facts = spanDelta(first, last, 300000);
    assert.equal(facts.cpus[7].mean_frequency_khz, 3600000 * 1.3);
    assert.equal(facts.cpus[15].mean_frequency_khz, 3600000 * 1.5);
    assert.equal(facts.mean_frequency_khz, 3600000 * 5800 / 4000);
    assert.deepEqual([facts.core_throttle_count, facts.core_throttle_ms, facts.package_throttle_count], [2, 20, 1]);
    assert.deepEqual([facts.busy_usec, facts.database_usec, facts.other_work_usec, facts.neighbor_usec], [500000, 300000, 200000, 600000]);
    // Without the database time, the differences are not known.
    assert.deepEqual([spanDelta(first, last).other_work_usec, spanDelta(first, last).neighbor_usec, spanDelta(first, last).busy_usec], [null, null, 500000]);
    // Two parts, such as two lives of the container, add up.
    const twice = spanFacts([changes, changes], 600000);
    assert.deepEqual([twice.parts, twice.busy_usec, twice.other_work_usec, twice.mean_frequency_khz], [2, 1000000, 400000, 3600000 * 5800 / 4000]);
    // A counter that went down, such as after a reboot, is not known.
    assert.equal(spanDelta(last, first, 300000).mean_frequency_khz, null);
    assert.equal(spanDelta(last, first, 300000).other_work_usec, null);
    assert.equal(spanFacts([changes, null]), null);
    assert.equal(spanDelta(null, last), null);
    // When reference_perf is not nominal_perf, base_frequency does not give the frequency of ref.
    const other = { ...last, cpus: { ...last.cpus, 15: { ...last.cpus[15], reference_perf: 30 } } };
    assert.equal(spanDelta(first, other).cpus[15].mean_frequency_khz, null);
    assert.equal(spanDelta(first, other).cpus[7].mean_frequency_khz, 3600000 * 1.3);
    assert.equal(spanDelta(first, other).mean_frequency_khz, null);
    assert.deepEqual([last.cpus[7].reference_perf, last.cpus[7].nominal_perf], [36, 36]);
  }
  finally
  {
    for (const root of [before, after, ...slices]) rmSync(root, { recursive: true, force: true });
  }
});

test('the core throttle counts count each core once, also with two threads of one core', () =>
{
  // CPUs 4 and 12 are the two threads of core 4, as on sds-01: each shows the same event of the
  // core. CPU 5 is another core.
  const tree = counts => cpuTree({ 4: { ref: '1', del: '1', core: counts[0], package: 0, siblings: '4,12', coreId: 4 }, 12: { ref: '1', del: '1', core: counts[1], package: 0, siblings: '4,12', coreId: 4 }, 5: { ref: '1', del: '1', core: counts[2], package: 0, siblings: '5,13', coreId: 5 } });
  const trees = [tree([0, 0, 0]), tree([1, 1, 2])];
  try
  {
    const [first, last] = trees.map(root => spanCounters([4, 5, 12], { cpuFiles: root, stat: () => procStat({ 4: 0, 5: 0, 12: 0 }) }));
    assert.equal(last.cpus[4].core, '0:4');
    const facts = spanDelta(first, last);
    assert.deepEqual([facts.cpus[4].core_throttle_count, facts.cpus[12].core_throttle_count], [1, 1]);
    // Core 4 once (1), and core 5 (2): 3, not 4. The times also count each core once.
    assert.deepEqual([facts.core_throttle_count, facts.core_throttle_ms], [3, 30]);
    // Without the topology, each CPU counts as its own core.
    const unknown = { ...last, cpus: Object.fromEntries(Object.entries(last.cpus).map(([cpu, values]) => [cpu, { ...values, core: null }])) };
    assert.equal(spanDelta(first, unknown).core_throttle_count, 4);
  }
  finally
  {
    for (const root of trees) rmSync(root, { recursive: true, force: true });
  }
});

test('without the CPU files or the slice, a span counter is null', () =>
{
  const empty = cgroupTree({});
  try
  {
    const record = spanCounters([7], { cgroupParent: 'bench.slice', root: empty, cpuFiles: empty, stat: () => null });
    assert.deepEqual(record.cpus[7], { ref: null, del: null, base_frequency_khz: null, reference_perf: null, nominal_perf: null, core_throttle_count: null, core_throttle_ms: null, package_throttle_count: null, package_throttle_ms: null, busy_ticks: null, core: null });
    assert.equal(record.slice_usage_usec, null);
    const facts = spanDelta(record, record, 0);
    assert.deepEqual([facts.mean_frequency_khz, facts.busy_usec, facts.other_work_usec, facts.neighbor_usec], [null, null, null, null]);
  }
  finally
  {
    rmSync(empty, { recursive: true, force: true });
  }
});

test('the settings give the highest performance level and the base frequency of each run CPU and sibling', () =>
{
  const root = cpuTree({ 7: { ref: '1', del: '1', core: 0, package: 0, siblings: '7,15' }, 15: { ref: '1', del: '1', core: 0, package: 0, siblings: '7,15' } });
  try
  {
    assert.deepEqual(hostSettings({ cpuset: '7' }, root).cpus, { 7: { highest_perf: 49, base_frequency_khz: 3600000 }, 15: { highest_perf: 49, base_frequency_khz: 3600000 } });
    assert.equal(hostSettings(null, root).cpus, null);
  }
  finally
  {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the end of a run gives the span facts over each life, and the other containers as problems', async () =>
{
  const span = (ref, del, busy, slice) => ({ at_ms: 0, cpus: { 7: { ref: String(ref), del: String(del), base_frequency_khz: 3600000, core_throttle_count: 0, core_throttle_ms: 0, package_throttle_count: 0, package_throttle_ms: 0, busy_ticks: busy } }, slice_usage_usec: slice });
  const usage = (files, value) => ({ ...files, cpu_stat: files.cpu_stat.replace(/usage_usec \d+/u, `usage_usec ${value}`) });
  const at = (value, host) => ({ host: { span: host }, database: parseDatabaseCounters(usage(quotaFiles, value)) });
  const reserved = () => ({ label: 'reserved', reasons: [] });
  // Two lives: the database used 100,000 µs in each one, and the core was busy 150,000 µs.
  const block = { isolation: 'reserved', start: at(0, span(0, 0, 0, 0)), restarts: [{ before: at(100000, span(100, 120, 15, 400000)), after: at(0, span(200, 240, 20, 500000)) }] };
  const done = await finishEnvironment(defaults, block, { read: async () => at(100000, span(300, 360, 35, 900000)), isolationEnd: reserved, neighbors: async () => [] });
  assert.deepEqual(done.problems, []);
  assert.deepEqual([done.span.parts, done.span.busy_usec, done.span.database_usec, done.span.other_work_usec, done.span.neighbor_usec, done.span.mean_frequency_khz], [2, 300000, 200000, 100000, 600000, 3600000 * 1.2]);
  assert.deepEqual(done.neighbors_end, []);
  // A run with no span counters has no span facts.
  assert.equal((await finishEnvironment(defaults, { isolation: 'reserved', start: record(quotaFiles) }, { read: async () => record(quotaFiles), isolationEnd: reserved })).span, null);
  const neighbor = await finishEnvironment(defaults, { isolation: 'reserved', start: record(quotaFiles) }, { read: async () => record(quotaFiles), isolationEnd: reserved, neighbors: async () => ['another container of the slice can use a CPU of the run: /other can use the CPUs 7'] });
  assert.deepEqual(neighbor.problems, ['another container of the slice can use a CPU of the run: /other can use the CPUs 7']);
  const failed = await finishEnvironment(defaults, { isolation: 'reserved', start: record(quotaFiles) }, { read: async () => record(quotaFiles), isolationEnd: reserved, neighbors: async () =>
  {
    throw new Error('docker is not available');
  } });
  assert.deepEqual(failed.problems, ['the check of the other containers at the end failed: docker is not available']);
});

test('at the end, another labeled container on a CPU of the run is a problem, but a container of the run is not', () =>
{
  const container = (id, name, cpuset, parent = '', labels = { 'eventlog.qa.run': 'micro' }) => ({ Id: id, Name: name, Config: { Labels: labels }, HostConfig: { CpusetCpus: cpuset, CgroupParent: parent } });
  const inspects = [container('aaa111', '/own', '7,15', 'bench.slice'), container('bbb222', '/other', '15'), container('ccc333', '/pair', '6,14', 'bench.slice'), container('ddd444', '/slice', '', 'bench.slice'), container('eee555', '/service', '7', '', {})];
  assert.deepEqual(neighborProblems(inspects, [7, 15], 'bench.slice', ['aaa111']), ['another container of the slice can use a CPU of the run: /other can use the CPUs 15', 'another container of the slice can use a CPU of the run: /slice can use the CPUs 7,15']);
  assert.deepEqual(neighborProblems(inspects.slice(0, 1), [7, 15], 'bench.slice', ['aaa']), []);
  assert.equal(neighborProblems(inspects.slice(0, 1), [7, 15], 'bench.slice', []).length, 1);
});

test('a record of the host can leave out the span counters', () =>
{
  assert.equal(hostCounters().span, null);
  assert.equal(hostCounters({ cpuset: '0', cgroupParent: null }, { span: false }).span, null);
  // Without them, the record still has the CPU of the run, with values or null.
  assert.ok(Object.keys(hostCounters({ cpuset: '0', cgroupParent: null }).span.cpus).includes('0'));
});

// A host of 16 CPUs: CPU n and n + 8 are the two threads of one core.
function pairTree(root)
{
  for (let cpu = 0; cpu < 16; cpu++)
  {
    mkdirSync(join(root, `cpu${cpu}`, 'topology'), { recursive: true });
    writeFileSync(join(root, `cpu${cpu}`, 'topology', 'thread_siblings_list'), `${cpu % 8},${cpu % 8 + 8}`);
  }
}

test('the CPU list of the generator, and its overlap with the database (RFC 0065)', () =>
{
  const base = mkdtempSync(join(tmpdir(), 'eventlog-generator-'));
  try
  {
    const cpus = join(base, 'cpu'), root = join(base, 'cgroup');
    pairTree(cpus);
    for (const [slice, list] of [['system.slice', '0-3,8-11'], ['user.slice', '0-3,8-11'], ['init.scope', '0-3,8-11']])
    {
      mkdirSync(join(root, slice), { recursive: true });
      writeFileSync(join(root, slice, 'cpuset.cpus.effective'), list);
    }
    assert.equal(allowedCpus('Name:\tnode\nCpus_allowed_list:\t5,13\n'), '5,13');
    assert.equal(allowedCpus('Name:\tnode\n'), null);
    const database = [4, 12];
    const apart = generatorFacts(database, { strict: true, status: 'Cpus_allowed_list:\t5,13\n', root, cpuFiles: cpus });
    assert.deepEqual(apart, { cpus: '5,13', label: 'reserved', shared: [], problems: [] });
    // CPU 4 alone shares the core of the database; the sibling 12 is in the database list too.
    const sibling = generatorFacts(database, { strict: true, status: 'Cpus_allowed_list:\t4\n', root, cpuFiles: cpus });
    assert.deepEqual(sibling.shared, [4, 12]);
    assert.deepEqual(sibling.problems, ['the generator can use the CPUs 4,12 of the database or their siblings']);
    const all = generatorFacts(database, { status: 'Cpus_allowed_list:\t0-15\n', root, cpuFiles: cpus });
    assert.equal(all.label, 'pinned');
    assert.deepEqual(all.problems, [], 'a closed-loop run only records the overlap');
    assert.deepEqual(generatorFacts(database, { strict: true, status: '', root, cpuFiles: cpus }).problems, ['the CPU list of the generator is not known']);
  }
  finally
  {
    rmSync(base, { recursive: true, force: true });
  }
});

test('the counters of io.stat and cpu.stat, and the cgroup of this process', () =>
{
  assert.deepEqual(ioWrites('259:0 rbytes=10 wbytes=4096 rios=1 wios=3 dbytes=0 dios=0\n8:0 rbytes=0 wbytes=100 rios=0 wios=2'), { write_bytes: 4196, write_ops: 5 });
  assert.deepEqual(ioWrites(''), { write_bytes: 0, write_ops: 0 });
  assert.equal(ioWrites(null), null);
  assert.equal(usageUsec('usage_usec 1500\nuser_usec 1000\n'), 1500);
  assert.equal(usageUsec(null), null);
  const root = mkdtempSync(join(tmpdir(), 'eventlog-own-'));
  try
  {
    mkdirSync(join(root, 'bench.slice', 'docker-abc.scope'), { recursive: true });
    writeFileSync(join(root, 'bench.slice', 'docker-abc.scope', 'cgroup.procs'), '1\n');
    assert.equal(ownCgroup(root, '0::/bench.slice/docker-abc.scope\n'), join(root, 'bench.slice', 'docker-abc.scope'));
    assert.equal(ownCgroup(root, '0::/\n'), null);
    assert.equal(ownCgroup(root, '0::/bench.slice/docker-gone.scope\n'), null);
  }
  finally
  {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the disturbance signals S1, S3 and S4 from the files of the host (RFC 0065)', () =>
{
  const base = mkdtempSync(join(tmpdir(), 'eventlog-signals-'));
  try
  {
    const cpus = join(base, 'cpu'), root = join(base, 'cgroup');
    pairTree(cpus);
    const write = (path, files) =>
    {
      mkdirSync(join(root, path), { recursive: true });
      for (const [file, text] of Object.entries(files)) writeFileSync(join(root, path, file), text);
    };
    const database = join(root, 'bench.slice', 'docker-db.scope'), generator = join(root, 'bench.slice', 'docker-gen.scope');
    const state = (db, gen, neighbor, systemWrites) =>
    {
      write('bench.slice/docker-db.scope', { 'cgroup.procs': '1', 'cpu.stat': `usage_usec ${db}\n`, 'io.stat': '259:0 wbytes=999999 wios=999' });
      write('bench.slice/docker-gen.scope', { 'cgroup.procs': '1', 'cpu.stat': `usage_usec ${gen}\n` });
      write('bench.slice/docker-other.scope', { 'cgroup.procs': '1', 'cpu.stat': `usage_usec ${neighbor}\n`, 'io.stat': `259:0 wbytes=${neighbor} wios=1` });
      write('system.slice', { 'io.stat': `259:0 wbytes=${systemWrites} wios=${systemWrites / 4096}` });
      write('user.slice', { 'io.stat': '' });
    };
    const pairs = { '4,12': database, '5,13': generator };
    state(1_000_000, 0, 0, 4096);
    const before = { ...signalCounters(pairs, { root, cpuFiles: cpus, stat: () => procStat({ 4: 100, 12: 100, 5: 0, 13: 0 }) }), at_ms: 0 };
    // In 10 s: the database used 1.0 s of CPU time, and its CPUs were busy 1.1 s (110 ticks of
    // 10 ms): S1 is 0.1. The generator used no CPU time: S1 is not known. The other container
    // used 0.5 s, so 5 % of one CPU, and wrote 8192 bytes; system.slice wrote 8192 bytes.
    state(2_000_000, 0, 500_000, 12288);
    const after = { ...signalCounters(pairs, { root, cpuFiles: cpus, stat: () => procStat({ 4: 160, 12: 150, 5: 0, 13: 0 }) }), at_ms: 10_000 };
    const interval = signalInterval(before, after);
    assert.equal(interval.ms, 10_000);
    assert.ok(Math.abs(interval.s1['4,12'] - 0.1) < 1e-12, `S1 is ${interval.s1['4,12']}`);
    assert.equal(interval.s1['5,13'], null);
    assert.deepEqual(Object.keys(interval.s4), ['bench.slice/docker-other.scope']);
    assert.equal(interval.s4['bench.slice/docker-other.scope'], 0.05);
    // The other container keeps 1 write operation; system.slice does 2 more.
    assert.deepEqual(interval.s3, { write_bytes: 500_000 + 8192, write_ops: 2 });
    // A container that is new in the interval counts from 0.
    const fresh = signalInterval({ ...before, others: {} }, after);
    assert.deepEqual(fresh.s3, { write_bytes: 500_000 + 8192, write_ops: 1 + 2 });
    // With no slice, or a slice that cannot be read, the other containers are not known: S3 and
    // S4 are null, so the interval is not quiet.
    for (const slice of [null, 'missing.slice'])
    {
      const blind = signalCounters(pairs, { slice, root, cpuFiles: cpus, stat: () => procStat({ 4: 160, 12: 150, 5: 0, 13: 0 }) });
      assert.equal(blind.others, null, String(slice));
      const unknown = signalInterval(before, { ...blind, at_ms: 10_000 });
      assert.equal(unknown.s3, null);
      assert.equal(unknown.s4, null);
    }
  }
  finally
  {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a cache volume in use refuses the run', () =>
{
  assert.deepEqual(volumeProblems([], 'eventlog-bench-0123456789ab'), []);
  assert.deepEqual(volumeProblems(['run-a'], 'eventlog-bench-0123456789ab'), ['the cache volume eventlog-bench-0123456789ab is in use by run-a: give the run its own volume with BENCH_CACHE']);
});

test('the neighbors of a run: the other work of the slice less the generator in it, and the throttle rate (item 17)', () =>
{
  // 60 s, 1.5 s of other CPU time in the slice, 0.3 s of it the generator: 0.02 CPUs.
  const span = { ms: 60_000, neighbor_usec: 1_500_000, package_throttle_count: 6 };
  assert.deepEqual(neighborFacts(span, 300_000), { neighbor_cpu_share: 0.02, package_throttles_per_minute: 6 });
  assert.deepEqual(neighborFacts(span), { neighbor_cpu_share: 0.025, package_throttles_per_minute: 6 });
  // A value that is not known gives null, not 0.
  assert.deepEqual(neighborFacts(span, null), { neighbor_cpu_share: null, package_throttles_per_minute: 6 });
  assert.deepEqual(neighborFacts({ ms: 60_000, neighbor_usec: null, package_throttle_count: null }), { neighbor_cpu_share: null, package_throttles_per_minute: null });
  assert.deepEqual(neighborFacts(null), { neighbor_cpu_share: null, package_throttles_per_minute: null });
  // R5: above 5 events for each minute is hot. 2 events in 58 s, the largest rate alone, is not.
  assert.ok(neighborFacts({ ms: 58_000, neighbor_usec: 0, package_throttle_count: 2 }).package_throttles_per_minute < 5);
});

test('the generator record has its cgroup and its CPU time, and counts in the slice only when it is in it (item 17)', () =>
{
  const base = mkdtempSync(join(tmpdir(), 'eventlog-generator-record-'));
  try
  {
    const cpus = join(base, 'cpu'), root = join(base, 'cgroup');
    pairTree(cpus);
    const own = join(root, 'bench.slice', 'runner');
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, 'cgroup.procs'), '1\n');
    writeFileSync(join(own, 'cpu.stat'), 'usage_usec 1000\n');
    const record = generatorRecord([4, 12], { root, cpuFiles: cpus, status: 'Cpus_allowed_list:\t5,13\n', cgroupText: '0::/bench.slice/runner\n' });
    assert.equal(record.cgroup, join('bench.slice', 'runner'));
    assert.equal(record.usage_usec_start, 1000);
    assert.deepEqual(record.shared, []);
    writeFileSync(join(own, 'cpu.stat'), 'usage_usec 301000\n');
    const span = { ms: 60_000, neighbor_usec: 1_500_000, package_throttle_count: 0 };
    const inSlice = finishGenerator({ generator: { ...record }, span }, { cgroupParent: 'bench.slice' }, root);
    assert.equal(inSlice.generator.usage_usec_end, 301000);
    assert.equal(inSlice.neighbors.neighbor_cpu_share, 0.02);
    // In another slice, the CPU time of the generator is not in the slice of the database.
    const apart = finishGenerator({ generator: { ...record }, span }, { cgroupParent: 'other.slice' }, root);
    assert.equal(apart.neighbors.neighbor_cpu_share, 0.025);
    // No cgroup: the CPU time of the generator is not known, so the neighbor share is null.
    const none = generatorRecord([4, 12], { root, cpuFiles: cpus, status: 'Cpus_allowed_list:\t5,13\n', cgroupText: '0::/\n', cgroupPath: null });
    assert.equal(none.cgroup, null);
    assert.equal(none.usage_usec_start, null);
    assert.equal(finishGenerator({ generator: none, span }, { cgroupParent: 'bench.slice' }, root).neighbors.neighbor_cpu_share, null);
    // In a container, the caller gives the path of the cgroup.
    writeFileSync(join(own, 'cpu.stat'), 'usage_usec 1000\n');
    const given = generatorRecord([4, 12], { root, cpuFiles: cpus, status: 'Cpus_allowed_list:\t5,13\n', cgroupText: '0::/\n', cgroupPath: 'bench.slice/runner' });
    assert.equal(given.cgroup, join('bench.slice', 'runner'));
    assert.equal(given.usage_usec_start, 1000);
    // A given path with no cgroup files is not used.
    assert.equal(generatorRecord([4, 12], { root, cpuFiles: cpus, status: 'Cpus_allowed_list:\t5,13\n', cgroupText: '0::/\n', cgroupPath: 'bench.slice/missing' }).cgroup, null);
    // A block with no generator record stays as it is.
    assert.deepEqual(finishGenerator({ span }, { cgroupParent: 'bench.slice' }, root), { span });
  }
  finally
  {
    rmSync(base, { recursive: true, force: true });
  }
});

test('the commit of a run comes from QA_COMMIT and QA_DIRTY when they are set, else from git (item 17)', () =>
{
  const calls = [];
  const git = args =>
  {
    calls.push(args.join(' '));
    return args[0] === 'status' ? ' M qa/latency.js\n' : 'abcdef0123456789\n';
  };
  assert.deepEqual(runCommit({ QA_COMMIT: '17c9159869', QA_DIRTY: 'false' }, git), { commit: '17c9159869', dirty: false });
  assert.deepEqual(runCommit({ QA_COMMIT: '17c9159869', QA_DIRTY: 'true' }, git, { short: true }), { commit: '17c9159', dirty: true });
  assert.deepEqual(calls, [], 'git is not called when QA_COMMIT is set');
  assert.throws(() => runCommit({ QA_COMMIT: '17c9159869' }, git), /QA_DIRTY/);
  assert.throws(() => runCommit({ QA_COMMIT: '17c9159869', QA_DIRTY: '' }, git), /QA_DIRTY/);
  assert.deepEqual(runCommit({}, git), { commit: 'abcdef0123456789', dirty: true });
  assert.deepEqual(runCommit({ QA_COMMIT: '' }, () => '\n'), { commit: '', dirty: false });
  assert.deepEqual(calls, ['rev-parse HEAD', 'status --porcelain']);
});
