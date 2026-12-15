import { readFileSync, readdirSync } from 'node:fs';
import { loadavg, release } from 'node:os';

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
  const memory = keyed(row.memory_stat);
  const quota = row.cpu_max ? row.cpu_max.trim().split(/\s+/u) : null;
  return {
    usage_usec: cpu.usage_usec ?? null,
    nr_throttled: cpu.nr_throttled ?? null,
    throttled_usec: cpu.throttled_usec ?? null,
    cpuset_effective: row.cpuset_effective?.trim() || null,
    cpu_max: quota === null ? null : quota[0] === 'max' ? 'max' : Number(quota[0]) / Number(quota[1]),
    memory_current: limit(row.memory_current),
    memory_max: limit(row.memory_max),
    memory_events_max: events.max ?? null,
    swap_max: limit(row.swap_max),
    swap_current: limit(row.swap_current),
    workingset_refault_file: memory.workingset_refault_file ?? null,
    pgscan: memory.pgscan ?? null,
    cpu_pressure_some_us: pressureTotal(row.cpu_pressure),
    io_pressure_some_us: pressureTotal(row.io_pressure),
    memory_pressure_some_us: pressureTotal(row.memory_pressure),
  };
}

// The cgroup counters of the database container, read in the database.
export async function databaseCounters(client)
{
  const { rows: [row] } = await client.query("SELECT\n  pg_catalog.pg_read_file('/sys/fs/cgroup/cpu.stat', TRUE) AS cpu_stat,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/cpuset.cpus.effective', TRUE) AS cpuset_effective,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/cpu.max', TRUE) AS cpu_max,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/memory.current', TRUE) AS memory_current,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/memory.max', TRUE) AS memory_max,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/memory.events', TRUE) AS memory_events,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/memory.swap.max', TRUE) AS swap_max,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/memory.swap.current', TRUE) AS swap_current,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/memory.stat', TRUE) AS memory_stat,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/cpu.pressure', TRUE) AS cpu_pressure,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/io.pressure', TRUE) AS io_pressure,\n  pg_catalog.pg_read_file('/sys/fs/cgroup/memory.pressure', TRUE) AS memory_pressure;");
  return parseDatabaseCounters(row);
}

// The reasons why the configuration of a run is not the one asked. Each record is
// { host, database }; end can be the start record.
export function environmentProblems(limits, start, end)
{
  const problems = [];
  for (const [moment, record] of [['start', start], ['end', end]])
  {
    const database = record?.database ?? {};
    if (limits.cpuset && JSON.stringify(expand(database.cpuset_effective)) !== JSON.stringify(expand(limits.cpuset)))
      problems.push(`at the ${moment}, the CPU list in effect is ${database.cpuset_effective ?? 'not known'}, not the list asked, ${limits.cpuset}`);
    // Docker inspect also checks the swap limit, so only a value that is not 0 is a problem.
    if (typeof database.swap_max === 'number' && database.swap_max !== 0 || database.swap_max === 'max') problems.push(`at the ${moment}, the swap limit is ${database.swap_max}, not 0`);
    if (limits.cpu === null && database.cpu_max !== null && database.cpu_max !== undefined && database.cpu_max !== 'max')
      problems.push(`at the ${moment}, the CPU quota is ${database.cpu_max}, but no quota was asked`);
  }
  const before = start?.database?.nr_throttled, after = end?.database?.nr_throttled;
  if (limits.cpu === null && typeof before === 'number' && typeof after === 'number' && after > before) problems.push(`the database had ${after - before} quota pauses, but no quota was asked`);
  return problems;
}

// True when the database reached its memory limit in the run: its times are then disk times.
// Null when a count is not known.
export function atMemoryLimit(start, end)
{
  const before = start?.database?.memory_events_max, after = end?.database?.memory_events_max;
  return typeof before === 'number' && typeof after === 'number' ? after > before : null;
}
