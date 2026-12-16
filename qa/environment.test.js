import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ancestorLimits, atMemoryLimit, cgroupDirectory, cgroupFiles, containerProblems, counterReader, cpuList, cpuQuota, environmentProblems, expand, hostLimits, memoryFacts, memorySize, parseDatabaseCounters, parseSections, sliceName } from './environment.js';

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
const record = files => ({ host: {}, database: parseDatabaseCounters(files) });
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
});

test('a new OOM kill is a problem, but limit events alone are not', () =>
{
  const limited = { ...quotaFiles, memory_events: quotaFiles.memory_events.replace('max 670175', 'max 680000') };
  assert.deepEqual(environmentProblems(defaults, record(quotaFiles), record(limited)), []);
  const killed = { ...limited, memory_events: limited.memory_events.replace('oom_kill 0', 'oom_kill 2') };
  assert.match(environmentProblems(defaults, record(quotaFiles), record(killed)).join(), /the database had 2 OOM kills/u);
  assert.deepEqual(environmentProblems(defaults, record({}), record(killed)), []);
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

test('a new memory limit event marks the run', () =>


{
  const more = { ...quotaFiles, memory_events: quotaFiles.memory_events.replace('max 670175', 'max 670176') };
  assert.equal(atMemoryLimit(record(quotaFiles), record(more)), true);
  assert.equal(atMemoryLimit(record(quotaFiles), record(quotaFiles)), false);
  assert.equal(atMemoryLimit(record({}), record(quotaFiles)), null);
});
