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

// The root of the CPU files of the host. The runner of an adapter can mount it at another path
// (QA_CPU_ROOT), as the cgroup tree (QA_CGROUP_ROOT).
export const cpuRoot = () => process.env.QA_CPU_ROOT || '/sys/devices/system/cpu';

// A whole number in the text of a file, or null.
const whole = text => typeof text === 'string' && /^\d+$/u.test(text) ? Number(text) : null;

const cpuDirectories = () => list('/sys/devices/system/cpu').filter(name => /^cpu\d+$/u.test(name)).sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
// The total of one line of a pressure file, in microseconds, or null.
const pressureTotal = (text, kind = 'some') =>
{
  const match = new RegExp(`^${kind} .*total=(\\d+)`, 'mu').exec(text ?? '');
  return match ? Number(match[1]) : null;
};

// The settings of the host that can change a result. With a CPU list, also the highest
// performance level and the base frequency of each run CPU and its siblings: the top frequency
// can differ between cores, so microseconds do not compare between pairs (RFC 0072).
export function hostSettings(limits = null, cpuFiles = cpuRoot())
{
  return {
    scaling_governor: read('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor'),
    energy_performance_preference: read('/sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference'),
    no_turbo: read('/sys/devices/system/cpu/intel_pstate/no_turbo'),
    transparent_hugepage: read('/sys/kernel/mm/transparent_hugepage/enabled'),
    smt: read('/sys/devices/system/cpu/smt/control'),
    kernel: release(),
    cmdline: read('/proc/cmdline'),
    cpus: limits?.cpuset ? Object.fromEntries(withSiblings(limits.cpuset, cpuFiles).map(cpu => [cpu, { highest_perf: whole(read(join(cpuFiles, `cpu${cpu}`, 'acpi_cppc/highest_perf'))),
      base_frequency_khz: whole(read(join(cpuFiles, `cpu${cpu}`, 'cpufreq/base_frequency'))) }])) : null,
  };
}

// The span counters of the run CPUs at one time (RFC 0072): for each CPU, the cumulative
// feedback counters ref and del, the base frequency, reference_perf and nominal_perf, the thermal
// throttle counts and times, and the busy ticks of /proc/stat; and the CPU time of the slice of
// the run. The feedback counters
// are 64 bits, so they stay text. A read of feedback_ctrs can interrupt a busy CPU, so give only
// the CPUs of the run and their siblings. A value that is not known is null.
export function spanCounters(cpus, { cgroupParent = null, root = cgroupRoot(), cpuFiles = cpuRoot(), stat = () => read('/proc/stat') } = {})
{
  const ticks = cpuTimes(stat());
  const file = (cpu, name) => read(join(cpuFiles, `cpu${cpu}`, name));
  const slice = cgroupParent ? /^usage_usec (\d+)$/mu.exec(read(join(root, cgroupParent, 'cpu.stat')) ?? '') : null;
  return {
    at_ms: performance.now(),
    cpus: Object.fromEntries(cpus.map(cpu =>
    {
      const feedback = /ref:(\d+)\s+del:(\d+)/u.exec(file(cpu, 'acpi_cppc/feedback_ctrs') ?? '');
      return [cpu, { ref: feedback?.[1] ?? null, del: feedback?.[2] ?? null, base_frequency_khz: whole(file(cpu, 'cpufreq/base_frequency')),
        reference_perf: whole(file(cpu, 'acpi_cppc/reference_perf')), nominal_perf: whole(file(cpu, 'acpi_cppc/nominal_perf')),
        core_throttle_count: whole(file(cpu, 'thermal_throttle/core_throttle_count')), core_throttle_ms: whole(file(cpu, 'thermal_throttle/core_throttle_total_time_ms')),
        package_throttle_count: whole(file(cpu, 'thermal_throttle/package_throttle_count')), package_throttle_ms: whole(file(cpu, 'thermal_throttle/package_throttle_total_time_ms')),
        busy_ticks: ticks[`cpu${cpu}`]?.busy ?? null, core: [file(cpu, 'topology/physical_package_id'), file(cpu, 'topology/core_id')].includes(null) ? null : `${file(cpu, 'topology/physical_package_id')}:${file(cpu, 'topology/core_id')}` }];
    })),
    slice_usage_usec: slice ? Number(slice[1]) : null,
  };
}

// The changes of the span counters from one read to a later one, or null without the two reads.
// A change is null when a value is not known or went down.
export function spanChanges(before, after)
{
  if (!before || !after) return null;
  const delta = (a, b) => typeof a === 'number' && typeof b === 'number' && b >= a ? b - a : null;
  const large = (a, b) => typeof a === 'string' && typeof b === 'string' && BigInt(b) >= BigInt(a) ? Number(BigInt(b) - BigInt(a)) : null;
  return {
    ms: delta(before.at_ms, after.at_ms),
    cpus: Object.fromEntries(Object.entries(after.cpus).map(([cpu, last]) =>
    {
      const first = before.cpus?.[cpu] ?? {};
      return [cpu, { ref: large(first.ref, last.ref), del: large(first.del, last.del), base_frequency_khz: last.base_frequency_khz,
        reference_perf: last.reference_perf ?? null, nominal_perf: last.nominal_perf ?? null, core: last.core ?? null,
        ...Object.fromEntries(['core_throttle_count', 'core_throttle_ms', 'package_throttle_count', 'package_throttle_ms', 'busy_ticks'].map(key => [key, delta(first[key], last[key])])) }];
    })),
    slice_usage_usec: delta(before.slice_usage_usec, after.slice_usage_usec),
  };
}

// The facts of a span from the changes of one or more parts, such as each life of the container
// (RFC 0072). The mean frequency of the busy time is base_frequency * del / ref. ref counts at
// reference_perf and base_frequency is the frequency of nominal_perf, so the frequency is null
// when the two levels are known and differ. The other work
// on the run cores is their busy time less the CPU time of the database. The CPU time of the
// neighbors is the CPU time of the slice less that of the database. The two threads of one core
// give the same core throttle count, so the core counts of the span are the sum over the cores,
// with the largest value of the threads of each core (RFC 0072, "Stage 1 record"). A CPU with no
// known core counts as its own core. The package counts are the same for each CPU of a package,
// so the largest one is given. A value that is not known is null.
export function spanFacts(changes, databaseUsec = null, ticksPerSecond = 100)
{
  if (!changes.length || changes.some(change => !change)) return null;
  const sum = values => values.some(value => value === null || value === undefined) ? null : values.reduce((total, value) => total + value, 0);
  const cpus = Object.keys(changes.at(-1).cpus);
  const field = (cpu, key) => sum(changes.map(change => change.cpus[cpu]?.[key] ?? null));
  const base = cpu =>
  {
    const { base_frequency_khz: frequency = null, reference_perf: reference = null, nominal_perf: nominal = null } = changes.at(-1).cpus[cpu];
    return typeof reference === 'number' && typeof nominal === 'number' && reference !== nominal ? null : frequency;
  };
  const facts = Object.fromEntries(cpus.map(cpu =>
  {
    const ref = field(cpu, 'ref'), del = field(cpu, 'del'), busy = field(cpu, 'busy_ticks');
    return [cpu, { mean_frequency_khz: ref && del !== null && base(cpu) !== null ? base(cpu) * del / ref : null,
      core_throttle_count: field(cpu, 'core_throttle_count'), core_throttle_ms: field(cpu, 'core_throttle_ms'),
      package_throttle_count: field(cpu, 'package_throttle_count'), package_throttle_ms: field(cpu, 'package_throttle_ms'),
      busy_usec: busy === null ? null : busy * 1e6 / ticksPerSecond }];
  }));
  const refs = sum(cpus.map(cpu => field(cpu, 'ref')));
  const weighted = sum(cpus.map(cpu => field(cpu, 'ref') === null || field(cpu, 'del') === null || base(cpu) === null ? null : base(cpu) * field(cpu, 'del')));
  const largest = key => cpus.some(cpu => facts[cpu][key] === null) ? null : Math.max(...cpus.map(cpu => facts[cpu][key]));
  const busy = sum(cpus.map(cpu => facts[cpu].busy_usec));
  const cores = Object.values(Object.groupBy(cpus, cpu => changes.at(-1).cpus[cpu].core ?? `cpu${cpu}`));
  const eachCore = key => cores.some(group => group.some(cpu => facts[cpu][key] === null)) ? null : sum(cores.map(group => Math.max(...group.map(cpu => facts[cpu][key]))));
  const slice = sum(changes.map(change => change.slice_usage_usec));
  const known = typeof databaseUsec === 'number';
  return {
    ms: sum(changes.map(change => change.ms)), parts: changes.length, mean_frequency_khz: weighted === null || !refs ? null : weighted / refs,
    core_throttle_count: eachCore('core_throttle_count'), core_throttle_ms: eachCore('core_throttle_ms'),
    package_throttle_count: largest('package_throttle_count'), package_throttle_ms: largest('package_throttle_ms'),
    busy_usec: busy, database_usec: known ? databaseUsec : null, other_work_usec: busy === null || !known ? null : busy - databaseUsec,
    neighbor_usec: slice === null || !known ? null : slice - databaseUsec, cpus: facts,
  };
}

// The facts of the span between two reads of the span counters.
export const spanDelta = (before, after, databaseUsec = null) => spanFacts([spanChanges(before, after)], databaseUsec);

// The counters of the host at one time. In a container, most files of /proc and /sys show the
// values of the host. With a CPU list, the span counters of its CPUs and their siblings too,
// unless span is false: a read of feedback_ctrs can interrupt a run CPU, so a repeated record in
// a measured span can leave them out (RFC 0072).
export function hostCounters(limits = null, { span = true } = {})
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
    span: span && limits?.cpuset ? spanCounters(withSiblings(limits.cpuset, cpuRoot()), { cgroupParent: limits.cgroupParent ?? null }) : null,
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
// names its collector, the duration of the read, and the time after it (at_ms). A collector
// can be forced (RFC 0072): host, sql or exec. A forced collector that cannot read throws. A
// run on a CPU list forces host (runCollector).
export function counterReader({ id, cgroupParent = null, client = null, container = null, root = cgroupRoot(), collector: forced = null })
{
  if (forced !== null && !['host', 'sql', 'exec'].includes(forced)) throw new Error(`counterReader: the collector "${forced}" is not host, sql or exec`);
  const directory = forced === null || forced === 'host' ? cgroupDirectory(id, cgroupParent, root) : null;
  if (forced === 'host' && !directory) throw new Error(`counterReader: the host collector finds no cgroup directory of the container ${id} under ${root}`);
  if (forced === 'sql' && !client) throw new Error('counterReader: the sql collector needs a client');
  if (forced === 'exec' && !container) throw new Error('counterReader: the exec collector needs a container');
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
    else if (client && forced !== 'exec')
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

// The change of one counter between two records of a counter reader, or null as above. The
// edge reads of a measured span use it (RFC 0072, "Edge reads").
export const counterDelta = (before, after, key) => change({ database: before }, { database: after }, key);

// The collector that a run must use: host with a CPU list (SOP 0019, RFC 0072, rule 12), so a
// run that cannot read the host files fails at its start. With no CPU list, the reader selects.
export const runCollector = limits => limits?.cpuset ? 'host' : null;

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
    // With a CPU list, each record uses the host collector (SOP 0019, RFC 0072, rule 12): the sql
    // and exec reads add work to the database. A record with no collector cannot show that it is
    // from the host, so it is a problem too.
    if (limits.cpuset && database.collector !== 'host')
      problems.push(`at the ${moment}, the counters come from the ${typeof database.collector === 'string' ? database.collector : 'unknown'} collector, not from the host collector`);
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
export function coreCount(list, cpuFiles = cpuRoot())
{
  const cores = (expand(list) ?? []).map(cpu => ['physical_package_id', 'core_id'].map(file => read(join(cpuFiles, `cpu${cpu}`, 'topology', file))));
  return !cores.length || cores.some(ids => ids.includes(null)) ? null : new Set(cores.map(ids => ids.join(':'))).size;
}

// A CPU list and the SMT siblings of its CPUs, from the topology of the host.

export function withSiblings(list, cpuFiles = cpuRoot())
{
  const cpus = new Set(expand(list) ?? []);
  for (const cpu of [...cpus]) for (const sibling of expand(read(join(cpuFiles, `cpu${cpu}`, 'topology/thread_siblings_list'))) ?? []) cpus.add(sibling);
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
  return labeledSharing(inspects, cpus, cgroupParent).map(({ inspect, shared }) => `the container ${inspect.Name} of an earlier run can still use the CPUs ${shared.join(',')}`);
}

// The labeled containers that can use a CPU of a run, with those CPUs.
function labeledSharing(inspects, cpus, cgroupParent)
{
  return inspects.filter(inspect => inspect.Config?.Labels?.['eventlog.qa.run'] !== undefined).map(inspect =>
  {
    const list = expand(inspect.HostConfig?.CpusetCpus || null);
    return { inspect, shared: list === null ? cgroupParent && inspect.HostConfig?.CgroupParent === cgroupParent ? cpus : [] : list.filter(cpu => cpus.includes(cpu)) };
  }).filter(({ shared }) => shared.length);
}

// The end check of a run on a CPU list (RFC 0072): another labeled container, not one of the
// run, can use a CPU of the run. Runs at the same time must use other CPUs.
export function neighborProblems(inspects, cpus, cgroupParent = null, ownIds = [])
{
  const own = id => ownIds.some(ownId => ownId && (id ?? '').startsWith(ownId));
  return labeledSharing(inspects.filter(inspect => !own(inspect.Id)), cpus, cgroupParent)
    .map(({ inspect, shared }) => `another container of the slice can use a CPU of the run: ${inspect.Name} can use the CPUs ${shared.join(',')}`);
}

// The isolation of the CPU list of the limits, with the SMT siblings of its CPUs.
export function isolationOf(limits, root = cgroupRoot(), cpuFiles = cpuRoot())
{
  return limits.cpuset ? isolation(limits.cpuset, withSiblings(limits.cpuset, cpuFiles), root) : isolation(null, []);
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
// record while the container exists, the isolation at the end, the problems, the memory facts
// and the span facts over each life of the container (RFC 0072). A change of the isolation
// label is a problem. A failed run keeps its error as a problem. An end record that fails, or
// that takes more than timeoutMs, is also a problem. neighbors gives the problems of other
// containers that can use a CPU of the run at the end.
export async function finishEnvironment(limits, block, { read = null, error = null, isolationEnd = () => isolationOf(limits), timeoutMs = 15000, neighbors = null } = {})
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
    const usage = segments.map(segment => change(segment.start, segment.end, 'usage_usec'));
    block.span = spanFacts(segments.map(segment => spanChanges(segment.start?.host?.span, segment.end?.host?.span)), usage.includes(null) ? null : usage.reduce((total, value) => total + value, 0));
  }
  if (block.end_error) problems.push(`the end record failed: ${block.end_error}`);
  if (neighbors)
  {
    try
    {
      block.neighbors_end = await neighbors();
      problems.push(...block.neighbors_end);
    }
    catch (failure)
    {
      problems.push(`the check of the other containers at the end failed: ${failure.message}`);
    }
  }
  if (block.isolation !== undefined && block.isolation_end.label !== block.isolation) problems.push(`the isolation changed from ${block.isolation} at the start to ${block.isolation_end.label} at the end`);
  if (error) problems.push(`the run failed: ${error.message}`);
  block.problems = problems;
  return block;
}

// The CPU list that a process can use, from the text of /proc/<pid>/status, or null.
export function allowedCpus(status)
{
  const match = /^Cpus_allowed_list:\s*(\S+)$/mu.exec(status ?? '');
  return match ? match[1] : null;
}

// The CPU list of the generator in effect, and its label (RFC 0065). The generator and the
// consumers are this process. The problems name each CPU of the database, or its SMT sibling,
// that the generator can use. Only an open-loop run (strict) refuses them: a closed-loop run
// keeps them as a record.
export function generatorFacts(databaseCpus, { strict = false, status = read('/proc/self/status'), root = cgroupRoot(), cpuFiles = cpuRoot() } = {})
{
  const cpus = allowedCpus(status);
  const list = expand(cpus);
  if (list === null) return { cpus: null, label: null, shared: null, problems: strict ? ['the CPU list of the generator is not known'] : [] };
  const own = withSiblings(cpus, cpuFiles);
  const shared = databaseCpus.filter(cpu => own.includes(cpu));
  return { cpus, label: isolation(cpus, own, root).label, shared,
    problems: strict && shared.length ? [`the generator can use the CPUs ${shared.join(',')} of the database or their siblings`] : [] };
}

// The write bytes and the write operations of the text of io.stat, over all devices, or null.
export function ioWrites(text)
{
  if (typeof text !== 'string') return null;
  const sum = key => [...text.matchAll(new RegExp(`\\b${key}=(\\d+)`, 'gu'))].reduce((total, match) => total + Number(match[1]), 0);
  return { write_bytes: sum('wbytes'), write_ops: sum('wios') };
}

// The CPU time in the text of cpu.stat, in microseconds, or null.
export function usageUsec(text)
{
  const match = /^usage_usec (\d+)$/mu.exec(text ?? '');
  return match ? Number(match[1]) : null;
}

// The cgroup directory of this process under the root of the host, from /proc/self/cgroup, or
// null when the process sees only its own cgroup ("/").
export function ownCgroup(root = cgroupRoot(), text = read('/proc/self/cgroup'))
{
  const match = /^0::(\/\S*)$/mu.exec(text ?? '');
  if (!match || match[1] === '/') return null;
  const path = join(root, match[1]);
  return existsSync(join(path, 'cgroup.procs')) ? path : null;
}

// The counters of the disturbance signals at one time (RFC 0065). pairs: { <list>: <cgroup
// directory of the container on it> }, for example the database and the generator. The other
// containers are the directories of bench.slice that are not one of the pairs. S3 reads io.stat
// of system.slice, user.slice and of each other container; S4 reads cpu.stat of each other
// container. slice: the slice of the run. With no slice, or a slice directory that cannot be
// read, the other containers are not known (null): S3 and S4 are then not known, and no interval
// is quiet.
export function signalCounters(pairs, { slice = 'bench.slice', root = cgroupRoot(), cpuFiles = cpuRoot(), stat = () => read('/proc/stat') } = {})
{
  const ticks = cpuTimes(stat());
  const own = Object.values(pairs).filter(Boolean);
  let names = null;
  try
  {
    names = slice ? readdirSync(join(root, slice)) : null;
  }
  catch
  {
    names = null;
  }
  const others = names?.map(name => join(root, slice, name)).filter(path => existsSync(join(path, 'cgroup.procs')) && !own.includes(path)) ?? null;
  return {
    at_ms: performance.now(),
    pairs: Object.fromEntries(Object.entries(pairs).map(([cpus, directory]) => [cpus, {
      busy_ticks: withSiblings(cpus, cpuFiles).map(cpu => ticks[`cpu${cpu}`]?.busy ?? null),
      usage_usec: directory ? usageUsec(read(join(directory, 'cpu.stat'))) : null,
    }])),
    slices: Object.fromEntries(['system.slice', 'user.slice'].map(slice => [slice, ioWrites(read(join(root, slice, 'io.stat')))])),
    others: others && Object.fromEntries(others.map(path => [relative(root, path), { usage_usec: usageUsec(read(join(path, 'cpu.stat'))), ...ioWrites(read(join(path, 'io.stat'))) }])),
  };
}

// One interval of the disturbance signals between two reads of signalCounters, in the form of
// disturbance in qa/capacity-open.js. S1 of a pair: its busy time less the CPU time of its
// container, divided by that CPU time; null when a value is not known or the container used no
// CPU time. S3: the write bytes and operations of the slices and the other containers. S4: the
// CPU time of each other container, as a share of one CPU. A container that is new in the
// interval counts from 0; one that ended does not count. When the other containers are not
// known in one of the two reads, S3 and S4 are null (not known).
export function signalInterval(before, after, ticksPerSecond = 100)
{
  const known = Boolean(before.others && after.others);
  const ms = after.at_ms - before.at_ms;
  const delta = (a, b) => typeof a === 'number' && typeof b === 'number' && b >= a ? b - a : null;
  const s1 = Object.fromEntries(Object.entries(after.pairs).map(([cpus, last]) =>
  {
    const first = before.pairs[cpus];
    const ticks = last.busy_ticks.map((value, index) => delta(first?.busy_ticks[index], value));
    const usage = delta(first?.usage_usec, last.usage_usec);
    if (ticks.includes(null) || !usage) return [cpus, null];
    const busy = ticks.reduce((total, value) => total + value, 0) * 1e6 / ticksPerSecond;
    return [cpus, (busy - usage) / usage];
  }));
  const writes = (first, last) => ({ write_bytes: delta(first?.write_bytes ?? 0, last?.write_bytes ?? 0) ?? 0, write_ops: delta(first?.write_ops ?? 0, last?.write_ops ?? 0) ?? 0 });
  const parts = known ? [...Object.entries(after.slices).map(([name, last]) => writes(before.slices[name], last)),
    ...Object.entries(after.others).map(([name, last]) => writes(before.others[name], last))] : [];
  return {
    ms,
    s1,
    s3: known ? { write_bytes: parts.reduce((total, part) => total + part.write_bytes, 0), write_ops: parts.reduce((total, part) => total + part.write_ops, 0) } : null,
    s4: !known ? null : Object.fromEntries(Object.entries(after.others).map(([name, last]) =>
    {
      const usage = delta(before.others[name]?.usage_usec ?? 0, last.usage_usec);
      return [name, usage === null || !(ms > 0) ? null : usage / (ms * 1000)];
    })),
  };
}

// The refusal of a cache volume in use (RFC 0065): two servers on one data directory. names: the
// running containers that mount the volume.
export function volumeProblems(names, volume)
{
  return names.length ? [`the cache volume ${volume} is in use by ${names.join(', ')}: give the run its own volume with BENCH_CACHE`] : [];
}

// The record of the generator of a closed-loop run (item 17, RFC 0061, R3): generatorFacts, not
// strict, with the cgroup of this process and its CPU time at the start. finishGenerator adds the
// CPU time at the end. A process in a container sees only its own cgroup ("/"), so the caller can
// give the path of the cgroup under the root in QA_GENERATOR_CGROUP, for example
// bench.slice/docker-<id>.scope.
export function generatorRecord(databaseCpus, { root = cgroupRoot(), cgroupText = read('/proc/self/cgroup'), cgroupPath = process.env.QA_GENERATOR_CGROUP || null, ...options } = {})
{
  const given = cgroupPath ? join(root, cgroupPath) : null;
  const cgroup = ownCgroup(root, cgroupText) ?? (given && existsSync(join(given, 'cpu.stat')) ? given : null);
  return { ...generatorFacts(databaseCpus, { root, ...options }), cgroup: cgroup ? relative(root, cgroup) : null, usage_usec_start: cgroup ? usageUsec(read(join(cgroup, 'cpu.stat'))) : null };
}

// The neighbors of a run from the facts of its span (item 17, RFC 0061, R5): the CPU share of
// the other work in the slice of the run, less the generator when it is in that slice, in CPUs,
// and the package throttle events for each minute. null when a value is not known.
export function neighborFacts(span, generatorUsec = 0)
{
  const minutes = span?.ms ? span.ms / 60_000 : null;
  const neighbor = typeof span?.neighbor_usec === 'number' && typeof generatorUsec === 'number' && minutes ? (span.neighbor_usec - generatorUsec) / (span.ms * 1000) : null;
  const throttle = typeof span?.package_throttle_count === 'number' && minutes ? span.package_throttle_count / minutes : null;
  return { neighbor_cpu_share: neighbor, package_throttles_per_minute: throttle };
}

// The end of the generator record, and the neighbors of the block. The CPU time of the generator
// counts as other work of the slice only when its cgroup is in the slice of the database. With no
// known cgroup, the CPU time of the generator is not known, so the neighbor share is null.
export function finishGenerator(block, limits, root = cgroupRoot())
{
  if (!block.generator) return block;
  const end = block.generator.cgroup ? usageUsec(read(join(root, block.generator.cgroup, 'cpu.stat'))) : null;
  block.generator.usage_usec_end = end;
  const used = typeof end === 'number' && typeof block.generator.usage_usec_start === 'number' ? end - block.generator.usage_usec_start : null;
  const inSlice = Boolean(limits.cgroupParent && block.generator.cgroup?.startsWith(`${limits.cgroupParent}/`));
  block.neighbors = neighborFacts(block.span, block.generator.cgroup === null ? null : inSlice ? used : 0);
  return block;
}

// The commit of a run and whether its tree had a change. The adapter gives QA_COMMIT and
// QA_DIRTY to a runner container with no git (item 17): the worker checked the commit and
// refuses a clone with a change to a tracked file. Without QA_COMMIT, git gives both. git(args)
// returns the output of git with those arguments.
export function runCommit(env, git, { short = false } = {})
{
  if (env.QA_COMMIT)
  {
    if (!['true', 'false'].includes(env.QA_DIRTY)) throw new Error(`QA_DIRTY is "${env.QA_DIRTY}", not true or false, with QA_COMMIT`);
    return { commit: short ? env.QA_COMMIT.slice(0, 7) : env.QA_COMMIT, dirty: env.QA_DIRTY === 'true' };
  }
  return { commit: git(short ? ['rev-parse', '--short', 'HEAD'] : ['rev-parse', 'HEAD']).trim(), dirty: git(['status', '--porcelain']).trim() !== '' };
}
