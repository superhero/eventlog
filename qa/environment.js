import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { loadavg, release } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// The environment of a benchmark run (RFC 0061): the CPU list and the slice of the database,
// the settings and the counters of the host, and the cgroup counters of the database. This
// module has no container import, so a unit test can load it. A reader of a file returns null
// when the file is missing, and never throws.

// A CPU list, such as 4-6 or 4,12 (make bench-micro CPUSET=...), or null.
export function cpuList(value)
{
  if (value === null || value === undefined) return null;
  const list = String(value).trim();
  const ranges = /^\d+(-\d+)?(,\d+(-\d+)?)*$/u.test(list) ? list.split(',').map(part => part.split('-').map(Number)) : null;
  if (!ranges || ranges.some(([first, last]) => last !== undefined && last < first)) throw new Error(`--cpuset: "${value}" is not a CPU list, such as 4-6 or 4,12`);
  return list;
}

// A systemd slice name, such as bench.slice (make bench-micro CGROUP_PARENT=...), or null. No
// dash: systemd makes a-b.slice a child of a.slice.
export function sliceName(value)
{
  if (value === null || value === undefined) return null;
  const name = String(value).trim();
  if (!/^[A-Za-z0-9_]+\.slice$/u.test(name)) throw new Error(`--cgroup-parent: "${value}" is not a slice name, such as bench.slice`);
  return name;
}

// The CPU quota of the database container (CPU=...), from 0.1 to 8. Without a value, the quota
// is the standard limit, or no quota (null) with a CPU list. A larger quota removes the quota
// pauses from short rounds (RFC 0035, B1).
export function cpuQuota(value, cpuset, standard)
{
  if (value === null || value === undefined) return cpuset === null || cpuset === undefined ? standard : null;
  if (!/^\d+(\.\d+)?$/u.test(String(value).trim()) || Number(value) < 0.1 || Number(value) > 8) throw new Error(`--cpu: "${value}" is not a number from 0.1 to 8`);
  return Number(value);
}

// The memory limit of the database container in GiB (MEMORY=...), from 0.25 to 64, or the
// standard size. Docker sets the limit in bytes, so it must be a whole number of bytes.
export function memorySize(value, standard)
{
  if (value === null || value === undefined) return standard;
  const text = String(value).trim();
  const size = Number(text);
  if (!/^\d+(\.\d+)?$/u.test(text) || size < 0.25 || size > 64 || !Number.isInteger(size * 1024 ** 3)) throw new Error(`--memory: "${value}" is not a size in GiB from 0.25 to 64, such as 1 or 4`);
  return size;
}

// The CPU numbers of a list, in ascending order, or null.

export function expand(list)
{
  if (list === null || list === undefined) return null;
  const numbers = new Set();
  for (const part of String(list).trim().split(','))
  {
    const [first, last = first] = part.split('-').map(Number);
    for (let cpu = first; cpu <= last; cpu++) numbers.add(cpu);
  }
  return [...numbers].sort((a, b) => a - b);
}

// The Docker HostConfig fields of the database container. Swap is off (MemorySwap equal to
// Memory). The quota is set only for a number, and the CPU list and the slice only when given.
export function hostLimits({ memoryGiB, cpu, cpuset, cgroupParent })
{
  const memory = memoryGiB * 1024 ** 3;
  return { Memory: memory, MemorySwap: memory, PidsLimit: 4096, ...typeof cpu === 'number' && { NanoCpus: Math.round(cpu * 1e9) },
    ...cpuset && { CpusetCpus: cpuset }, ...cgroupParent && { CgroupParent: cgroupParent } };
}

// The differences between the docker inspect record of the database container and the limits.
// Docker gives 0 or an empty text for a field that is not set.
export function containerProblems(inspect, limits)
{
  const host = inspect.HostConfig ?? {};
  const memory = limits.memoryGiB * 1024 ** 3;
  const expected = { Memory: memory, MemorySwap: memory, PidsLimit: 4096, NanoCpus: typeof limits.cpu === 'number' ? Math.round(limits.cpu * 1e9) : 0,
    CpusetCpus: limits.cpuset ?? '', CgroupParent: limits.cgroupParent ?? '' };
  const problems = Object.entries(expected).filter(([key, value]) => (host[key] ?? (typeof value === 'number' ? 0 : '')) !== value)
    .map(([key, value]) => `${key} is ${JSON.stringify(host[key] ?? null)}, not ${JSON.stringify(value)}`);
  const test = inspect.Config?.Healthcheck?.Test ?? null;
  if (JSON.stringify(test) !== '["NONE"]') problems.push(`the health check is ${JSON.stringify(test)}, not ["NONE"]`);
  return problems;
}

const read = path =>
{
  try
  {
    return readFileSync(path, 'utf8').trim();
  }
  catch
  {
    return null;
  }
};
const list = path =>
{
  try
  {
    return readdirSync(path);
  }
  catch
  {
    return [];
  }
};
// The image of the test database (RFC 0072). The adapter can give each clone its own image tag
// in QA_POSTGRES_IMAGE, so runs at different commits do not share one tag. Without it, the image
// of make images.
export const postgresImage = (standard = 'eventlog-qa-postgres:local') => process.env.QA_POSTGRES_IMAGE || standard;

const cpuDirectories = () => list('/sys/devices/system/cpu').filter(name => /^cpu\d+$/u.test(name)).sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
// The total of one line of a pressure file, in microseconds, or null.
const pressureTotal = (text, kind = 'some') =>
{
  const match = new RegExp(`^${kind} .*total=(\\d+)`, 'mu').exec(text ?? '');
  return match ? Number(match[1]) : null;
};

// The settings of the host that can change a result.
export function hostSettings()
{
  return {
    scaling_governor: read('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor'),
    energy_performance_preference: read('/sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference'),
    no_turbo: read('/sys/devices/system/cpu/intel_pstate/no_turbo'),
    transparent_hugepage: read('/sys/kernel/mm/transparent_hugepage/enabled'),
    smt: read('/sys/devices/system/cpu/smt/control'),
    kernel: release(),
    cmdline: read('/proc/cmdline'),
  };
}

// The counters of the host at one time. In a container, most files of /proc and /sys show the
// values of the host.
export function hostCounters()
{
  const zone = list('/sys/class/thermal').find(name => read(`/sys/class/thermal/${name}/type`) === 'x86_pkg_temp');
  const temperature = zone ? read(`/sys/class/thermal/${zone}/temp`) : null;
  const stat = read('/proc/stat');
  return {
    time: new Date().toISOString(),
    loadavg: loadavg(),
    cpu_stat: stat === null ? null : Object.fromEntries(stat.split('\n').filter(line => /^cpu\d+ /u.test(line)).map(line =>
    {
      const [name, ...values] = line.trim().split(/\s+/u);
      return [name, values.map(Number)];
    })),
    frequency_khz: Object.fromEntries(cpuDirectories().map(name =>
    {
      const value = read(`/sys/devices/system/cpu/${name}/cpufreq/scaling_cur_freq`);
      return [name, value === null ? null : Number(value)];
    })),
    package_temperature_c: temperature === null ? null : Number(temperature) / 1000,
    pressure: Object.fromEntries(['cpu', 'io', 'memory'].map(kind =>
    {
      const text = read(`/proc/pressure/${kind}`);
      return [kind, { some_us: pressureTotal(text), full_us: pressureTotal(text, 'full') }];
    })),
  };
}

// The cgroup counters of the database container, from the text of its cgroup files.
export function parseDatabaseCounters(row)
{
  const keyed = text => Object.fromEntries((text ?? '').split('\n').map(line => line.trim().split(/\s+/u)).filter(parts => parts.length === 2).map(([key, value]) => [key, Number(value)]));
  const limit = text => text === null || text === undefined ? null : text.trim() === 'max' ? 'max' : Number(text.trim());
  const cpu = keyed(row.cpu_stat);
  const events = keyed(row.memory_events);
  const local = keyed(row.memory_events_local);
  const memory = keyed(row.memory_stat);
  const quota = row.cpu_max ? row.cpu_max.trim().split(/\s+/u) : null;
  // io.stat has one line for each device, such as "8:0 rbytes=1 wbytes=2 rios=3 wios=4". An
  // empty file means no I/O yet.
  const io = key => typeof row.io_stat === 'string' ? [...row.io_stat.matchAll(new RegExp(`\\b${key}=(\\d+)`, 'gu'))].reduce((sum, match) => sum + Number(match[1]), 0) : null;
  return {
    usage_usec: cpu.usage_usec ?? null,
    nr_throttled: cpu.nr_throttled ?? null,
    throttled_usec: cpu.throttled_usec ?? null,
    cpuset_effective: row.cpuset_effective?.trim() || null,
    cpu_max: quota === null ? null : quota[0] === 'max' ? 'max' : Number(quota[0]) / Number(quota[1]),
    memory_current: limit(row.memory_current),
    memory_max: limit(row.memory_max),
    memory_peak: limit(row.memory_peak),
    memory_events_max: events.max ?? null,
    memory_events_oom: events.oom ?? null,
    memory_events_oom_kill: events.oom_kill ?? null,
    memory_events_local_max: local.max ?? null,
    memory_events_local_oom_kill: local.oom_kill ?? null,
    swap_max: limit(row.swap_max),
    swap_current: limit(row.swap_current),
    anon: memory.anon ?? null,
    file: memory.file ?? null,
    kernel: memory.kernel ?? null,
    shmem: memory.shmem ?? null,
    workingset_refault_anon: memory.workingset_refault_anon ?? null,
    workingset_refault_file: memory.workingset_refault_file ?? null,
    pgscan: memory.pgscan ?? null,
    pgsteal: memory.pgsteal ?? null,
    io_read_bytes: io('rbytes'),
    io_write_bytes: io('wbytes'),
    io_reads: io('rios'),
    io_writes: io('wios'),
    cpu_pressure_some_us: pressureTotal(row.cpu_pressure),
    cpu_pressure_full_us: pressureTotal(row.cpu_pressure, 'full'),
    io_pressure_some_us: pressureTotal(row.io_pressure),
    io_pressure_full_us: pressureTotal(row.io_pressure, 'full'),
    memory_pressure_some_us: pressureTotal(row.memory_pressure),
    memory_pressure_full_us: pressureTotal(row.memory_pressure, 'full'),
  };
}

// The cgroup files of the database container, by the key of their text in a row. Each
// collector reads these files, so their records have the same counters.
export const cgroupFiles = {
  cpu_stat: 'cpu.stat', cpuset_effective: 'cpuset.cpus.effective', cpu_max: 'cpu.max', memory_current: 'memory.current', memory_peak: 'memory.peak',
  memory_max: 'memory.max', memory_events: 'memory.events', memory_events_local: 'memory.events.local', swap_max: 'memory.swap.max',
  swap_current: 'memory.swap.current', memory_stat: 'memory.stat', io_stat: 'io.stat', cpu_pressure: 'cpu.pressure', io_pressure: 'io.pressure',
  memory_pressure: 'memory.pressure',
};

// The text of the cgroup files, read with pg_read_file in the database.
async function sqlRow(client)
{
  const files = Object.entries(cgroupFiles).map(([key, file]) => `  pg_catalog.pg_read_file('/sys/fs/cgroup/${file}', TRUE) AS ${key}`);
  const text = `SELECT\n${files.join(',\n')};`;
  const { rows: [row] } = await client.query(text);
  return row;
}

// The text of the cgroup files from the output of the exec collector: each file that exists
// follows a line "==> <file>".
export function parseSections(output)
{
  const keys = Object.fromEntries(Object.entries(cgroupFiles).map(([key, file]) => [file, key]));
  const parts = {};
  let key = null;
  for (const line of output.split('\n'))
  {
    const header = /^==> (\S+)$/u.exec(line);
    if (header)
    {
      key = keys[header[1]] ?? null;
      if (key) parts[key] = [];
    }
    else if (key) parts[key].push(line);
  }
  return Object.fromEntries(Object.entries(parts).map(([name, lines]) => [name, lines.join('\n')]));
}

// The root of the cgroup tree of the host. The runner of an adapter can mount it at another
// path (QA_CGROUP_ROOT).
export const cgroupRoot = () => process.env.QA_CGROUP_ROOT || '/sys/fs/cgroup';

// The cgroup directory of a container under the root of the host, or null. The systemd driver
// names it <slice>/docker-<id>.scope, the cgroupfs driver <parent>/<id>. A process in a
// container with its own cgroup view does not see it.
export function cgroupDirectory(id, cgroupParent = null, root = cgroupRoot())
{
  const paths = [`${cgroupParent ?? 'system.slice'}/docker-${id}.scope`, `${cgroupParent ?? 'docker'}/${id}`];
  return paths.map(path => join(root, path)).find(path => existsSync(join(path, 'cgroup.procs'))) ?? null;
}

// The text of the cgroup files of one directory, by key.
export function readCgroupFiles(directory)
{
  return Object.fromEntries(Object.entries(cgroupFiles).map(([key, file]) => [key, read(join(directory, file))]));
}

// The limits of each ancestor of a cgroup directory, from its parent to the level below the
// root. A quota, a memory limit or a CPU list of an ancestor also limits the container.
export function ancestorLimits(directory, root = cgroupRoot())
{
  const limits = [];
  for (let path = dirname(directory); relative(root, path) && !relative(root, path).startsWith('..'); path = dirname(path))
  {
    const counters = parseDatabaseCounters({ cpu_max: read(join(path, 'cpu.max')), memory_max: read(join(path, 'memory.max')), swap_max: read(join(path, 'memory.swap.max')), cpuset_effective: read(join(path, 'cpuset.cpus.effective')) });
    limits.push({ path: relative(root, path), cpu_max: counters.cpu_max, memory_max: counters.memory_max, swap_max: counters.swap_max, cpuset_effective: counters.cpuset_effective });
  }
  return limits;
}

// A reader of the cgroup counters of a database container (issue #17). The host collector
// reads the files of the host, outside the container, so it adds no work to the database, and
// it also reads the ancestors. Without the directory, the sql collector reads the files with
// pg_read_file in the database, or the exec collector with cat in the container. Each record
// names its collector, the duration of the read, and the time after it (at_ms).
export function counterReader({ id, cgroupParent = null, client = null, container = null, root = cgroupRoot() })
{
  const directory = cgroupDirectory(id, cgroupParent, root);
  const files = Object.values(cgroupFiles).join(' ');
  return async () =>
  {
    const started = performance.now();
    let collector, row, ancestors = null;
    if (directory)
    {
      collector = 'host';
      row = readCgroupFiles(directory);
      ancestors = ancestorLimits(directory, root);
    }
    else if (client)
    {
      collector = 'sql';
      row = await sqlRow(client);
    }
    else
    {
      collector = 'exec';
      const result = await container.exec(['sh', '-c', `for file in ${files}; do if [ -r "/sys/fs/cgroup/$file" ]; then echo "==> $file"; cat "/sys/fs/cgroup/$file"; fi; done`]);
      row = result.exitCode ? {} : parseSections(result.output);
    }
    const at = performance.now();
    return { ...parseDatabaseCounters(row), collector, read_ms: at - started, at_ms: at, ancestors };
  };
}


// The change of one counter of the database from the start to the end, or null when one of the
// two values is not known, or when the counter went down: a restart of the container makes a
// new cgroup, so the change is then not known.
const change = (start, end, key) =>
{
  const before = start?.database?.[key], after = end?.database?.[key];
  return typeof before === 'number' && typeof after === 'number' && after >= before ? after - before : null;
};

// The counters that a run on a CPU list must have, from each collector (SOP 0019). Without
// one of them, the run cannot prove its configuration.
export const mandatoryCounters = ['cpu_max', 'memory_max', 'swap_max', 'usage_usec', 'nr_throttled', 'memory_events_max', 'memory_events_oom_kill'];

// The reasons why the configuration of a run is not the one asked. Each record is
// { host, database }; end can be the start record. A counter that is not known is a problem
// only when it is mandatory, and only on a CPU list. The host collector also gives the limits
// of the ancestors, which limit the container too.
export function environmentProblems(limits, start, end)
{
  const problems = [];
  const bytes = typeof limits.memoryGiB === 'number' ? limits.memoryGiB * 1024 ** 3 : null;
  const asked = expand(limits.cpuset ?? null);
  for (const [moment, record] of [['start', start], ['end', end]])
  {
    const database = record?.database ?? {};
    if (bytes !== null && (typeof database.memory_max === 'number' && database.memory_max !== bytes || database.memory_max === 'max'))
      problems.push(`at the ${moment}, the memory limit is ${database.memory_max}, not ${bytes}`);
    if (typeof limits.cpu === 'number' && (database.cpu_max === 'max' || typeof database.cpu_max === 'number' && Math.abs(database.cpu_max - limits.cpu) > 1e-9))
      problems.push(`at the ${moment}, the CPU quota is ${database.cpu_max}, not the quota asked, ${limits.cpu}`);
    for (const ancestor of database.ancestors ?? [])
    {
      if (typeof ancestor.cpu_max === 'number' && (typeof limits.cpu !== 'number' || ancestor.cpu_max < limits.cpu)) problems.push(`at the ${moment}, the ancestor ${ancestor.path} has a CPU quota of ${ancestor.cpu_max}`);
      if (typeof ancestor.memory_max === 'number' && bytes !== null && ancestor.memory_max < bytes) problems.push(`at the ${moment}, the ancestor ${ancestor.path} has a memory limit of ${ancestor.memory_max}, less than ${bytes}`);
      const allowed = expand(ancestor.cpuset_effective);
      if (asked && allowed && asked.some(cpu => !allowed.includes(cpu))) problems.push(`at the ${moment}, the ancestor ${ancestor.path} has the CPUs ${ancestor.cpuset_effective}, not each CPU asked, ${limits.cpuset}`);
    }
    if (limits.cpuset) for (const key of mandatoryCounters.filter(name => database[name] === null || database[name] === undefined)) problems.push(`at the ${moment}, the mandatory counter ${key} is not known`);
    if (limits.cpuset && JSON.stringify(expand(database.cpuset_effective)) !== JSON.stringify(expand(limits.cpuset)))
      problems.push(`at the ${moment}, the CPU list in effect is ${database.cpuset_effective ?? 'not known'}, not the list asked, ${limits.cpuset}`);
    // Docker inspect also checks the swap limit, so only a value that is not 0 is a problem.
    if (typeof database.swap_max === 'number' && database.swap_max !== 0 || database.swap_max === 'max') problems.push(`at the ${moment}, the swap limit is ${database.swap_max}, not 0`);
    if (limits.cpu === null && database.cpu_max !== null && database.cpu_max !== undefined && database.cpu_max !== 'max')
      problems.push(`at the ${moment}, the CPU quota is ${database.cpu_max}, but no quota was asked`);
  }
  const before = start?.database?.nr_throttled, after = end?.database?.nr_throttled;
  if (limits.cpu === null && typeof before === 'number' && typeof after === 'number' && after > before) problems.push(`the database had ${after - before} quota pauses, but no quota was asked`);
  // A new OOM kill stops a server process, so the run is not valid. Limit events alone are
  // not a problem (issue #16).
  const kills = change(start, end, 'memory_events_oom_kill');
  if (kills > 0) problems.push(`the database had ${kills} OOM kills`);
  return problems;
}

// True when the database was at its memory limit in the run: it tried to go above
// memory.max, and the kernel reclaimed memory. This is not a proof of disk reads. Null when a
// count is not known.
export function atMemoryLimit(start, end)
{
  const events = change(start, end, 'memory_events_max');
  return events === null ? null : events > 0;
}

// The memory facts of a run: the changes of the counters from the start to the end, and the
// sizes at the end (issue #16). They are facts, not a cause. memory_peak is the largest use in
// the life of the container, not in the run.
export function memoryFacts(start, end)
{
  const delta = key => change(start, end, key);
  const gauge = key => end?.database?.[key] ?? null;
  return {
    at_memory_limit: atMemoryLimit(start, end), limit_events: delta('memory_events_max'), limit_events_local: delta('memory_events_local_max'),
    oom: delta('memory_events_oom'), oom_kill: delta('memory_events_oom_kill'), refault_anon: delta('workingset_refault_anon'), refault_file: delta('workingset_refault_file'),
    pgscan: delta('pgscan'), pgsteal: delta('pgsteal'), io_read_bytes: delta('io_read_bytes'), io_write_bytes: delta('io_write_bytes'), io_reads: delta('io_reads'), io_writes: delta('io_writes'),
    memory_pressure_some_us: delta('memory_pressure_some_us'), memory_pressure_full_us: delta('memory_pressure_full_us'),
    io_pressure_some_us: delta('io_pressure_some_us'), io_pressure_full_us: delta('io_pressure_full_us'),
    end: { memory_current: gauge('memory_current'), memory_peak: gauge('memory_peak'), anon: gauge('anon'), file: gauge('file'), kernel: gauge('kernel'), shmem: gauge('shmem') },
  };
}

// The limit of the start gate (SOP 0019): the largest busy share of each reserved CPU and its
// siblings before the database starts. From the pilot of 2026-12-16 on sds-01 (RFC 0061): the
// largest share with the reservation was 1.0 %, so the rule of SOP 0019 gives its floor, 5 %.
// Null makes the gate only record. Change it only with a new pilot, before the runs it judges.
export const GATE_LIMIT = 0.05;

// The busy and the total time of each CPU in the text of /proc/stat, in ticks. Busy is user,
// nice, system, irq, softirq and steal. iowait is idle time, and user and nice already count
// the guest time.
export function cpuTimes(stat)
{
  return Object.fromEntries((stat ?? '').split('\n').filter(line => /^cpu\d+ /u.test(line)).map(line =>
  {
    const [name, ...values] = line.trim().split(/\s+/u);
    const [user, nice, system, idle, iowait, irq, softirq, steal = 0] = values.map(Number);
    const busy = user + nice + system + irq + softirq + steal;
    return [name, { busy, total: busy + idle + iowait }];
  }));
}

// The busy share of each CPU between two texts of /proc/stat. A share is null when its CPU is
// missing, when a counter went down, or when no tick passed.
export function busyShares(before, after, cpus)
{
  const first = cpuTimes(before), last = cpuTimes(after);
  return Object.fromEntries(cpus.map(cpu =>
  {
    const a = first[`cpu${cpu}`], b = last[`cpu${cpu}`];
    const total = a && b ? b.total - a.total : 0;
    return [cpu, total > 0 && b.busy >= a.busy ? (b.busy - a.busy) / total : null];
  }));
}

// The reasons why one try of the start gate fails. Without a limit, a try never fails.
export function gateReasons(shares, limit)
{
  if (limit === null) return [];
  return Object.entries(shares).flatMap(([cpu, share]) => share === null ? [`the busy share of CPU ${cpu} is not known`]
    : share > limit ? [`CPU ${cpu} was ${(share * 100).toFixed(1)} % busy, above the limit of ${(limit * 100).toFixed(1)} %`] : []);
}

// The start gate (SOP 0019): the busy share of each CPU over a short span, before the
// database starts. After three failed tries, the gate fails with its reason. Without a limit,
// it records one try and passes.
export async function startGate({ cpus, limit = GATE_LIMIT, spanMs = 1000, tries = 3, stat = () => read('/proc/stat'), wait = delay })
{
  const record = { cpus: cpus.join(','), limit, span_ms: spanMs, tries: [] };
  for (let attempt = 1; attempt <= tries; attempt++)
  {
    const before = stat();
    await wait(spanMs);
    const shares = busyShares(before, stat(), cpus);
    const reasons = gateReasons(shares, limit);
    record.tries.push({ shares, reasons });
    if (!reasons.length) return { ...record, passed: true, reason: null };
  }
  return { ...record, passed: false, reason: `the start gate failed ${tries} times: ${record.tries.at(-1).reasons.join('; ')}` };
}

// The number of cores of a CPU list, from the topology of the host, or null when a core is not
// known. Two SMT threads of one core count once: they do less work than two cores.
export function coreCount(list, cpuRoot = '/sys/devices/system/cpu')
{
  const cores = (expand(list) ?? []).map(cpu => ['physical_package_id', 'core_id'].map(file => read(join(cpuRoot, `cpu${cpu}`, 'topology', file))));
  return !cores.length || cores.some(ids => ids.includes(null)) ? null : new Set(cores.map(ids => ids.join(':'))).size;
}

// A CPU list and the SMT siblings of its CPUs, from the topology of the host.

export function withSiblings(list, cpuRoot = '/sys/devices/system/cpu')
{
  const cpus = new Set(expand(list) ?? []);
  for (const cpu of [...cpus]) for (const sibling of expand(read(join(cpuRoot, `cpu${cpu}`, 'topology/thread_siblings_list'))) ?? []) cpus.add(sibling);
  return [...cpus].sort((a, b) => a - b);
}

// The isolation of a run (SOP 0019): reserved when the other slices of the host cannot use its
// CPUs or their siblings, pinned when they can or when that is not known, and shared without a
// CPU list. The reasons say why a run on a CPU list is not reserved.
export function isolation(cpuset, cpus, root = cgroupRoot())
{
  if (!cpuset) return { label: 'shared', reasons: [] };
  const reasons = [];
  for (const slice of ['system.slice', 'user.slice', 'init.scope'])
  {
    const other = expand(read(join(root, slice, 'cpuset.cpus.effective')));
    const shared = other === null ? null : cpus.filter(cpu => other.includes(cpu));
    if (shared === null) reasons.push(`the CPUs of ${slice} are not known`);
    else if (shared.length) reasons.push(`${slice} can use the CPUs ${shared.join(',')}`);
  }
  return { label: reasons.length ? 'pinned' : 'reserved', reasons };
}

// The containers of an earlier run that can still use a CPU of this run: a failed cleanup.
// Each record is from docker inspect. A container in the slice of the run with no CPU list
// can use each CPU of the slice.
export function cleanupProblems(inspects, cpus, cgroupParent = null)
{
  return inspects.filter(inspect => inspect.Config?.Labels?.['eventlog.qa.run'] !== undefined).flatMap(inspect =>
  {
    const list = expand(inspect.HostConfig?.CpusetCpus || null);
    const shared = list === null ? cgroupParent && inspect.HostConfig?.CgroupParent === cgroupParent ? cpus : [] : list.filter(cpu => cpus.includes(cpu));
    return shared.length ? [`the container ${inspect.Name} of an earlier run can still use the CPUs ${shared.join(',')}`] : [];
  });
}

// The isolation of the CPU list of the limits, with the SMT siblings of its CPUs.
export function isolationOf(limits, root = cgroupRoot(), cpuRoot = '/sys/devices/system/cpu')
{
  return limits.cpuset ? isolation(limits.cpuset, withSiblings(limits.cpuset, cpuRoot), root) : isolation(null, []);
}

// The lives of the database cgroup in one run (issue #16). A restart of the container makes a
// new cgroup, and its counters start again from 0. Each restart record has the counters before
// and after the restart.
export function lifeSegments({ start, end, restarts = [] })
{
  const edges = [start, ...restarts.flatMap(({ before, after }) => [before, after]), end];
  return Array.from({ length: edges.length / 2 }, (_, index) => ({ start: edges[2 * index], end: edges[2 * index + 1] }));
}

// The problems of a run in each life of the cgroup, so an OOM kill before a restart stays a
// problem.
export function segmentProblems(limits, segments)
{
  const name = index => segments.length > 1 ? `in life ${index + 1} of ${segments.length} of the container, ` : '';
  return [...new Set(segments.flatMap((segment, index) => environmentProblems(limits, segment.start, segment.end).map(problem => `${name(index)}${problem}`)))];
}

// The memory facts of a run over each life of the cgroup: the sum of the changes, or null when
// one change is not known. The sizes at the end, and memory_peak, are of the last life only.
export function segmentMemoryFacts(segments)
{
  const facts = segments.map(segment => memoryFacts(segment.start, segment.end));
  const last = facts.at(-1);
  const sum = key => facts.some(fact => fact[key] === null) ? null : facts.reduce((total, fact) => total + fact[key], 0);
  const changes = Object.fromEntries(Object.keys(last).filter(key => !['at_memory_limit', 'end'].includes(key)).map(key => [key, sum(key)]));
  return { at_memory_limit: changes.limit_events === null ? null : changes.limit_events > 0, ...changes, end: last.end, lives: segments.length };
}

// Closes the environment block of a run, on success and on failure (SOP 0019, step 5): the end
// record while the container exists, the isolation at the end, the problems and the memory
// facts. A change of the isolation label is a problem. A failed run keeps its error as a
// problem. An end record that fails, or that takes more than timeoutMs, is also a problem.
export async function finishEnvironment(limits, block, { read = null, error = null, isolationEnd = () => isolationOf(limits), timeoutMs = 15000 } = {})
{
  if (read && block.start && !block.end)
  {
    let timer;
    try
    {
      block.end = await Promise.race([read(), new Promise((_, reject) =>
      {
        timer = setTimeout(() => reject(new Error(`no record after ${timeoutMs} ms`)), timeoutMs);
      })]);
    }
    catch (failure)
    {
      block.end_error = failure.message;
    }
    finally
    {
      clearTimeout(timer);
    }
  }
  block.isolation_end = isolationEnd();
  const problems = [];
  if (block.start && block.end)
  {
    const segments = lifeSegments(block);
    problems.push(...segmentProblems(limits, segments));
    block.memory = segmentMemoryFacts(segments);
    block.at_memory_limit = block.memory.at_memory_limit;
  }
  if (block.end_error) problems.push(`the end record failed: ${block.end_error}`);
  if (block.isolation !== undefined && block.isolation_end.label !== block.isolation) problems.push(`the isolation changed from ${block.isolation} at the start to ${block.isolation_end.label} at the end`);
  if (error) problems.push(`the run failed: ${error.message}`);
  block.problems = problems;
  return block;
}
