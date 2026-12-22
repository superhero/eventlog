import pg from 'pg';

// The threads and the memory of a plv8 connection (RFC 0068). The step of make bench-micro
// opens N new connections for each cell, reads /proc of each server process before and after
// one call, and reads the counters of the cgroup of the container. A reader connection that
// never runs plv8 does each read, so it does not change what it measures.

// The tasks of a server process that loaded plv8 3.2.4: the main thread and the V8 workers.
// V8 starts NumberOfProcessors () - 1 workers, at least 1 and at most 16, and
// NumberOfProcessors () counts the online CPUs of the host (RFC 0068, facts 2 and 5).
export const expectedTasks = cpus => 1 + Math.min(Math.max(cpus - 1, 1), 16);

// The CPUs of a list such as "0-3,8-11" of /sys/devices/system/cpu/online.
export function cpuCount(list)
{
  let count = 0;
  for (const part of String(list).trim().split(','))
  {
    const match = /^(\d+)(?:-(\d+))?$/u.exec(part.trim());
    if (!match) throw new Error(`plv8-threads: "${list}" is not a CPU list`);
    count += match[2] === undefined ? 1 : Number(match[2]) - Number(match[1]) + 1;
  }
  return count;
}

// The kB values of /proc/<pid>/status and /proc/<pid>/smaps_rollup that the report keeps, and
// the thread count of the status file.
const statusKeys = ['Threads', 'VmRSS', 'RssAnon', 'RssFile', 'RssShmem'];
const rollupKeys = ['Rss', 'Pss', 'Pss_Anon', 'Pss_File', 'Pss_Shmem'];
const lines = (text, keys) =>
{
  const values = {};
  for (const line of String(text ?? '').split('\n'))
  {
    const match = /^([A-Za-z_]+):\s+(\d+)(?:\s+kB)?\s*$/u.exec(line);
    if (match && keys.includes(match[1])) values[match[1]] = Number(match[2]);
  }
  return values;
};
export const parseStatus = text => lines(text, statusKeys);
export const parseSmapsRollup = text => lines(text, rollupKeys);
export const cpusAllowed = text => /^Cpus_allowed_list:\s+(\S+)\s*$/mu.exec(String(text ?? ''))?.[1] ?? null;

// The "key value" lines of memory.stat and memory.events, as numbers.
export function parseKeyValues(text)
{
  const values = {};
  for (const line of String(text ?? '').split('\n'))
  {
    const match = /^(\S+)\s+(\d+)\s*$/u.exec(line);
    if (match) values[match[1]] = Number(match[2]);
  }
  return values;
}

const median = values =>
{
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const range = values => values.length ? { min: Math.min(...values), max: Math.max(...values), median: median(values) } : null;

// The summary of one repetition of a cell. `before`, `after` and `again` map each PID to its
// read: { tasks, idle, status, rollup }. Rules R1 and R2 of RFC 0068 decide if it is valid.
export function summarizeRepetition(pids, before, after, again)
{
  const problems = [];
  for (const pid of pids)
  {
    if (!before[pid] || !after[pid] || !again[pid]) problems.push(`R1: process ${pid} is not in each read`);
    else if (!before[pid].idle || !after[pid].idle || !again[pid].idle) problems.push(`R1: process ${pid} is not idle in each read`);
    else if (after[pid].tasks !== again[pid].tasks) problems.push(`R2: process ${pid} has ${after[pid].tasks} tasks, then ${again[pid].tasks}`);
  }
  const present = pids.filter(pid => before[pid] && after[pid]);
  const change = key => present.map(pid => after[pid][key] - before[pid][key]).filter(Number.isFinite);
  const field = (read, group, key) => read?.[group]?.[key];
  const delta = (group, key) => present.map(pid => field(after[pid], group, key) - field(before[pid], group, key)).filter(Number.isFinite);
  return {
    processes: pids.length,
    valid: problems.length === 0,
    problems,
    tasks_before: range(present.map(pid => before[pid].tasks)),
    tasks_after: range(present.map(pid => after[pid].tasks)),
    task_change: range(change('tasks')),
    rss_anon_change_kib: range(delta('status', 'RssAnon')),
    vm_rss_change_kib: range(delta('status', 'VmRSS')),
    rss_shmem_change_kib: range(delta('status', 'RssShmem')),
    rss_file_change_kib: range(delta('status', 'RssFile')),
    pss_anon_change_kib: range(delta('rollup', 'Pss_Anon')),
    pss_change_kib: range(delta('rollup', 'Pss')),
  };
}

// Rule R5 of RFC 0068: the cells with 100 connections start only when the host has at least
// two times the expected peak available, and the peak is at most half of the memory limit.
export function memoryAllows({ available_kib, rss_anon_median_kib, connections, memory_gib })
{
  if (!Number.isFinite(available_kib) || !Number.isFinite(rss_anon_median_kib)) return { allowed: false, reason: 'no value for the available memory or the change of RssAnon' };
  const peak = connections * Math.max(rss_anon_median_kib, 0);
  if (available_kib < 2 * peak) return { allowed: false, reason: `the host has ${available_kib} kB available, below 2 x ${peak} kB` };
  if (peak > memory_gib * 1024 * 1024 / 2) return { allowed: false, reason: `the expected peak of ${peak} kB is above half of ${memory_gib} GiB` };
  return { allowed: true, reason: null, expected_peak_kib: peak };
}

// The calls of each state (RFC 0068). Each connection runs one call, after its PID is known.
export const states = {
  baseline: { login: 'admin', calls: ['SELECT 1;'] },
  floor: { login: 'admin', calls: ['DO $$ $$ LANGUAGE plv8;'] },
  write: { login: 'writer', calls: ["CALL log_insert_with_retry ('qa-plv8', $1, 'created', '1.0', '{\"order_id\": 1}'::JSONB, NULL);"] },
  flag: { login: 'admin', calls: ["SET plv8.v8_flags = '--single-threaded';", 'SHOW plv8.v8_flags;', 'DO $$ $$ LANGUAGE plv8;'] },
};

// The cells: the three states at 1, 10 and 100 connections, and the flag at 10.
export const cells = [1, 10, 100].flatMap(connections => ['baseline', 'floor', 'write'].map(state => ({ state, connections }))).concat([{ state: 'flag', connections: 10 }]);

const read = async (reader, path) =>
{
  try
  {
    return (await reader.query('SELECT pg_catalog.pg_read_file ($1) AS text;', [path])).rows[0].text;
  }
  catch
  {
    return null;
  }
};

async function readProcesses(reader, pids)
{
  const { rows } = await reader.query("SELECT\n  p.pid,\n  (SELECT pg_catalog.count(*) FROM pg_catalog.pg_ls_dir ('/proc/' || p.pid || '/task', TRUE, FALSE)) AS tasks,\n  pg_catalog.pg_read_file ('/proc/' || p.pid || '/status', TRUE) AS status,\n  a.state\nFROM\n  pg_catalog.unnest($1::INTEGER[]) AS p (pid)\n  LEFT JOIN pg_catalog.pg_stat_activity AS a ON a.pid = p.pid;", [pids]);
  const reads = {};
  for (const row of rows)
  {
    reads[row.pid] = { tasks: Number(row.tasks), idle: row.state === 'idle', status: parseStatus(row.status), rollup: parseSmapsRollup(await read(reader, `/proc/${row.pid}/smaps_rollup`)) };
  }
  return reads;
}

async function cgroup(reader)
{
  const value = async name =>
  {
    const text = await read(reader, `/sys/fs/cgroup/${name}`);
    return text === null ? null : Number(text.trim());
  };
  const stat = parseKeyValues(await read(reader, '/sys/fs/cgroup/memory.stat'));
  return {
    pids_current: await value('pids.current'),
    memory_current: await value('memory.current'),
    memory_stat: Object.fromEntries(['anon', 'file', 'shmem', 'kernel_stack', 'pagetables'].map(key => [key, stat[key] ?? null])),
    memory_events: parseKeyValues(await read(reader, '/sys/fs/cgroup/memory.events')),
  };
}

// Waits until each PID has the state, or is gone with `gone`. The limit only stops a hang.
async function waitFor(reader, pids, gone)
{
  const limit = Date.now() + 60_000;
  for (;;)
  {
    const { rows } = await reader.query("SELECT\n  pg_catalog.count(*) FILTER (WHERE a.state = 'idle') AS idle,\n  pg_catalog.count(*) AS present\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  a.pid = ANY ($1::INTEGER[]);", [pids]);
    const { idle, present } = rows[0];
    if (gone ? Number(present) === 0 : Number(idle) === pids.length) return;
    if (Date.now() > limit) throw new Error(`plv8-threads: ${gone ? `${present} processes did not end` : `${idle} of ${pids.length} processes are idle`} after 60 s`);
    await new Promise(done => setTimeout(done, 50));
  }
}

async function repetition(reader, connect, cell, index)
{
  const clients = [];
  try
  {
    const state = states[cell.state];
    for (let at = 0; at < cell.connections; at++)
    {
      const client = connect(state.login);
      client.on('error', () =>
      {});
      await client.connect();
      clients.push(client);
    }
    const pids = [];
    for (const client of clients) pids.push((await client.query("SELECT\n  pg_catalog.pg_backend_pid() AS pid;")).rows[0].pid);
    await waitFor(reader, pids, false);
    const groupBefore = await cgroup(reader);
    const before = await readProcesses(reader, pids);
    const flagShown = [];
    for (const [at, client] of clients.entries())
    {
      for (const call of state.calls)
      {
        const result = await client.query(call, call.includes('$1') ? [`r-${cell.state}-${cell.connections}-${index}-${at}`] : []);
        if (call.startsWith('SHOW')) flagShown.push(result.rows[0].plv8_v8_flags ?? Object.values(result.rows[0])[0]);
      }
    }
    await waitFor(reader, pids, false);
    const after = await readProcesses(reader, pids);
    const again = await readProcesses(reader, pids);
    const groupAfter = await cgroup(reader);
    const summary = summarizeRepetition(pids, before, after, again);
    // Rule R6: the flag cell is valid only when the flag was set before the first plv8 call.
    if (cell.state === 'flag' && !flagShown.every(value => value === '--single-threaded'))
    {
      summary.valid = false;
      summary.problems.push(`R6: SHOW plv8.v8_flags gave ${JSON.stringify(flagShown)}`);
    }
    // Rule R4: the memory values are valid only when the cgroup had no limit event and no OOM kill.
    const events = key => (groupAfter.memory_events[key] ?? 0) - (groupBefore.memory_events[key] ?? 0);
    summary.memory_valid = events('max') === 0 && events('oom_kill') === 0;
    summary.cgroup = { before: groupBefore, after: groupAfter, pids_change: groupAfter.pids_current - groupBefore.pids_current, memory_change: groupAfter.memory_current - groupBefore.memory_current };
    summary.raw = { pids, before, after, again };
    return summary;
  }
  finally
  {
    const pids = [];
    for (const client of clients)
    {
      pids.push(client.processID);
      await client.end().catch(() =>
      {});
    }
    await waitFor(reader, pids.filter(Boolean), true).catch(() =>
    {});
  }
}

// The step. `uri` is the URI of the administrator, `admin` a connection of the administrator,
// `memoryGiB` the memory limit of the container, and `repetitions` the count for each cell.
export async function plv8Threads({ uri, admin, memoryGiB, repetitions = 3 })
{
  const maxConnections = Number((await admin.query('SHOW max_connections;')).rows[0].max_connections);
  if (maxConnections < 130) throw new Error(`plv8-threads: max_connections is ${maxConnections}; the step needs 130 or more (MAX_CONNECTIONS=130)`);
  await admin.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-plv8\",\"event\":\"created\",\"schema\":{\"type\":\"object\",\"required\":[\"order_id\"],\"properties\":{\"order_id\":{\"type\":\"integer\"}}}}'::JSONB);");
  await admin.query("CREATE ROLE qa_plv8_writer LOGIN PASSWORD 'qa-only' IN ROLE writer_log;");
  const login = new URL(uri);
  login.username = 'qa_plv8_writer';
  login.password = 'qa-only';
  const connect = name => new pg.Client({ connectionString: name === 'writer' ? login.toString() : uri, statement_timeout: 600_000 });
  const reader = connect('admin');
  reader.on('error', () =>
  {});
  await reader.connect();
  try
  {
    const readerPid = (await reader.query('SELECT pg_catalog.pg_backend_pid () AS pid;')).rows[0].pid;
    const online = (await read(reader, '/sys/devices/system/cpu/online'))?.trim() ?? null;
    const facts = {
      cpu_online: online,
      cpus: online === null ? null : cpuCount(online),
      cpus_allowed_list: cpusAllowed(await read(reader, `/proc/${readerPid}/status`)),
      transparent_hugepage: (await read(reader, '/sys/kernel/mm/transparent_hugepage/enabled'))?.trim() ?? null,
      mem_available_kib: Number(/^MemAvailable:\s+(\d+)/mu.exec(await read(reader, '/proc/meminfo') ?? '')?.[1] ?? NaN),
      max_connections: maxConnections,
      server_version: (await reader.query('SHOW server_version;')).rows[0].server_version,
      plv8_version: (await reader.query("SELECT extversion FROM pg_catalog.pg_extension WHERE extname = 'plv8';")).rows[0]?.extversion ?? null,
      smaps_rollup_readable: (await read(reader, `/proc/${readerPid}/smaps_rollup`)) !== null,
    };
    facts.expected_tasks = facts.cpus === null ? null : expectedTasks(facts.cpus);
    const results = {};
    let memory = null;
    for (const cell of cells)
    {
      const name = `${cell.state}_${cell.connections}`;
      if (cell.connections === 100)
      {
        memory ??= memoryAllows({ available_kib: Number(/^MemAvailable:\s+(\d+)/mu.exec(await read(reader, '/proc/meminfo') ?? '')?.[1] ?? NaN),
          rss_anon_median_kib: results.write_10?.rss_anon_change_kib_median ?? NaN, connections: 100, memory_gib: memoryGiB });
        if (!memory.allowed)
        {
          results[name] = { ...cell, not_run: `memory: ${memory.reason}` };
          console.log(`plv8-threads: ${name} not run: ${memory.reason}`);
          continue;
        }
      }
      const runs = [];
      for (let index = 0; index < repetitions; index++) runs.push(await repetition(reader, connect, cell, index));
      const all = key => runs.flatMap(run => run[key] === null ? [] : [run[key].min, run[key].max]);
      // Rule R3: the prediction of RFC 0068, 1 task before the call, and after it 1 with no plv8
      // or the count of the source.
      const predicted = cell.state === 'baseline' ? 1 : facts.expected_tasks;
      const counts = runs.flatMap(run => [run.tasks_before?.min, run.tasks_before?.max, run.tasks_after?.min, run.tasks_after?.max]);
      results[name] = { ...cell, valid: runs.every(run => run.valid), memory_valid: runs.every(run => run.memory_valid),
        predicted_tasks: predicted, as_predicted: counts.every((count, index) => count === (index % 4 < 2 ? 1 : predicted)),
        tasks_before: range(all('tasks_before')), tasks_after: range(all('tasks_after')),
        rss_anon_change_kib_median: median(runs.map(run => run.rss_anon_change_kib?.median).filter(Number.isFinite)),
        pss_anon_change_kib_median: median(runs.map(run => run.pss_anon_change_kib?.median).filter(Number.isFinite)),
        runs };
      const summary = results[name];
      console.log(`plv8-threads: ${name}: tasks ${summary.tasks_before?.min}..${summary.tasks_before?.max} -> ${summary.tasks_after?.min}..${summary.tasks_after?.max}, RssAnon +${summary.rss_anon_change_kib_median} kB, Pss_Anon +${summary.pss_anon_change_kib_median} kB, valid ${summary.valid}, memory valid ${summary.memory_valid}`);
    }
    return { plv8_threads: { facts, memory_rule: memory, cells: results } };
  }
  finally
  {
    await reader.end().catch(() =>
    {});
  }
}
