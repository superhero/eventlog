import pg from 'pg';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { cpus, hostname, loadavg } from 'node:os';
import { execFileSync } from 'node:child_process';
import { sqlFiles } from './format.js';
import { databaseLimits, planNumbers } from './capacity-core.js';
import { crashLines, serverLog } from './server-log.js';
import { standInConnections } from './stand-in.js';
import { withoutClosedCheck } from './closed-check.js';
import { aggregatePartitions } from './aggregate-partitions.js';
import { pauseWatcher } from './watcher.js';
import { dueCells, dueDrain } from './due-drain.js';
import { between } from './backlog.js';
import { databaseContainer, verifyDatabaseContainer } from './database-container.js';
import { atMemoryLimit, cpuList, databaseCounters, environmentProblems, hostCounters, hostSettings, sliceName } from './environment.js';

// Measures one step of the write path in isolation, inside the database (RFC 0016). The two
// designs alternate in short rounds in one session, so load from other processes hits both
// about equally. Each round reports microseconds per operation for each design.
const valued = ['--max-connections', '--step', '--sizes', '--cpu', '--cells', '--budget', '--cpuset', '--cgroup-parent'];
const option = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null;
const maxConnections = option('--max-connections') === null ? null : Number(option('--max-connections'));
const output = process.argv.slice(2).find((value, index, values) => !value.startsWith('--') && !valued.includes(values[index - 1]))
  ?? `.agents/benchmarks/micro/${new Date().toISOString().replaceAll(':', '-')}.json`;
const ROUNDS = 40;
// The CPU list and the systemd slice of the database container (make bench-micro CPUSET=...
// CGROUP_PARENT=...), or null (RFC 0061).
const CPUSET = cpuList(option('--cpuset'));
const CGROUP_PARENT = sliceName(option('--cgroup-parent'));
// The CPU quota of the database container (make bench-micro CPU=...). The default is the
// project limit. A larger quota removes the quota pauses from short rounds (RFC 0035, B1).
// With a CPU list and no CPU, there is no quota (null).
const cpuQuota = value =>
{
  if (value === null) return CPUSET === null ? databaseLimits.cpu : null;
  if (!/^\d+(\.\d+)?$/.test(value.trim()) || Number(value) < 0.1 || Number(value) > 8) throw new Error(`--cpu: "${value}" is not a number from 0.1 to 8`);
  return Number(value);
};
const CPU = cpuQuota(option('--cpu'));
const limits = { ...databaseLimits, cpu: CPU, cpuset: CPUSET, cgroupParent: CGROUP_PARENT };
// The numbers of consumers of the watcher-loop step (make bench-micro SIZES=...), in ascending
// order, without duplicates. Each is a positive integer of at most 1000. 0 alone runs only its
// crash delay.
const sizes = value =>
{
  if (value === null) return [100, 1000];
  if (value.trim() === '0') return [];
  const parts = value.split(',').map(part => part.trim());
  for (const part of parts)
  {
    if (!/^\d+$/.test(part)) throw new Error(`--sizes: "${part}" is not a number; give positive integers of at most 1000, separated by commas, or 0 alone`);
    const size = Number(part);
    if (size < 1 || size > 1000) throw new Error(`--sizes: ${size} is not from 1 to 1000; give positive integers of at most 1000, or 0 alone`);
  }
  return [...new Set(parts.map(Number))].sort((a, b) => a - b);
};
const SIZES = sizes(option('--sizes'));
// The cells of the due-drain and due-read steps (make bench-micro CELLS=...), or null for their
// default cells.
const CELLS = dueCells(option('--cells'));
// The time budget of the due-drain and due-read steps in minutes (make bench-micro BUDGET=...),
// or null for no budget. When the budget is used up, the steps stop their cells and write their
// report.
const budgetMinutes = value =>
{
  if (value === null) return null;
  if (!/^\d+$/.test(value.trim()) || Number(value) < 1) throw new Error(`--budget: "${value}" is not a positive integer of minutes`);
  return Number(value);
};
const BUDGET = budgetMinutes(option('--budget'));
// The steps, in the order they run. `--step` (make bench-micro STEP=...) runs only the named
// ones, so one comparison takes minutes, not the whole run. The pace window runs after the
// older steps, so a full run gives them the same database as before it was added. The
// registration step has a server of its own.
const STEPS = {
  'validation': 'the validator cache, the connection cache and the body check',
  'closed-check': 'the closed-connection check with a direct read of the activity and through the function of the administrator (RFC 0026, RFC 0049)',
  'group-indexes': 'the queue lifecycle with and without the group indexes (RFC 0033)',
  'live-waiting': 'the live waiting query against its earlier form (RFC 0035, A1)',
  'pace-window': 'the pace row against a count over a queue index (RFC 0035, B1)',
  'batch': 'the batch entry points against single calls, and the shared checks against the inline checks (RFC 0052)',
  'recovery-notify': 'the notification of an assignment with the attempt number against the code before it, and with the lookup of the attempt number (RFC 0057)',
  'recovery': 'the recovery modes: a publication, a confirmation and a finalization against the code before them, and the closure of a connection with 1, 10 and 100 confirmed events (RFC 0057)',
  'recovery-parts': 'the parts of the recovery modes on the hot path, each alone in the queue lifecycle: the six unconfirmed indexes and the trigger of the rare events, against the code before them (RFC 0057)',
  'idempotent': 'idempotent events: an append that is not idempotent with the check in the validation trigger, with the check in log_insert, and before the change; an idempotent hit and miss; and the lookup of the root through the projection, an index and a table (RFC 0057)',
  'watcher': 'the connection watcher: the idle scan with one read of the activity against a lookup for each consumer, at 10, 100 and 1000 consumers; the cleanup of the run log; and a whole idle run (RFC 0057)',
  'idempotent-lookup': 'the lookup of the root again, in a balanced order: a whole idempotent append through the projection, an index and a table, at 1, 15 and 100 events, hit and miss; the probe alone; and the write of the index on each append (RFC 0057, run d)',
  'watcher-idle': 'the connection watcher again, in a balanced order: the idle scan at 10 and 100 consumers, and the CPU share of the job at 1 and 2 seconds, at 100 and 1000 consumers (RFC 0057, run d)',
  'schedule-skip': 'the skip of a schedule run of an idempotent event: the lock and the read of the root before the append (review W1) against the flag of the due append, for a hit and a miss (RFC 0057, review W2)',
  'watcher-lock': 'a whole idle run of the connection watcher with the blocks that release its session lock after an error, against the run before them (RFC 0057, review W2)',
  'watcher-xact': 'An idle round of the looping connection watcher: a transaction lock, taken again after each COMMIT, against a session lock with an unlock before each COMMIT. It measures the lock work alone and a whole idle round with a sleep of zero (RFC 0057, review L2)',
  'watcher-loop': 'the connection watcher as a loop that the job starts each minute, against the job of one run for each round: the CPU share at 1 and 2 seconds, at 100 and 1000 consumers, and the delay after a crash at 1 second (RFC 0057, run e)',
  'watcher-setting': 'an idle round of the connection watcher that reads its interval from the settings, against the interval as a constant (RFC 0058)',
  'setting-read': 'a setting on the hot path: one append and a batch of 100 with the body limit as a constant, from a lookup of system_settings, from a session cache with a version check, and from current_setting (RFC 0058)',
  'setting-cache': 'the caches of a session: the read alone with a version check in each call, a check each second, and no check, and whether each one sees a change of another session in its next call (RFC 0058)',
  'job-interval': 'the interval of a pg_cron job: the CPU share of a job that cron.alter_job sets to 10 seconds, against a fixed 1 second job that skips its runs until 10 seconds have passed (RFC 0058)',
  'setting-retry': 'the pause of the write retry after a conflict: the handler with the pause as a constant against a lookup of the setting (RFC 0058)',
  'registration': 'one contract and one subscription registered at 100, 10,000 and 100,000 (RFC 0038, audit B3)',
  'roots': 'the variants of the roots projection: the write cost of each append, the reads at 1 and 10 million events, and the wait that a new partition causes (RFC 0055)',
  'aggregates': 'variant E of the roots projection as built: the trigger cost of each append, alone and in a batch, and the reads at 1 and 10 million events (RFC 0055)',
  'attempt-checkpoint': 'the attempt checkpoint of option E2: a queue item with an appended checkpoint event and with a projected one, against no checkpoint and against one confirmation, and the cost of the projection trigger for items with no checkpoint (RFC 0057, question 5)',
  'dead-letter-sort': 'the read of the dead letters by each sort column, for the open and the handled list, at 1 and 10 million events (RFC 0053)',
  'due-drain': 'the drain of a due backlog after downtime: the step alone, with the pacer paused, for D due rows and k free consumers (RFC 0035). Only when STEP names it',
  'due-drain-pacer': 'the drain of a due backlog by the pacer job, with a consumer session (RFC 0035). Only when STEP names it',
  'due-read': 'the due read of the step before RFC 0062 (old) against the read in the order of the due times (new), in the drain of part A of due-drain, with limits 1 to 13 (RFC 0062). Only when STEP names it',
  'due-read-vacuum': 'due-read with autovacuum on for consumer_queues, to show if it removes the cost of the assigned index entries (RFC 0062, diagnostic). Only when STEP names it',
  'event-id': 'the sequential event ID: uuidv7 () against nextval () with a cache of 1 and of 32, in 1 and in 8 sessions, and one append into copies of the log, the projection aggregates and the queues with a UUID key, a BIGINT key with the time of the clock or of the transaction, a BIGINT key with a UUID too, and a NUMERIC key with integers or with fractional positions (RFC 0056)',
  'event-id-reads': 'the reads of the sequential event ID: the timelines, the roots pages and three statistics reads with a UUID key, and with a BIGINT key through a BRIN index on the time or a search on the number, with a NUMERIC key with integers or with fractional positions, and the sizes of the tables and indexes, at 1 and 10 million events (RFC 0056)',
};
// The drain steps take hours, so a run without STEP leaves them out.
const onDemand = ['due-drain', 'due-drain-pacer', 'due-read', 'due-read-vacuum'];
const requested = option('--step') === null ? Object.keys(STEPS).filter(name => !onDemand.includes(name)) : option('--step').split(',').map(name => name.trim());
const unknown = requested.filter(name => !Object.hasOwn(STEPS, name));
if (requested.includes('due-read') && requested.includes('due-read-vacuum')) throw new Error('microbench: STEP due-read and due-read-vacuum cannot run together');
if (unknown.length || !requested.length)
{
  console.error(`MICROBENCHMARK FAIL: unknown step "${unknown.join('", "')}". Valid steps:\n${Object.entries(STEPS).map(([name, text]) => `  ${name}: ${text}`).join('\n')}`);
  process.exit(1);
}
const selected = new Set(requested);
// The log sizes of the dead-letter-sort step, in millions of events (SIZES=...): integers from
// 1 to 10, in ascending order. A larger size adds newer events to the smaller one.
const deadLetterSizes = value =>
{
  if (value === null) return [1, 10];
  const parts = value.split(',').map(part => part.trim());
  for (const part of parts)
  {
    if (!/^\d+$/.test(part) || Number(part) < 1 || Number(part) > 10) throw new Error(`--sizes: "${part}" is not a size of the dead-letter-sort step; give integers from 1 to 10 (millions of events), separated by commas`);
  }
  return [...new Set(parts.map(Number))].sort((a, b) => a - b);
};
const DEAD_LETTER_SIZES = selected.has('dead-letter-sort') ? deadLetterSizes(option('--sizes')) : [];
// The log sizes of the event-id-reads step, in millions of events (SIZES=...): 1, 10 or both.
const EVENT_ID_READ_SIZES = selected.has('event-id-reads') ? deadLetterSizes(option('--sizes')) : [];
if (EVENT_ID_READ_SIZES.some(size => size !== 1 && size !== 10)) throw new Error('--sizes: the event-id-reads step takes the sizes 1 and 10 (millions of events)');

// The validator cache against find_function on every call, through the real validation
// procedure, and the lookup alone: Map.get against find_function.
const measure = `
const aggregate = 'qa-micro', event = 'created', version = '1.0';
const [{ name }] = plv8.execute('SELECT contract_validator_name ($1, $2, $3) AS name', [aggregate, event, version]);
const functionName = 'contract_validator_functions.' + plv8.quote_ident(name) + '(jsonb)';
// The cache key of contract_validate (sql/5-procedure.sql): keep the two in step. It is
// built once, so the timed steps do not build it.
const key = [aggregate, event, version].join('\u001f');
const body = { order_id: 1, customer: 'qa', padding: 'x'.repeat(100) };
const validate = plv8.prepare('CALL contract_validate ($1, $2, $3, $4)', ['text', 'text', 'text', 'jsonb']);
// plv8 has no high-resolution timer, so the clock comes from the database, once for each round.
const clock = plv8.prepare("SELECT (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp ()) * 1000000)::BIGINT AS at", []);
const microseconds = () => Number(clock.execute([])[0].at);
function time(count, step)
{
  const start = microseconds();
  for (let i = 0; i < count; i++) step();
  return (microseconds() - start) / count;
}
validate.execute([aggregate, event, version, body]);
const cached = () => validate.execute([aggregate, event, version, body]);
const uncached = () =>
{
  globalThis.cachedSchemaValidators.delete(key);
  validate.execute([aggregate, event, version, body]);
};
const map = globalThis.cachedSchemaValidators;
const fromMap = () => map.get(key);
const fromCatalog = () => plv8.find_function(functionName);
// The connection cache against a lookup of the connection on every call (ADR B05): the
// identification alone, and whole appends. The connection was registered and committed
// before this call, so the identification caches it.
const identify = plv8.prepare('CALL connections_identify (NULL)', []);
const append = plv8.prepare("CALL log_insert ('qa-micro', '1', 'created', '1.0', $1)", ['jsonb']);
// The body limit check of the entry points (RFC 0034) against the same append without it.
// Each prepare comes before the first call of connections_identify: a plv8.prepare after it
// stops the server process with signal 11 or 7 (RFC 0059, 2026-12-11).
const check = plv8.prepare("CALL event_body_check ('qa-micro', $1)", ['jsonb']);
identify.execute([]);
const identifyCached = () => identify.execute([]);
const identifyLookedUp = () =>
{
  delete globalThis.cachedConnectionId;
  identify.execute([]);
};
const appendCached = () => append.execute([body]);
const appendLookedUp = () =>
{
  delete globalThis.cachedConnectionId;
  append.execute([body]);
};
const appendChecked = () =>
{
  check.execute([body]);
  append.execute([body]);
};
const result = { validation: { cache: [], find_function: [] }, lookup: { map: [], find_function: [] },
  connection: { cache: [], lookup: [] }, connection_append: { cache: [], lookup: [] }, body_check: { append: [], checked: [] } };
// A cold start happens once in each session, so it is not measured: the first rounds let V8
// optimize every step, and their times are dropped.
const WARMUP = 5;
for (let round = 0; round < WARMUP + ROUNDS; round++)
{
  // The order alternates, so neither design always runs first.
  const pairs = [[result.validation, 'cache', cached, 200], [result.validation, 'find_function', uncached, 200], [result.lookup, 'map', fromMap, 20000], [result.lookup, 'find_function', fromCatalog, 2000],
    [result.connection, 'cache', identifyCached, 2000], [result.connection, 'lookup', identifyLookedUp, 2000], [result.connection_append, 'cache', appendCached, 100], [result.connection_append, 'lookup', appendLookedUp, 100],
    [result.body_check, 'append', appendCached, 100], [result.body_check, 'checked', appendChecked, 100]];
  for (const [target, key, step, count] of round % 2 ? [pairs[1], pairs[0], pairs[3], pairs[2], pairs[5], pairs[4], pairs[7], pairs[6], pairs[9], pairs[8]] : pairs)
  {
    const microsecondsEach = time(count, step);
    if (round >= WARMUP) target[key].push(microsecondsEach);
  }
}
return result;
`;

// The closed-connection check (RFC 0026): a direct read of the activity (a) against a read
// through the function of the setup administrator (b, RFC 0049). Alone, and in a publication with its
// confirmation, where 0 is no check. A setting picks the design that the assignment calls.
// Each batch is its own transaction: a confirmation leaves a dead index entry for unconfirmed
// work, and only a later transaction can skip it, as in production.
const closed = `
const clock = plv8.prepare("SELECT (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp ()) * 1000000)::BIGINT AS at", []);
const microseconds = () => Number(clock.execute([])[0].at);
let step;
if (design === 'alone_a' || design === 'alone_b')
{
  const release = plv8.prepare(design === 'alone_a' ? 'SELECT qa_release_a ($1)' : 'SELECT qa_release_b ($1)', ['text']);
  step = () => release.execute([group_name]);
}
else
{
  plv8.execute("SELECT pg_catalog.set_config('qa.release', $1, TRUE)", [design]);
  const publish = plv8.prepare("CALL log_insert_and_queue ($1, '1', 'created', '1.0', '{}'::JSONB, NULL)", ['text']);
  const owner = plv8.prepare('SELECT consumer_id FROM consumer_queues WHERE consumer_group_name = $1 AND event_id = $2', ['text', 'uuid']);
  const confirm = plv8.prepare('CALL consumers_confirm ($1, $2, $3)', ['text', 'uuid', 'uuid']);
  step = () =>
  {
    const [{ event_id: published }] = publish.execute([group_name]);
    confirm.execute([group_name, owner.execute([group_name, published])[0].consumer_id, published]);
  };
}
const start = microseconds();
for (let i = 0; i < count; i++) step();
return (microseconds() - start) / count;
`;

// The group indexes of the lineage (RFC 0033). The step drops them first, and then creates
// them for each design that has them.
const groupIndexes = [
  ['consumer_queues_ongoing_group', 'consumer_assigned_queued_event', 'consumer_confirmed_queued_event IS NOT NULL AND consumer_finalized_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL'],
  ['consumer_queues_unconfirmed_group', 'consumer_assigned_queued_event', 'consumer_id IS NOT NULL AND consumer_confirmed_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL'],
  ['consumer_queues_dead_letters_group', 'consumer_dead_lettered_queued_event', 'consumer_dead_lettered_queued_event IS NOT NULL'],
].map(([name, time, state]) => ({ name, create: `CREATE INDEX ${name} ON consumer_queues (consumer_group_name, ${time}, event_id) WHERE ${state};` }));
// The aggregate-and-group indexes of the lineage, one for each list (RFC 0033).
const aggregateGroupIndexes = [
  ['consumer_queues_ongoing_aggregate_group', 'consumer_assigned_queued_event, ', 'consumer_confirmed_queued_event IS NOT NULL AND consumer_finalized_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL'],
  ['consumer_queues_unconfirmed_aggregate_group', 'consumer_assigned_queued_event, ', 'consumer_id IS NOT NULL AND consumer_confirmed_queued_event IS NULL AND consumer_dead_lettered_queued_event IS NULL'],
  ['consumer_queues_unassigned_aggregate_group', '', 'consumer_id IS NULL AND consumer_expired_queued_event IS NULL'],
  ['consumer_queues_dead_letters_aggregate_group', 'consumer_dead_lettered_queued_event, ', 'consumer_dead_lettered_queued_event IS NOT NULL'],
].map(([name, time, state]) => ({ name, create: `CREATE INDEX ${name} ON consumer_queues (aggregate, consumer_group_name, ${time}event_id) WHERE ${state};` }));

// The group indexes of RFC 0033: each row is assigned, confirmed, and then finalized or
// dead-lettered. Each transition that enters a list adds an entry to its group index. The
// indexes are the only difference, so the designs are the same function, with the indexes
// created or dropped between the rounds.
const lifecycle = `
const clock = plv8.prepare("SELECT (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp ()) * 1000000)::BIGINT AS at", []);
const microseconds = () => Number(clock.execute([])[0].at);
const publish = plv8.prepare("CALL log_insert_and_queue ($1, '1', 'created', '1.0', '{}'::JSONB, NULL)", ['text']);
const confirm = plv8.prepare('CALL consumers_confirm ($1, $2, $3)', ['text', 'uuid', 'uuid']);
const end = plv8.prepare("CALL log_insert ('system consumer coordination', $2::TEXT, $1, '1.0', jsonb_build_object('consumer_group_name', $2::TEXT, 'consumer_id', $3::TEXT, 'event_id', $4::TEXT), NULL, $3::UUID)", ['text', 'text', 'uuid', 'uuid']);
const start = microseconds();
for (let i = 0; i < count; i++)
{
  const [{ event_id: published }] = publish.execute([group_name]);
  confirm.execute([group_name, consumer, published]);
  end.execute([ending, group_name, consumer, published]);
}
return (microseconds() - start) / count;
`;

// The pace window of a paced group (RFC 0035, audit finding B1). `row` is the lineage design:
// the pace row keeps the last `events` assignment times, the check updates the row and counts
// the times in the window, and the projection appends the new time. The count designs keep no
// times: the check updates the row only for the lock against an old snapshot (ADR C02), and
// counts the group's queue rows assigned in the window. `count_index` has a new index for the
// count, `count_skip` only the existing `consumer_queues_last_assigned` (group, consumer,
// time), which needs a skip scan over the group's consumer IDs. `control` is `row` again, on
// its own group. Every design inserts the same assigned queue row. Each operation is one
// transaction, as in production, so the pace row's dead versions can be pruned. The clock is
// synthetic: one assignment every `seconds / events`, so the window always holds `events`
// times, as in a group that assigns at its pace, and every design returns the same allowance.
// The CPU quota pauses of the container (cgroup v2 cpu.stat) are read before and after the
// timed span, so a slow round can be tied to a pause (RFC 0035, B1, 2026-12-11).
const paceProcedure = `CREATE PROCEDURE qa_micro_pace (design TEXT, group_name TEXT, consumer UUID, base TIMESTAMPTZ, spacing_us BIGINT, first_step INTEGER, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL, INOUT allowance BIGINT DEFAULT NULL, INOUT throttled_periods BIGINT DEFAULT NULL, INOUT throttled_us BIGINT DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  clock TIMESTAMPTZ;
  started TIMESTAMPTZ;
  window_events INTEGER;
  window_seconds INTEGER;
  stat_before TEXT := pg_catalog.pg_read_file('/sys/fs/cgroup/cpu.stat', TRUE);
  stat_after TEXT;
BEGIN
  started := pg_catalog.clock_timestamp();
  FOR step IN first_step .. first_step + operations - 1 LOOP
    clock := base + INTERVAL '1 microsecond' * (spacing_us * step);
    IF design IN ('row', 'control') THEN
      UPDATE
        consumer_group_paces AS paced
      SET
        pace_assigned = paced.pace_assigned
      WHERE
        paced.consumer_group_name = group_name
      RETURNING
        paced.pace_events -
        (
          SELECT
            COUNT(*)
          FROM
            pg_catalog.unnest(paced.pace_assigned) AS stored (assigned_at)
          WHERE
            stored.assigned_at > clock - pg_catalog.make_interval(secs => paced.pace_seconds) - INTERVAL '1 millisecond'
        ) INTO allowance;
    ELSE
      UPDATE
        consumer_group_paces AS paced
      SET
        pace_events = paced.pace_events
      WHERE
        paced.consumer_group_name = group_name
      RETURNING
        paced.pace_events,
        paced.pace_seconds INTO window_events, window_seconds;
      SELECT
        window_events - COUNT(*) INTO allowance
      FROM
        consumer_queues AS q
      WHERE
        q.consumer_group_name = group_name
        AND q.consumer_assigned_queued_event > clock - pg_catalog.make_interval(secs => window_seconds) - INTERVAL '1 millisecond';
    END IF;
    INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event)
      VALUES (group_name, pg_catalog.uuidv7 (), group_name, consumer, clock);
    IF design IN ('row', 'control') THEN
      UPDATE
        consumer_group_paces AS paced
      SET
        pace_assigned = (paced.pace_assigned || clock)[GREATEST (1, pg_catalog.cardinality(paced.pace_assigned) + 2 - paced.pace_events) :]
      WHERE
        paced.consumer_group_name = group_name;
    END IF;
    COMMIT;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  stat_after := pg_catalog.pg_read_file('/sys/fs/cgroup/cpu.stat', TRUE);
  throttled_periods := (pg_catalog.regexp_match(stat_after, 'nr_throttled (\\d+)'))[1]::BIGINT - (pg_catalog.regexp_match(stat_before, 'nr_throttled (\\d+)'))[1]::BIGINT;
  throttled_us := (pg_catalog.regexp_match(stat_after, 'throttled_usec (\\d+)'))[1]::BIGINT - (pg_catalog.regexp_match(stat_before, 'throttled_usec (\\d+)'))[1]::BIGINT;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_pace FROM PUBLIC;`;
// Sizes (RFC 0035): a pace of 10 and 100 each second, near the capacity workload's 10 and 50,
// and 1000, the largest pace. At 1000 the row's array is about 8 kB, stored out of line, and
// the count reads 1000 index entries: the worst case of both designs. Each group has a
// finalized history of 20,000 rows from 1,000 consumer IDs: a consumer ID is a connection ID,
// so a long-lived group has seen many, and the skip scan visits each one.
const paceSizes = [10, 100, 1000];
const paceDesigns = ['row', 'control', 'count_index', 'count_skip'];
const paceBase = '2026-01-01T00:00:00Z';
const paceSeconds = 1;
const paceOperations = 1000;
const paceIndex = { name: 'consumer_queues_qa_pace_window', create: 'CREATE INDEX consumer_queues_qa_pace_window ON consumer_queues (consumer_group_name, consumer_assigned_queued_event) WHERE consumer_assigned_queued_event IS NOT NULL;' };
// The pace row, the finalized history and a full window, inserted without triggers, so the
// seed does not depend on the projections.
const paceSeed = `WITH paced AS
(
  INSERT INTO consumer_group_paces (consumer_group_name, pace_events, pace_seconds, pace_assigned)
  SELECT
    $1::TEXT,
    $2::INTEGER,
    $7::INTEGER,
    CASE WHEN $3::BOOLEAN THEN
      ARRAY
      (
        SELECT
          $4::TIMESTAMPTZ + INTERVAL '1 microsecond' * ($5::BIGINT * k)
        FROM
          pg_catalog.generate_series(1 - $2::INTEGER, 0) AS k
        ORDER BY
          k
      )
    ELSE
      '{}'::TIMESTAMPTZ[]
    END
),
history AS
(
  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event)
  SELECT
    $1::TEXT,
    pg_catalog.uuidv7 (),
    $1::TEXT,
    pg_catalog.md5((n % 1000)::TEXT)::UUID,
    $4::TIMESTAMPTZ - INTERVAL '2 days' + INTERVAL '1 millisecond' * n,
    $4::TIMESTAMPTZ - INTERVAL '2 days' + INTERVAL '1 millisecond' * n,
    $4::TIMESTAMPTZ - INTERVAL '2 days' + INTERVAL '1 millisecond' * n
  FROM
    pg_catalog.generate_series(1, 20000) AS n
)
INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event)
SELECT
  $1::TEXT,
  pg_catalog.uuidv7 (),
  $1::TEXT,
  $6::UUID,
  $4::TIMESTAMPTZ + INTERVAL '1 microsecond' * ($5::BIGINT * k)
FROM
  pg_catalog.generate_series(1 - $2::INTEGER, 0) AS k;`;
const paceCount = `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
SELECT
  COUNT(*)
FROM
  consumer_queues AS q
WHERE
  q.consumer_group_name = $1
  AND q.consumer_assigned_queued_event > $2::TIMESTAMPTZ - pg_catalog.make_interval(secs => $3::INTEGER) - INTERVAL '1 millisecond';`;

// Registration (RFC 0038, audit B3). A new subscription is matched against every contract, and
// a new contract against every subscription (ADR E01), so both costs grow with the other side.
// Each size is its own database, because the match reads the whole table. The reference is
// the smallest size, the control is a second database of that size, seeded the same way.
const registrationDesigns = [['size_100', 100], ['control', 100], ['size_10000', 10000], ['size_100000', 100000]];
// A contract of a usual size: the seed's contracts have it too, so a scan of the contracts
// reads as many pages as in production, and the new contract compiles a real validator.
const registrationSchema = { type: 'object', required: ['order_id', 'customer'], additionalProperties: false,
  properties: { order_id: { type: 'integer' }, customer: { type: 'string', minLength: 1 }, amount: { type: 'number', minimum: 0 },
    currency: { type: 'string', pattern: '^[A-Z]{3}$' },
    lines: { type: 'array', items: { type: 'object', required: ['sku', 'quantity'], properties: { sku: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } } } } } };
// The two registrations, as a writer calls the entry point. The contract is a new event of an
// existing aggregate: the aggregate's wildcard and its area's wildcard match it, 2 routes at
// every size. The subscription is a new group with exact patterns for an event that no group
// has yet: 1 route at every size. So the routes written do not grow, only the match does.
const registrationKinds = {
  contract: { aggregate: 'system contract', root: null, event: 'contract registered', body: { aggregate: 'area-0 topic-0', event: 'event-new', schema: registrationSchema },
    routes: "SELECT\n  COUNT(*) AS routes\nFROM\n  consumer_group_routes\nWHERE\n  aggregate = 'area-0 topic-0'\n  AND event = 'event-new';", expected: 2 },
  subscription: { aggregate: 'system consumer coordination', root: 'group-new', event: 'consumer group subscription registered',
    body: { consumer_group_name: 'group-new', aggregate: 'area-0 topic-0', event: 'event-9', version: '1.*' },
    routes: "SELECT\n  COUNT(*) AS routes\nFROM\n  consumer_group_routes\nWHERE\n  consumer_group_name = 'group-new';", expected: 1 },
};
// Each operation is one transaction of the entry point, rolled back, so every operation sees
// the same seed, the same version allocation and the same validator name. The commit is the
// same at every size, so it is left out.
const registrationProcedure = `CREATE PROCEDURE qa_micro_registration (aggregate TEXT, root TEXT, registered_name TEXT, body JSONB, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ := pg_catalog.clock_timestamp();
  registered UUID;
BEGIN
  FOR step IN 1 .. operations LOOP
    CALL log_insert_with_retry (aggregate, root, registered_name, '1.0', body, registered);
    ROLLBACK;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_registration FROM PUBLIC;`;
// The seed, for n contracts and n subscriptions (n a multiple of 100). Contract i has aggregate
// `area-<i/100> topic-<i/10 mod 10>` and event `event-<i mod 10>`, version 1.0: 10 events in
// each aggregate, 10 aggregates in each area. Each contract has one subscription:
// - 90 %, exact: the aggregate, the event and `1.*`, so later minor versions reach it too
//   (RFC 0039). Most consumers handle named events of one aggregate. 1 route each.
// - 9 %, an aggregate's wildcard: the aggregate, `*`, `*`, such as a projection of one aggregate.
//   10 routes each.
// - 1 %, an area's wildcard: `area-<a>.*`, `*`, `*`, such as an audit of one area. 100 routes
//   each.
// So there are 2.8 n routes. Triggers are skipped, so the seed takes seconds, not one match
// for each row. The routes are written from the generator, and checked against the real
// match after the seed: all of them at 100, samples at the larger sizes. The stored events,
// the allocated versions and the change row exist as the projections write them. The seeded
// contracts have no validator functions: no registration reads them.
const registrationSeed = n => [
  `CREATE TEMPORARY TABLE seed_contracts AS
SELECT
  i,
  i / 100 AS area,
  i / 10 % 10 AS topic,
  i % 10 AS event_index,
  'area-' || i / 100 || ' topic-' || i / 10 % 10 AS aggregate,
  'event-' || i % 10 AS event
FROM
  pg_catalog.generate_series(0, ${n - 1}) AS i;`,
  `CREATE TEMPORARY TABLE seed_subscriptions AS
SELECT
  i,
  area,
  topic,
  event_index,
  kind,
  CASE kind
  WHEN 'exact' THEN
    'exact-' || i
  WHEN 'topic' THEN
    'topic-' || area || '-' || topic
  ELSE
    'area-' || area
  END AS consumer_group_name,
  CASE WHEN kind = 'area' THEN
    'area-' || area || '.*'
  ELSE
    'area-' || area || ' topic-' || topic
  END AS aggregate,
  CASE WHEN kind = 'exact' THEN
    'event-' || event_index
  ELSE
    '*'
  END AS event,
  CASE WHEN kind = 'exact' THEN
    '1.*'
  ELSE
    '*'
  END AS version
FROM (
  SELECT
    i,
    i / 100 AS area,
    i / 10 % 10 AS topic,
    i % 10 AS event_index,
    CASE WHEN i % 10 < 9 THEN
      'exact'
    WHEN i / 10 % 10 < 9 THEN
      'topic'
    ELSE
      'area'
    END AS kind
  FROM
    pg_catalog.generate_series(0, ${n - 1}) AS i) AS s;`,
  "SET session_replication_role = REPLICA;",
  ["INSERT INTO contract (aggregate, event, version, schema, format)\nSELECT\n  aggregate,\n  event,\n  '1.0',\n  $1::JSONB,\n  'json-schema'\nFROM\n  seed_contracts;", [registrationSchema]],
  ["INSERT INTO log (aggregate, root, event, version, event_body)\nSELECT\n  'system contract',\n  aggregate || '.' || event || '.1.0',\n  'contract registered',\n  '1.0',\n  pg_catalog.jsonb_build_object('aggregate', aggregate, 'event', event, 'version', '1.0', 'schema', $1::JSONB, 'format', 'json-schema')\nFROM\n  seed_contracts\nORDER BY\n  i;", [registrationSchema]],
  "INSERT INTO consumer_groups (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\nSELECT\n  consumer_group_name,\n  consumer_group_pattern_normalize (aggregate),\n  consumer_group_pattern_normalize (event),\n  consumer_group_pattern_normalize (version)\nFROM\n  seed_subscriptions;",
  "INSERT INTO log (aggregate, root, event, version, event_body)\nSELECT\n  'system consumer coordination',\n  consumer_group_name,\n  'consumer group subscription registered',\n  '1.0',\n  pg_catalog.jsonb_build_object('consumer_group_name', consumer_group_name, 'aggregate', aggregate, 'event', event, 'version', version)\nFROM\n  seed_subscriptions\nORDER BY\n  i;",
  "INSERT INTO consumer_group_routes (aggregate, event, version, consumer_group_name, aggregate_pattern, event_pattern, version_pattern)\nSELECT\n  c.aggregate,\n  c.event,\n  '1.0',\n  s.consumer_group_name,\n  consumer_group_pattern_normalize (s.aggregate),\n  consumer_group_pattern_normalize (s.event),\n  consumer_group_pattern_normalize (s.version)\nFROM\n  seed_contracts AS c\n  JOIN seed_subscriptions AS s ON s.area = c.area\nWHERE\n  s.kind = 'area'\n  OR (s.topic = c.topic\n    AND (s.kind = 'topic'\n      OR s.event_index = c.event_index));",
  [`INSERT INTO consumer_group_routes_changes AS changes (routes_row, routes_change_count)\n  VALUES (TRUE, $1)\nON CONFLICT (routes_row)\n  DO UPDATE SET\n    routes_change_count = changes.routes_change_count + EXCLUDED.routes_change_count;`, [2 * n]],
  // project_aggregates is a trigger too. The rows of the seeded events go to the partitions of
  // the system aggregates, so these partitions are as large as in production (RFC 0055).
  "INSERT INTO aggregates (aggregate, root, event_id)\nSELECT\n  l.aggregate,\n  l.root,\n  l.event_id\nFROM\n  log AS l\nWHERE\n  l.aggregate IN ('system contract', 'system consumer coordination')\n  AND NOT EXISTS\n  (\n    SELECT\n    FROM\n      aggregates AS a\n    WHERE\n      a.aggregate = l.aggregate\n      AND a.root = l.root\n      AND a.event_id = l.event_id\n  )\nORDER BY\n  l.event_id;",
  "RESET session_replication_role;",
  // The measured contract registration adds an event to the seeded aggregate 'area-0 topic-0'.
  // In production, the first contract of that aggregate created its partition, so the
  // measured registration only finds it. The other seeded aggregates get no partition: no
  // step writes to them, and 10,000 partitions would make the seed slow.
  aggregatePartitions(['area-0 topic-0']),
  "DROP TABLE seed_contracts, seed_subscriptions;",
  ...['contract', 'log', 'aggregates', 'consumer_groups', 'consumer_group_routes', 'consumer_group_routes_changes'].map(table => `VACUUM ANALYZE ${table};`),
];
// The routes that the real match gives, against the stored ones, for the contracts or the
// subscriptions that `filter` selects: the same predicate as the two route triggers.
const registrationCheck = (filter) => `WITH matched AS
(
  SELECT
    contracts.aggregate,
    contracts.event,
    contracts.version,
    subscriptions.consumer_group_name,
    subscriptions.aggregate_pattern,
    subscriptions.event_pattern,
    subscriptions.version_pattern
  FROM
    contract AS contracts
    CROSS JOIN consumer_groups AS subscriptions
  WHERE
    NOT aggregate_is_system (contracts.aggregate)
    AND event_path (contracts.aggregate) ~ subscriptions.aggregate_lquery
    AND event_path (contracts.event) ~ subscriptions.event_lquery
    AND contracts.version::ltree ~ subscriptions.version_lquery
    AND ${filter('contracts', 'subscriptions')}
),
stored AS
(
  SELECT
    aggregate,
    event,
    version,
    consumer_group_name,
    aggregate_pattern,
    event_pattern,
    version_pattern
  FROM
    consumer_group_routes AS routes
  WHERE
    ${filter('routes', 'routes')}
)
SELECT
  (SELECT COUNT(*) FROM (TABLE matched EXCEPT ALL TABLE stored) AS missing) + (SELECT COUNT(*) FROM (TABLE stored EXCEPT ALL TABLE matched) AS extra) AS differences,
  (SELECT COUNT(*) FROM stored) AS routes;`;
// The two matches as the triggers run them, for the plans: a scan of all subscriptions for
// the new contract, and of all contracts for the new subscription.
const registrationPlans = {
  contract: "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)\nSELECT\n  COUNT(*)\nFROM\n  consumer_groups AS subscriptions\nWHERE\n  event_path ('area-0 topic-0') ~ subscriptions.aggregate_lquery\n  AND event_path ('event-new') ~ subscriptions.event_lquery\n  AND '1.0'::ltree ~ subscriptions.version_lquery;",
  subscription: "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)\nSELECT\n  COUNT(*)\nFROM\n  contract AS contracts\nWHERE\n  NOT aggregate_is_system (contracts.aggregate)\n  AND event_path (contracts.aggregate) ~ 'area-0.topic-0'::lquery\n  AND event_path (contracts.event) ~ 'event-9'::lquery\n  AND contracts.version::ltree ~ '1.*'::lquery;",
};
// A round of each design lasts about this long, so one pause of the CPU quota does not decide
// its time. The count of operations is set from the first warm-up round, for each size.
const registrationRoundUs = 500000;

// The indexes, the buffers, the rows removed and the heap fetches of a plan, for the report.
function planSummary(plan)
{
  const indexes = new Set();
  let removed = 0, fetches = 0;
  (function visit(node)
  {
    if (node['Index Name']) indexes.add(node['Index Name']);
    removed += (node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Index Recheck'] ?? 0);
    fetches += node['Heap Fetches'] ?? 0;
    for (const child of node.Plans ?? []) visit(child);
  })(plan.Plan);
  return { indexes: [...indexes], shared_buffers: plan.Plan['Shared Hit Blocks'] + plan.Plan['Shared Read Blocks'], rows_removed: removed,
    heap_fetches: fetches, execution_ms: plan['Execution Time'] };
}

// One pause from other processes dominates a round of about a millisecond, so the middle
// half of the rounds is reported, not the extremes.
const at = (values, fraction) => [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];

function summary(rounds)
{
  const [a, b] = Object.keys(rounds);
  const ratios = rounds[a].map((value, round) => rounds[b][round] / value);
  return { [`${a}_median_us`]: at(rounds[a], 0.5), [`${b}_median_us`]: at(rounds[b], 0.5),
    [`${b}_over_${a}_median`]: at(ratios, 0.5), [`${b}_over_${a}_p25`]: at(ratios, 0.25), [`${b}_over_${a}_p75`]: at(ratios, 0.75) };
}

// Each design against the first, the reference, round by round.
function summaries(rounds)
{
  const [reference, ...others] = Object.keys(rounds);
  const report = { [`${reference}_median_us`]: at(rounds[reference], 0.5) };
  for (const other of others)
  {
    const ratios = rounds[reference].map((value, round) => rounds[other][round] / value);
    Object.assign(report, { [`${other}_median_us`]: at(rounds[other], 0.5), [`${other}_over_${reference}_median`]: at(ratios, 0.5),
      [`${other}_over_${reference}_p25`]: at(ratios, 0.25), [`${other}_over_${reference}_p75`]: at(ratios, 0.75) });
  }
  return report;
}

// The registration step runs in a server of its own, with the same limits. Each design is a
// copy of one base database. pg_cron's launcher keeps a connection to its database, which
// blocks a copy, and the setting on the command line would win over ALTER SYSTEM. So, as in
// qa/capacity.js, pg_cron is set to the base with ALTER SYSTEM while the base is built, and
// then to the postgres database, where it has no jobs. Each move restarts the server.
async function registrationStep()
{
  let server, admin;
  const clients = {};
  const uri = database =>
  {
    const address = new URL(server.getConnectionUri());
    address.pathname = `/${database}`;
    return address.toString();
  };
  const connectAdmin = async () =>
  {
    admin = new pg.Client({ connectionString: uri('postgres'), statement_timeout: 600_000 });
    await admin.connect();
  };
  const cronDatabase = async name =>
  {
    await admin.query(`ALTER SYSTEM SET cron.database_name = '${name}';`);
    await admin.end();
    admin = null;
    await server.restart();
    await connectAdmin();
  };
  try
  {
    server = await databaseContainer('eventlog-qa-postgres:local', limits, { database: 'registration_base', username: 'micro_admin', password: 'qa-only' })
      .withLabels({ 'eventlog.qa.run': process.env.QA_RUN_ID ?? 'micro' })
      .withStartupTimeout(120000)
      .withCommand(['postgres', ...maxConnections ? ['-c', `max_connections=${maxConnections}`] : []])
      .withCopyDirectoriesToContainer([{ source: resolve('build/init'), target: '/qa/init' }, { source: resolve('migrations'), target: '/qa/migrations' }]).start();
    await verifyDatabaseContainer(server.getId(), limits);
    await connectAdmin();
    await cronDatabase('registration_base');
    for (const [directory, target] of [['build/init', 'init'], ['migrations', 'migrations']])
    {
      for (const file of sqlFiles(directory))
      {
        const result = await server.exec(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'micro_admin', '-d', 'registration_base', '-f', `/qa/${target}/${file.slice(directory.length + 1)}`]);
        if (result.exitCode) throw new Error(`${file}: initialization failed\n${result.output}`);
      }
    }
    const base = new pg.Client({ connectionString: uri('registration_base') });
    await base.connect();
    try
    {
      // The step copies the predicate of the two route triggers for its checks and plans.
      const contractMatch = (await base.query("SELECT\n  pg_catalog.pg_get_functiondef('consumer_group_routes_add_contract()'::REGPROCEDURE) AS definition;")).rows[0].definition;
      const subscriptionMatch = (await base.query("SELECT\n  pg_catalog.pg_get_functiondef('consumer_group_routes_add_subscription()'::REGPROCEDURE) AS definition;")).rows[0].definition;
      if (!contractMatch.includes('aggregate_path ~ subscriptions.aggregate_lquery') || !subscriptionMatch.includes('event_path (contracts.aggregate) ~ aggregates')) throw new Error('the route triggers changed: update the registration step');
      await base.query(registrationProcedure);
    }
    finally
    {
      await base.end();
    }
    await cronDatabase('postgres');
    for (const [design] of registrationDesigns) await admin.query(`CREATE DATABASE registration_${design} TEMPLATE registration_base STRATEGY FILE_COPY;`);
    const seeds = {};
    for (const [design, size] of registrationDesigns)
    {
      const client = clients[design] = new pg.Client({ connectionString: uri(`registration_${design}`), statement_timeout: 600_000 });
      await client.connect();
      const before = Number((await client.query("SELECT\n  COUNT(*) AS routes\nFROM\n  consumer_group_routes;")).rows[0].routes);
      const seedStarted = performance.now();
      for (const statement of registrationSeed(size))
      {
        if (Array.isArray(statement)) await client.query(statement[0], statement[1]);
        else await client.query(statement);
      }
      const seedSeconds = (performance.now() - seedStarted) / 1000;
      const routes = Number((await client.query("SELECT\n  COUNT(*) AS routes\nFROM\n  consumer_group_routes;")).rows[0].routes) - before;
      if (routes !== 2.8 * size) throw new Error(`registration: ${design} has ${routes} seeded routes, not ${2.8 * size}`);
      // The real match against the stored routes: every route at 100; at the larger sizes the
      // first, a middle and the last contract, and one subscription of each kind.
      const contract = i => `('area-${Math.floor(i / 100)} topic-${Math.floor(i / 10) % 10}', 'event-${i % 10}')`;
      const checks = size === 100 ? { all: () => 'TRUE' } : {
        contracts: c => `(${c}.aggregate, ${c}.event) IN (${[0, size / 2 + 37, size - 1].map(contract).join(', ')})`,
        subscriptions: (c, s) => `${s}.consumer_group_name IN ('exact-0', 'topic-${size / 200}-3', 'area-${size / 100 - 1}')` };
      const checked = {};
      for (const [name, filter] of Object.entries(checks))
      {
        const { differences, routes: compared } = (await client.query(registrationCheck(filter))).rows[0];
        if (Number(differences) || !Number(compared)) throw new Error(`registration: the seeded routes of ${design} differ from the real match (${name}: ${differences} differences of ${compared})`);
        checked[name] = Number(compared);
      }
      // The connection is registered and committed, so the measured transactions find it.
      await client.query("CALL connections_identify (NULL);");
      // One of each registration, to check that it writes the expected routes.
      for (const [kind, { aggregate, root, event, body, routes: count, expected }] of Object.entries(registrationKinds))
      {
        await client.query("BEGIN;");
        await client.query("CALL log_insert_with_retry ($1, $2, $3, '1.0', $4, NULL);", [aggregate, root, event, body]);
        const written = Number((await client.query(count)).rows[0].routes);
        await client.query("ROLLBACK;");
        if (written !== expected) throw new Error(`registration: the ${kind} registration in ${design} wrote ${written} routes, not ${expected}`);
      }
      seeds[design] = { contracts: size, subscriptions: size, routes, routes_checked: checked, seed_seconds: seedSeconds };
    }
    // The designs rotate, so no design always runs first, and the two kinds alternate. The
    // first rounds are dropped. The first warm-up round sets the count for each size.
    const rounds = Object.fromEntries(Object.keys(registrationKinds).map(kind => [kind, Object.fromEntries(registrationDesigns.map(([design]) => [design, []]))]));
    const counts = Object.fromEntries(Object.keys(registrationKinds).map(kind => [kind, {}]));
    const kinds = Object.keys(registrationKinds);
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (let index = 0; index < registrationDesigns.length; index++)
      {
        const [design, size] = registrationDesigns[(index + round) % registrationDesigns.length];
        for (const kind of round % 2 ? [...kinds].reverse() : kinds)
        {
          const { aggregate, root, event, body } = registrationKinds[kind];
          const count = counts[kind][size] ?? 1;
          const { microseconds } = (await clients[design].query("CALL qa_micro_registration ($1, $2, $3, $4, $5, NULL);", [aggregate, root, event, body, count])).rows[0];
          counts[kind][size] ??= Math.min(300, Math.max(2, Math.ceil(registrationRoundUs / microseconds)));
          if (round >= 5) rounds[kind][design].push(microseconds);
        }
      }
    }
    const report = { registration_max_connections: (await admin.query("SHOW max_connections;")).rows[0].max_connections, registration_seeds: seeds,
      registration_operations_per_round: counts };
    for (const kind of kinds)
    {
      // The growth without the fixed cost, such as the validator compilation, round by round:
      // (100,000 - 100) / (10,000 - 100). Linear growth gives 10 (RFC 0038, rule 2).
      const growth = rounds[kind].size_100.map((fixed, round) => (rounds[kind].size_100000[round] - fixed) / (rounds[kind].size_10000[round] - fixed));
      const plans = {};
      for (const [design] of registrationDesigns) plans[design] = planSummary((await clients[design].query(registrationPlans[kind])).rows[0]['QUERY PLAN'][0]);
      report[`registration_${kind}`] = { ...summaries(rounds[kind]), growth_100000_over_10000_median: at(growth, 0.5),
        growth_100000_over_10000_p25: at(growth, 0.25), growth_100000_over_10000_p75: at(growth, 0.75),
        plan_execution_100000_over_10000: plans.size_100000.execution_ms / plans.size_10000.execution_ms, plans };
    }
    return { report, rounds };
  }
  finally
  {
    // An end that fails must not keep the server running.
    for (const client of Object.values(clients)) await client.end().catch(() =>
    {});
    if (admin) await admin.end().catch(() =>
    {});
    if (server) await server.stop();
  }
}

// With only the registration step, the main server is not started: the step has its own.
if (requested.every(name => name === 'registration'))
{
  try
  {
    const loadStart = loadavg();
    const started = new Date().toISOString();
    const measured = await registrationStep();
    const report = { kind: 'microbenchmark', started_at: started, completed_at: new Date().toISOString(),
      commit: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(), steps: requested,
      database_limits: limits, host_load_start: loadStart, host_load_end: loadavg(), rounds: ROUNDS,
      ...measured.report, raw: { registration_contract: measured.rounds.contract, registration_subscription: measured.rounds.subscription } };
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
    const context = ['kind', 'started_at', 'completed_at', 'commit', 'steps', 'database_limits', 'host_load_start', 'host_load_end', 'rounds', 'raw'];
    console.log(JSON.stringify(Object.fromEntries(Object.entries(report).filter(([key]) => !context.includes(key))), null, 2));
    console.log(`Report: ${output}`);
    process.exit(0);
  }
  catch (error)
  {
    console.error(`MICROBENCHMARK FAIL: ${error.stack || error.message}`);
    process.exit(1);
  }
}

// The batch step (RFC 0052). Each operation writes `size` events, and rolls back, so each round
// sees the same tables. The time is for each event. The client recorded its connection before,
// so no operation records it again.
const batchProcedure = `CREATE PROCEDURE qa_micro_batch (design TEXT, size INTEGER, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  roots TEXT[] := (SELECT pg_catalog.array_agg(n::TEXT) FROM pg_catalog.generate_series(1, size) AS n);
  bodies JSONB[] := pg_catalog.array_fill('{"n":1}'::JSONB, ARRAY[size]);
  appended UUID;
  appended_ids UUID[];
BEGIN
  started := pg_catalog.clock_timestamp();
  FOR operation IN 1 .. operations LOOP
    CASE design
    WHEN 'append_single' THEN
      FOR item IN 1 .. size LOOP
        CALL log_insert_with_retry ('qa-micro-batch', roots[item], 'created', '1.0', bodies[item], appended);
      END LOOP;
    WHEN 'append_shared' THEN
      FOR item IN 1 .. size LOOP
        CALL qa_log_insert_with_retry_shared ('qa-micro-batch', roots[item], 'created', '1.0', bodies[item], appended);
      END LOOP;
    WHEN 'append_batch' THEN
      CALL log_insert_batch_with_retry ('qa-micro-batch', roots, 'created', '1.0', bodies, appended_ids);
    WHEN 'publish_single' THEN
      FOR item IN 1 .. size LOOP
        CALL log_insert_and_queue_with_retry ('qa-micro-batch', roots[item], 'created', '1.0', bodies[item], appended);
      END LOOP;
    WHEN 'publish_batch' THEN
      CALL log_insert_and_queue_batch_with_retry ('qa-micro-batch', roots, 'created', '1.0', bodies, appended_ids);
    END CASE;
    ROLLBACK;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / (operations * size);
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_batch FROM PUBLIC;`;

// The recovery modes (RFC 0057). The reference is the code at the commit before them: its
// routines are installed in place of the lineage's before each round of that design, and its
// renamed notification routines beside them. The column consumer_recoveries is in both designs.
const recoveryBase = '45c8ffe';
const recoveryBaseFile = file => execFileSync('git', ['show', `${recoveryBase}:lineage/${file}`], { encoding: 'utf8' });
// The routines, the trigger and the indexes that the recovery modes changed on the live path.
const recoveryRoutines = [
  ['0027-consumer-queues-select-consumer.sql', 'consumer_queues_select_consumer(TEXT,UUID[])'],
  ['0057-consumer-queues-assign-waiting.sql', 'consumer_queues_assign_waiting(TEXT[],UUID,TIMESTAMPTZ)'],
  ['0073-consumer-queues-release-closed.sql', 'consumer_queues_release_closed(TEXT)'],
];
const recoveryIndexes = ['0049-consumer-queues-unconfirmed.sql', '0050-consumer-queues-unconfirmed-aggregate.sql', '0051-consumer-queues-unconfirmed-consumer.sql',
  '0076-consumer-queues-unconfirmed-event.sql', '0106-consumer-queues-unconfirmed-group.sql', '0110-consumer-queues-unconfirmed-aggregate-group.sql'];
// The notifications of one event for one consumer, many times: the lineage without attempt
// numbers, as a publication calls it; the code before it; the lineage after the lookup of the
// attempt numbers, as an assignment of waiting work calls it; and a control, the lineage
// again. No write, so the CPU quota of the server affects each design alike.
const recoveryNotifyProcedure = `CREATE PROCEDURE qa_micro_recovery_notify (design TEXT, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  queued UUID := pg_catalog.uuidv7 ();
  choices JSONB := '{"qa-micro-notify":"00000000-0000-0000-0000-000000000001"}';
  attempts JSONB;
  payloads INTEGER;
BEGIN
  started := pg_catalog.clock_timestamp();
  FOR operation IN 1 .. operations LOOP
    IF design = 'base' THEN
      SELECT
        pg_catalog.count(*) INTO payloads
      FROM
        qa_old_notifications (queued, 'qa-micro-notify', '1', 'created', '1.0', '{"n":1}'::JSONB, choices);
    ELSE
      IF design = 'lookup' THEN
        SELECT
          pg_catalog.jsonb_object_agg(q.consumer_group_name, q.consumer_recoveries + 1) INTO attempts
        FROM
          pg_catalog.jsonb_object_keys(choices) AS chosen (consumer_group_name)
          JOIN consumer_queues AS q ON q.consumer_group_name = chosen.consumer_group_name
            AND q.event_id = queued
        WHERE
          q.consumer_recoveries > 0;
      END IF;
      SELECT
        pg_catalog.count(*) INTO payloads
      FROM
        consumer_queues_notifications (queued, 'qa-micro-notify', '1', 'created', '1.0', '{"n":1}'::JSONB, choices, attempts);
    END IF;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_recovery_notify FROM PUBLIC;`;
const orReplace = text => text.replace(/^CREATE (FUNCTION|PROCEDURE) /mu, 'CREATE OR REPLACE $1 ');
const oldNotify = text => text.replaceAll('CALL consumer_queues_notify (', 'CALL qa_old_notify (');
// One cycle: two publications to a group with one consumer, so the second waits, the two
// confirmations, of which the first assigns the waiting event, and the two finalizations. Each
// cycle rolls back, so each round sees the same tables. The three times are for each call.
// The DDL before a round invalidates the plans, so the first cycles of a round are not timed.
const recoveryCycleProcedure = `CREATE PROCEDURE qa_micro_recovery_cycle (group_name TEXT, consumer UUID, warmup INTEGER, operations INTEGER, INOUT publish_us DOUBLE PRECISION DEFAULT NULL, INOUT confirm_us DOUBLE PRECISION DEFAULT NULL, INOUT finalize_us DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  first_event UUID;
  second_event UUID;
  appended UUID;
  publishing INTERVAL := INTERVAL '0';
  confirming INTERVAL := INTERVAL '0';
  finalizing INTERVAL := INTERVAL '0';
BEGIN
  FOR operation IN 1 .. warmup + operations LOOP
    IF operation = warmup + 1 THEN
      publishing := INTERVAL '0';
      confirming := INTERVAL '0';
      finalizing := INTERVAL '0';
    END IF;
    first_event := NULL;
    second_event := NULL;
    started := pg_catalog.clock_timestamp();
    CALL log_insert_and_queue (group_name, '1', 'created', '1.0', '{}'::JSONB, first_event);
    CALL log_insert_and_queue (group_name, '2', 'created', '1.0', '{}'::JSONB, second_event);
    publishing := publishing + (pg_catalog.clock_timestamp() - started);
    started := pg_catalog.clock_timestamp();
    appended := NULL;
    CALL consumers_confirm (group_name, consumer, first_event, appended);
    appended := NULL;
    CALL consumers_confirm (group_name, consumer, second_event, appended);
    confirming := confirming + (pg_catalog.clock_timestamp() - started);
    started := pg_catalog.clock_timestamp();
    appended := NULL;
    CALL log_insert ('system consumer coordination', group_name, 'event finalized', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'consumer_id', consumer, 'event_id', first_event), appended, consumer);
    appended := NULL;
    CALL log_insert ('system consumer coordination', group_name, 'event finalized', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'consumer_id', consumer, 'event_id', second_event), appended, consumer);
    finalizing := finalizing + (pg_catalog.clock_timestamp() - started);
    ROLLBACK;
  END LOOP;
  publish_us := EXTRACT(EPOCH FROM publishing) * 1000000 / (operations * 2);
  confirm_us := EXTRACT(EPOCH FROM confirming) * 1000000 / (operations * 2);
  finalize_us := EXTRACT(EPOCH FROM finalizing) * 1000000 / (operations * 2);
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_recovery_cycle FROM PUBLIC;`;
// The closure: the consumer confirms \`size\` events, its connection closes, and the time is that
// of the check alone, which records the closure and decides for each event. Each operation
// rolls back. The first operations of a round are not timed, as in the cycle.
const recoveryCloseProcedure = `CREATE PROCEDURE qa_micro_recovery_close (group_name TEXT, consumer UUID, size INTEGER, warmup INTEGER, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  published UUID[];
  appended UUID;
  checking INTERVAL := INTERVAL '0';
BEGIN
  FOR operation IN 1 .. warmup + operations LOOP
    IF operation = warmup + 1 THEN
      checking := INTERVAL '0';
    END IF;
    published := '{}';
    FOR item IN 1 .. size LOOP
      appended := NULL;
      CALL log_insert_and_queue (group_name, item::TEXT, 'created', '1.0', '{}'::JSONB, appended);
      published := published || appended;
    END LOOP;
    FOR item IN 1 .. size LOOP
      appended := NULL;
      CALL consumers_confirm (group_name, consumer, published[item], appended);
    END LOOP;
    UPDATE
      connections
    SET
      pg_backend_pid = 0,
      pg_backend_start = 'epoch'
    WHERE
      connection_id = consumer;
    started := pg_catalog.clock_timestamp();
    PERFORM
      consumer_queues_release_closed (group_name);
    checking := checking + (pg_catalog.clock_timestamp() - started);
    ROLLBACK;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM checking) * 1000000 / operations;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_recovery_close FROM PUBLIC;`;
// The attempt checkpoint of option E2 (RFC 0057, question 5). E2 is not built, so two stand-in
// shapes measure its cost. Each operation is one item of the queue lifecycle: a publication,
// the confirmation, the checkpoint of the design, and the finalization. `none` makes no
// checkpoint. `append` appends one client event. `project` appends one event that a QA
// trigger projects into a column of the queue row, with the checks of on_event_progressed.
// The round is one transaction, with no ROLLBACK, as in the parts of the recovery modes. The
// timers around the confirmation and the checkpoint give the checkpoint against a
// confirmation of the same items.
const attemptCheckpointProcedure = `CREATE PROCEDURE qa_micro_attempt_checkpoint (design TEXT, group_name TEXT, consumer UUID, operations INTEGER, INOUT item_us DOUBLE PRECISION DEFAULT NULL, INOUT confirm_us DOUBLE PRECISION DEFAULT NULL, INOUT checkpoint_us DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ := pg_catalog.clock_timestamp();
  moment TIMESTAMPTZ;
  published UUID;
  appended UUID;
  confirming INTERVAL := INTERVAL '0';
  checkpointing INTERVAL := INTERVAL '0';
BEGIN
  FOR operation IN 1 .. operations LOOP
    published := NULL;
    CALL log_insert_and_queue (group_name, '1', 'created', '1.0', '{}'::JSONB, published);
    moment := pg_catalog.clock_timestamp();
    appended := NULL;
    CALL consumers_confirm (group_name, consumer, published, appended);
    confirming := confirming + (pg_catalog.clock_timestamp() - moment);
    IF design IN ('append', 'project') THEN
      moment := pg_catalog.clock_timestamp();
      appended := NULL;
      CALL log_insert ('qa-micro-attempt', published::TEXT, CASE design WHEN 'append' THEN 'attempt recorded' ELSE 'attempt started' END, '1.0', pg_catalog.jsonb_build_object('event_id', published, 'consumer_group_name', group_name, 'consumer_id', consumer, 'attempt', 1), appended, consumer);
      checkpointing := checkpointing + (pg_catalog.clock_timestamp() - moment);
    END IF;
    appended := NULL;
    CALL log_insert ('system consumer coordination', group_name, 'event finalized', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'consumer_id', consumer, 'event_id', published), appended, consumer);
  END LOOP;
  item_us := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  confirm_us := EXTRACT(EPOCH FROM confirming) * 1000000 / operations;
  checkpoint_us := EXTRACT(EPOCH FROM checkpointing) * 1000000 / operations;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_attempt_checkpoint FROM PUBLIC;`;
// The projection of the project shape: the checks of on_event_progressed (the row lock, the
// consumer, the connection, confirmed and not finalized), then an update of a column with no
// index. A built E2 can add an index or an entry point, so this is not an upper bound.
const attemptCheckpointTrigger = `CREATE FUNCTION qa_micro_on_attempt ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $micro$
DECLARE
  target_group TEXT := normalize_lowercased_text (NEW.event_body ->> 'consumer_group_name');
  target_event UUID := (NEW.event_body ->> 'event_id')::UUID;
  target_consumer UUID := (NEW.event_body ->> 'consumer_id')::UUID;
  queued consumer_queues;
BEGIN
  SELECT
    * INTO queued
  FROM
    consumer_queues AS q
  WHERE
    q.consumer_group_name = target_group
    AND q.event_id = target_event
  FOR UPDATE;
  IF NOT FOUND OR queued.consumer_id IS DISTINCT FROM target_consumer OR target_consumer IS DISTINCT FROM NEW.connection_id OR queued.consumer_confirmed_queued_event IS NULL OR queued.consumer_finalized_queued_event IS NOT NULL THEN
    RAISE EXCEPTION 'attempt of event % is not valid in group %', target_event, target_group
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE
    consumer_queues AS q
  SET
    qa_attempt_started = pg_catalog.uuid_extract_timestamp (NEW.event_id)
  WHERE
    q.consumer_group_name = target_group
    AND q.event_id = target_event;
  RETURN NULL;
END;
$micro$;`;
const attemptCheckpointTriggerCreate = "CREATE TRIGGER qa_micro_on_attempt\n  AFTER INSERT ON log\n  FOR EACH ROW\n  WHEN (NEW.aggregate = 'qa-micro-attempt' AND NEW.event = 'attempt started')\n  EXECUTE FUNCTION qa_micro_on_attempt ();";

// Idempotent events (RFC 0057, question 4). The reference is the code of commit 45c8ffe: its
// validation procedure, under another name, with the trigger function that called it, and its
// single append. The appends of a round roll back at its end, so each round sees the same
// tables. The DDL before a round invalidates the plans, so the first appends are not timed.
const idempotentBase = '45c8ffe';
const idempotentBaseFile = path => execFileSync('git', ['show', `${idempotentBase}:${path}`], { encoding: 'utf8' });
const idempotentAppendProcedure = `CREATE PROCEDURE qa_micro_idempotent_append (kind TEXT, warmup INTEGER, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  appended UUID;
  appended_ids UUID[];
  roots TEXT[] := ARRAY(SELECT 'b' || n FROM pg_catalog.generate_series(1, 100) AS n);
  bodies JSONB[] := ARRAY(SELECT '{}'::JSONB FROM pg_catalog.generate_series(1, 100));
  per_operation INTEGER := CASE WHEN kind = 'batch' THEN 100 ELSE 1 END;
BEGIN
  FOR operation IN 1 .. warmup + operations LOOP
    IF operation = warmup + 1 THEN
      started := pg_catalog.clock_timestamp();
    END IF;
    appended := NULL;
    CASE kind
    WHEN 'single' THEN
      CALL log_insert_with_retry ('qa-idem-bench', 'n' || operation, 'plain', '1.0', '{}'::JSONB, appended);
    WHEN 'batch' THEN
      CALL log_insert_batch_with_retry ('qa-idem-bench', roots, 'plain', '1.0', bodies, appended_ids);
    WHEN 'hit' THEN
      CALL log_insert_with_retry ('qa-idem-bench', 'p-hit-15', 'once', '1.0', '{}'::JSONB, appended);
    WHEN 'miss_new' THEN
      CALL log_insert_with_retry ('qa-idem-bench', 'new-' || operation, 'once', '1.0', '{}'::JSONB, appended);
    WHEN 'miss_15' THEN
      CALL log_insert_with_retry ('qa-idem-bench', 'w-' || operation, 'once', '1.0', '{}'::JSONB, appended);
    END CASE;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / (operations * per_operation);
  ROLLBACK;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_idempotent_append FROM PUBLIC;`;
// The probe alone, for a root of a size, with the event (hit) or without it (miss): the
// projection aggregates with the event table (as built), an index of the event table on the
// aggregate, the root and the event, and a table with one row for each idempotent event.
const idempotentProbeProcedure = `CREATE PROCEDURE qa_micro_idempotent_probe (design TEXT, root TEXT, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ := pg_catalog.clock_timestamp();
  found UUID;
BEGIN
  FOR operation IN 1 .. operations LOOP
    CASE design
    WHEN 'index' THEN
      SELECT
        e.event_id INTO found
      FROM
        log AS e
      WHERE
        e.aggregate = 'qa-idem-bench'
        AND e.root = qa_micro_idempotent_probe.root
        AND e.event = 'once'
      ORDER BY
        e.event_id
      LIMIT 1;
    WHEN 'table' THEN
      SELECT
        t.event_id INTO found
      FROM
        qa_idempotent_roots AS t
      WHERE
        t.aggregate = 'qa-idem-bench'
        AND t.root = qa_micro_idempotent_probe.root
        AND t.event = 'once';
    ELSE
      found := aggregate_root_event_id ('qa-idem-bench', root, 'once');
    END CASE;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_idempotent_probe FROM PUBLIC;`;
// The write of the table design for each idempotent append that is not skipped: one row.
const idempotentTableInsertProcedure = `CREATE PROCEDURE qa_micro_idempotent_table_insert (operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  FOR operation IN 1 .. operations LOOP
    INSERT INTO qa_idempotent_roots (aggregate, root, event, event_id)
      VALUES ('qa-idem-bench', 'insert-' || operation, 'once', pg_catalog.uuidv7 ());
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  ROLLBACK;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_idempotent_table_insert FROM PUBLIC;`;

// The connection watcher (RFC 0057, question 7). The scan of the lineage against a lookup of
// the activity for each consumer. Both read the same candidates and the same unconfirmed work.
const watcherLookupFunction = `CREATE FUNCTION qa_closed_groups_lookup ()
  RETURNS TEXT[]
  LANGUAGE plpgsql
  AS $micro$
DECLARE
  listed TEXT[] := '{}';
  candidate RECORD;
BEGIN
  PERFORM
    pg_catalog.pg_stat_clear_snapshot();
  FOR candidate IN
    SELECT
      registered.consumer_group_name,
      connection.pg_backend_pid,
      connection.pg_backend_start
    FROM
    (
      SELECT
        r.consumer_group_name,
        r.consumer_id
      FROM
        consumers AS r
      WHERE
        r.consumer_offline IS NULL
      UNION ALL
      SELECT
        r.consumer_group_name,
        r.consumer_id
      FROM
        consumers AS r
      WHERE
        r.consumer_draining
    ) AS registered
    JOIN connections AS connection ON connection.connection_id = registered.consumer_id
  LOOP
    IF NOT EXISTS
    (
      SELECT
      FROM
        log_administrator.connection_starts (candidate.pg_backend_pid) AS activity
      WHERE
        activity.backend_start = candidate.pg_backend_start
    ) THEN
      listed := listed || candidate.consumer_group_name;
    END IF;
  END LOOP;
  SELECT
    listed || COALESCE(pg_catalog.array_agg(queued.consumer_group_name), '{}') INTO listed
  FROM
    consumer_queues AS queued
    JOIN connections_closed AS recorded ON recorded.connection_id = queued.consumer_id
  WHERE
    queued.consumer_id IS NOT NULL
    AND queued.consumer_confirmed_queued_event IS NULL
    AND queued.consumer_dead_lettered_queued_event IS NULL;
  SELECT
    COALESCE(pg_catalog.array_agg(DISTINCT g ORDER BY g), '{}') INTO listed
  FROM
    pg_catalog.unnest(listed) AS g;
  RETURN listed;
END;
$micro$;`;
const watcherScanProcedure = `CREATE PROCEDURE qa_micro_watcher_scan (design TEXT, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ := pg_catalog.clock_timestamp();
  listed TEXT[];
BEGIN
  FOR operation IN 1 .. operations LOOP
    IF design = 'lookup' THEN
      listed := qa_closed_groups_lookup ();
    ELSE
      listed := consumers_closed_groups ();
    END IF;
  END LOOP;
  IF listed <> '{}' THEN
    RAISE EXCEPTION 'the watcher found closed groups: %', listed;
  END IF;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
END;
$micro$;`;
// The work of the run log for each run: pg_cron inserts a row when a run starts and updates it
// when the run ends. Then the cleanup: a delete in each run, or a delete when the clock is in
// the first second of a minute, so about each 60 runs. Without the run log (cron.log_run off)
// there is no work. The table has the rows of 10 minutes of the watcher, and of the other jobs.
const watcherCleanupProcedure = `CREATE PROCEDURE qa_micro_watcher_cleanup (design TEXT, job BIGINT, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ := pg_catalog.clock_timestamp();
  run BIGINT;
BEGIN
  FOR operation IN 1 .. operations LOOP
    -- The row that ages out in this run, and the row of this run.
    INSERT INTO cron.job_run_details (jobid, job_pid, database, username, command, status, start_time, end_time)
      VALUES (job, 1, 'micro', 'owner_log', 'CALL connections_watch ()', 'succeeded', pg_catalog.now() - INTERVAL '11 minutes', pg_catalog.now() - INTERVAL '11 minutes');
    INSERT INTO cron.job_run_details (jobid, job_pid, database, username, command, status, start_time)
      VALUES (job, 1, 'micro', 'owner_log', 'CALL connections_watch ()', 'running', pg_catalog.now())
    RETURNING
      runid INTO run;
    IF design = 'each_run' OR (design = 'each_minute' AND operation % 60 = 0) THEN
      DELETE FROM cron.job_run_details AS d
      WHERE d.jobid IN
      (
          SELECT
            j.jobid
          FROM
            cron.job AS j
          WHERE
            j.jobname = 'connection watcher'
      )
        AND d.end_time < pg_catalog.now() - INTERVAL '10 minutes';
    END IF;
    UPDATE
      cron.job_run_details
    SET
      status = 'succeeded',
      end_time = pg_catalog.clock_timestamp()
    WHERE
      runid = run;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  ROLLBACK;
END;
$micro$;`;
// One round of the loop: run_for zero.
const watcherRunCall = "CALL connections_watch (every => INTERVAL '1 second', run_for => INTERVAL '0');";
const watcherRunProcedure = `CREATE OR REPLACE PROCEDURE qa_micro_watcher_run (operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  FOR operation IN 1 .. operations LOOP
    CALL connections_watch (every => INTERVAL '1 second', run_for => INTERVAL '0');
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  ROLLBACK;
END;
$micro$;`;

// Stand-in consumers for the connection watcher (RFC 0057, runs d and e): online consumers on
// the server processes that stay open, in groups of 10, each with 3 offline rows of earlier
// connections. The stand-ins share processes, so the uniqueness of the process and its start
// time is dropped. register (size) adds consumers up to size.
async function watchedConsumers(client)
{
  const constraint = (await client.query("SELECT\n  c.conname\nFROM\n  pg_catalog.pg_constraint AS c\nWHERE\n  c.conrelid = 'connections'::REGCLASS\n  AND c.contype = 'u';")).rows[0]?.conname;
  if (constraint) await client.query(`ALTER TABLE connections
  DROP CONSTRAINT ${constraint};`);
  const live = (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS live\nFROM\n  pg_catalog.pg_stat_activity AS s\nWHERE\n  s.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker');")).rows[0].live;
  let registered = (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS registered\nFROM\n  consumers AS c\nWHERE\n  c.consumer_group_name LIKE 'qa-watch-%'\n  AND c.consumer_offline IS NULL;")).rows[0].registered;
  return async size =>
  {
    if (size < registered) throw new Error(`the watcher steps need ${size} stand-in consumers, and ${registered} are registered`);
    const adding = size - registered;
    await client.query("WITH added AS\n(\n  SELECT\n    pg_catalog.uuidv7 () AS online_id,\n    n\n  FROM\n    pg_catalog.generate_series($1::INTEGER + 1, $1::INTEGER + $2::INTEGER) AS n\n),\nlive AS\n(\n  SELECT\n    l.pid,\n    l.backend_start,\n    pg_catalog.row_number() OVER (ORDER BY l.pid) AS ordinal\n  FROM\n    pg_catalog.pg_stat_activity AS l\n  WHERE\n    l.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker')\n),\nconnected AS\n(\n  INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)\n  SELECT\n    a.online_id,\n    l.pid,\n    l.backend_start,\n    SESSION_USER\n  FROM\n    added AS a\n    JOIN live AS l ON l.ordinal = a.n % $3::INTEGER + 1\n  RETURNING\n    connection_id\n)\n  INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, pg_session_user)\n  SELECT\n    'qa-watch-' || (a.n / 10),\n    a.online_id,\n    pg_catalog.now(),\n    SESSION_USER\n  FROM\n    added AS a\n    JOIN connected AS c ON c.connection_id = a.online_id;", [registered, adding, live]);
    await client.query("WITH added AS\n(\n  SELECT\n    pg_catalog.uuidv7 () AS offline_id,\n    n\n  FROM\n    pg_catalog.generate_series(1, $1::INTEGER * 3) AS n\n),\nconnected AS\n(\n  INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)\n  SELECT\n    a.offline_id,\n    0,\n    'epoch'::TIMESTAMPTZ + ($2::INTEGER * 3 + a.n) * INTERVAL '1 microsecond',\n    SESSION_USER\n  FROM\n    added AS a\n  RETURNING\n    connection_id\n)\n  INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, consumer_offline, pg_session_user)\n  SELECT\n    'qa-watch-' || ((a.n + $2::INTEGER * 3) / 30),\n    c.connection_id,\n    pg_catalog.now() - INTERVAL '1 day',\n    pg_catalog.now() - INTERVAL '1 day',\n  SESSION_USER\nFROM\n  added AS a\n  JOIN connected AS c ON c.connection_id = a.offline_id;", [adding, registered]);
    registered = size;
    await client.query("VACUUM ANALYZE consumers;");
    await client.query("VACUUM ANALYZE connections;");
  };
}

// A balanced order of the designs (a Williams design): over its rows, each design runs after
// each other design equally often. In a cycle, the control always runs after the same design,
// and the work that design leaves, such as a dropped index, is paid by the control only (RFC
// 0057, run d).
function balancedOrders(count)
{
  const base = [0];
  for (let low = 1, high = count - 1; base.length < count;)
  {
    base.push(low++);
    if (base.length < count) base.push(high--);
  }
  const rows = Array.from({ length: count }, (_, shift) => base.map(value => (value + shift) % count));
  return count % 2 ? [...rows, ...rows.map(row => [...row].reverse())] : rows;
}
const balanced = (names, round) =>
{
  const orders = balancedOrders(names.length);
  return orders[round % orders.length].map(index => names[index]);
};

// The lookup of the root again, as a whole idempotent append (RFC 0057, run d). A hit appends
// to one root that has the event first. A miss appends to a new root of the size each time:
// the roots m<size>-<n> have size events without it. The appends roll back at the end.
const idempotentFullProcedure = `CREATE PROCEDURE qa_micro_idempotent_full (size INTEGER, hit BOOLEAN, warmup INTEGER, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  appended UUID;
BEGIN
  FOR operation IN 1 .. warmup + operations LOOP
    IF operation = warmup + 1 THEN
      started := pg_catalog.clock_timestamp();
    END IF;
    appended := NULL;
    IF hit THEN
      CALL log_insert_with_retry ('qa-idem-lookup', 'p-hit-' || size, 'once', '1.0', '{}'::JSONB, appended);
    ELSE
      CALL log_insert_with_retry ('qa-idem-lookup', 'm' || size || '-' || operation, 'once', '1.0', '{}'::JSONB, appended);
    END IF;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  ROLLBACK;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_idempotent_full FROM PUBLIC;`;
// An append that is not idempotent, for the write of the index on each append.
const idempotentPlainProcedure = `CREATE PROCEDURE qa_micro_idempotent_plain (warmup INTEGER, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  appended UUID;
BEGIN
  FOR operation IN 1 .. warmup + operations LOOP
    IF operation = warmup + 1 THEN
      started := pg_catalog.clock_timestamp();
    END IF;
    CALL log_insert_with_retry ('qa-idem-lookup', 'n' || operation, 'plain', '1.0', '{}'::JSONB, appended);
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  ROLLBACK;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_idempotent_plain FROM PUBLIC;`;
// The probe alone, as qa_micro_idempotent_probe, for the aggregate of run d.
const idempotentLookupProbeProcedure = idempotentProbeProcedure.replaceAll('qa_micro_idempotent_probe', 'qa_micro_idempotent_lookup_probe').replaceAll("'qa-idem-bench'", "'qa-idem-lookup'").replaceAll('qa_idempotent_roots', 'qa_idempotent_lookup_roots');
// The skip of a schedule run of an idempotent event (RFC 0057, review W2). Design w1 is the
// schedules_run of review W1: it takes the aggregate lock of log_insert and reads the first
// event of the root before the append, and compares the IDs. It ignores the flag of the due
// append, which design inout reads. The lineage gives design inout.
const scheduleRunW1 = `CREATE OR REPLACE PROCEDURE schedules_run (schedule_name TEXT, clock TIMESTAMPTZ, INOUT event_id UUID DEFAULT NULL)
LANGUAGE plpgsql
AS $$
DECLARE
  running TEXT := normalize_lowercased_text (schedule_name);
  scheduled schedules;
  appended UUID;
  existing UUID;
  ignored BOOLEAN;
BEGIN
  IF clock IS NULL THEN
    RAISE EXCEPTION 'a schedule run needs a clock'
      USING ERRCODE = 'null_value_not_allowed', HINT = 'Pass clock_timestamp().';
  END IF;
  event_id := NULL;
  -- Read after the lock, so a registration or removal committed meanwhile is seen.
  CALL schedule_lock (running);
  SELECT
    * INTO scheduled
  FROM
    schedules AS s
  WHERE
    s.schedule_name = running
    AND s.schedule_next_due_at <= clock;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM
    pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(scheduled.aggregate, 0));
  existing := aggregate_root_event_id (scheduled.aggregate, scheduled.root, scheduled.event);
  CALL log_insert_and_queue_due (scheduled.aggregate, scheduled.root, scheduled.event, scheduled.version, scheduled.event_body, scheduled.schedule_next_due_at, scheduled.schedule_next_due_at + pg_catalog.make_interval(secs => scheduled.schedule_deadline_seconds), event_id, NULL, ignored);
  CALL log_insert ('system consumer coordination', scheduled.schedule_name, 'schedule run', '1.0', pg_catalog.jsonb_build_object('schedule_event_id', scheduled.schedule_event_id, 'event_id', event_id, 'due_at', pg_catalog.to_char(pg_catalog.timezone('UTC', scheduled.schedule_next_due_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) || CASE WHEN event_id = existing THEN
      '{"skipped": true}'::JSONB
    ELSE
      '{}'::JSONB
    END, appended);
END;
$$;`;
// One run of each schedule of a case: hit, whose roots have the idempotent event first, or
// miss, a schedule of an event that is not idempotent, the normal run. Each root has 15 events.
// The schedules are due in 2090, so the pacer does not run them. The runs roll back.
const scheduleRunProcedure = `CREATE PROCEDURE qa_micro_schedule_run (hit BOOLEAN, warmup INTEGER, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  published UUID;
BEGIN
  FOR operation IN 1 .. warmup + operations LOOP
    IF operation = warmup + 1 THEN
      started := pg_catalog.clock_timestamp();
    END IF;
    published := NULL;
    CALL schedules_run (CASE WHEN hit THEN 'qa-sched-h' ELSE 'qa-sched-m' END || operation, '2100-01-01 00:00+00', published);
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  ROLLBACK;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_schedule_run FROM PUBLIC;`;
// The connection watcher of review W1, before the release of its session lock after an error
// (RFC 0057, review W2). The lineage gives the blocks that release it. Its own name, because the
// watcher of the lineage takes no arguments either since RFC 0058, so a second form of the same
// name would be ambiguous.
const watcherLockW1 = `CREATE OR REPLACE PROCEDURE qa_connections_watch_lock ()
LANGUAGE plpgsql
AS $$
DECLARE
  watched TEXT;
  position INTEGER := 0;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
    RETURN;
  END IF;
  -- pg_cron never removes run rows, and this job adds one in each run. A delete scans the
  -- run rows, so it runs only in the first 2 seconds of a minute: in each run it costs about
  -- 20 times more (RFC 0057, "Design"). The window is not shorter than the interval of the
  -- job, so about one run in each minute deletes. A minute that it misses is done in the next
  -- one.
  IF pg_catalog.date_part('second', pg_catalog.clock_timestamp()) < 2 THEN
    DELETE FROM cron.job_run_details AS d
    WHERE d.jobid IN
    (
        SELECT
          j.jobid
        FROM
          cron.job AS j
        WHERE
          j.jobname = 'connection watcher'
    )
      AND d.end_time < pg_catalog.now() - INTERVAL '10 minutes';
  END IF;
  FOREACH watched IN ARRAY consumers_closed_groups ()
  LOOP
    position := position + 1;
    IF position > 1 THEN
      COMMIT;
    END IF;
    BEGIN
      PERFORM
        consumer_queues_assign_waiting (ARRAY[watched]);
    EXCEPTION
      WHEN OTHERS THEN
        RAISE WARNING 'the connection watcher failed in group %: % (SQLSTATE %)', watched, SQLERRM, SQLSTATE
          USING HINT = 'The next run of the job tries the group again.';
    END;
  END LOOP;
  PERFORM
    pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
END;
$$;`;
// The connection watcher before the loop (RFC 0057, review W3): the job starts one run for each
// round, at an interval of pg_cron. The benchmark installs it under another name, and the job
// runs it in place of the loop (RFC 0057, run e). The run log is deleted in the first 2 seconds
// of a minute.
const watcherTick = name => `CREATE OR REPLACE PROCEDURE ${name} ()
LANGUAGE plpgsql
AS $$
DECLARE
  watched TEXT;
  closed_groups TEXT[];
  position INTEGER := 0;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
    RETURN;
  END IF;
  BEGIN
    IF pg_catalog.date_part('second', pg_catalog.clock_timestamp()) < 2 THEN
      DELETE FROM cron.job_run_details AS d
      WHERE d.jobid IN
      (
          SELECT
            j.jobid
          FROM
            cron.job AS j
          WHERE
            j.jobname = 'connection watcher'
      )
        AND d.end_time < pg_catalog.now() - INTERVAL '10 minutes';
    END IF;
    closed_groups := consumers_closed_groups ();
  EXCEPTION
    WHEN query_canceled THEN
      PERFORM
        pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
      RAISE;
    WHEN OTHERS THEN
      PERFORM
        pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
      RAISE;
  END;
  FOREACH watched IN ARRAY closed_groups LOOP
    position := position + 1;
    IF position > 1 THEN
      PERFORM
        pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
      COMMIT;
      IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
        RETURN;
      END IF;
    END IF;
    BEGIN
      PERFORM
        consumer_queues_assign_waiting (ARRAY[watched]);
    EXCEPTION
      WHEN query_canceled THEN
        PERFORM
          pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
        RAISE;
      WHEN OTHERS THEN
        RAISE WARNING 'the connection watcher failed in group %: % (SQLSTATE %)', watched, SQLERRM, SQLSTATE
          USING HINT = 'The next run of the job tries the group again.';
    END;
  END LOOP;
  PERFORM
    pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
END;
$$;`;
// An idle round of the looping watcher with its session lock (review L1) or its transaction lock
// (review L2). The part is the lock work around the COMMIT before and after the sleep. The
// round adds the scan and a sleep of zero, each in its block as in the lineage of the design:
// with the session lock, the block of the sleep releases the lock on a cancel. The procedure
// commits, so it runs only as a CALL outside a transaction block.
const watcherXactProcedure = `CREATE PROCEDURE qa_micro_watcher_xact (design TEXT, whole BOOLEAN, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  closed_groups TEXT[];
  session BOOLEAN := design <> 'xact';
BEGIN
  IF session THEN
    IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
      RAISE EXCEPTION 'the watcher lock is taken';
    END IF;
  ELSIF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
    RAISE EXCEPTION 'the watcher lock is taken';
  END IF;
  started := pg_catalog.clock_timestamp();
  FOR operation IN 1 .. operations LOOP
    IF whole THEN
      BEGIN
        closed_groups := consumers_closed_groups ();
      EXCEPTION
        WHEN query_canceled THEN
          IF session THEN
            PERFORM
              pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
          END IF;
          RAISE;
        WHEN OTHERS THEN
          RAISE WARNING 'scan: %', SQLERRM;
      END;
    END IF;
    IF session THEN
      PERFORM
        pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
      COMMIT;
      IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
        RAISE EXCEPTION 'the watcher lock is taken';
      END IF;
      IF whole THEN
        BEGIN
          PERFORM
            pg_catalog.pg_sleep(0);
        EXCEPTION
          WHEN query_canceled THEN
            PERFORM
              pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
            RAISE;
        END;
      END IF;
      PERFORM
        pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
      COMMIT;
      IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
        RAISE EXCEPTION 'the watcher lock is taken';
      END IF;
    ELSE
      COMMIT;
      IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
        RAISE EXCEPTION 'the watcher lock is taken';
      END IF;
      IF whole THEN
        PERFORM
          pg_catalog.pg_sleep(0);
      END IF;
      COMMIT;
      IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0) THEN
        RAISE EXCEPTION 'the watcher lock is taken';
      END IF;
    END IF;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  IF session THEN
    PERFORM
      pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);
  END IF;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_watcher_xact FROM PUBLIC;`;
// The reads of a setting (RFC 0058, "Benchmark plan"). Each design reads the stand-in key
// qa_micro.body_limit, which the step inserts into system_settings:
// - constant (and control): the value is a constant, as the lineage does now;
// - lookup: one read of system_settings in each call;
// - cache: the value is kept in the session, and each call compares a version row first;
// - guc: current_setting of a variable that the session sets.
// A cache keeps its value in session variables. A rollback undoes a set_config of its
// transaction, so the procedures fill the cache and commit before they measure.
const settingReadFunction = `CREATE FUNCTION qa_micro_setting_limit (design TEXT)
  RETURNS INTEGER
  LANGUAGE plpgsql
  AS $micro$
DECLARE
  version TEXT;
  found INTEGER;
BEGIN
  CASE design
  WHEN 'constant', 'control' THEN
    RETURN 1048576;
  WHEN 'lookup' THEN
    RETURN (
      SELECT
        (s.value)::INTEGER
      FROM
        system_settings AS s
      WHERE
        s.setting = 'qa_micro.body_limit');
  WHEN 'cache' THEN
    SELECT
      v.version::TEXT INTO version
    FROM
      qa_micro_setting_version AS v;
    IF version IS NOT DISTINCT FROM pg_catalog.current_setting('qa_micro.cache_version', TRUE) THEN
      RETURN pg_catalog.current_setting('qa_micro.cache_limit')::INTEGER;
    END IF;
    found := qa_micro_setting_limit ('lookup');
    PERFORM
      pg_catalog.set_config('qa_micro.cache_version', version, FALSE),
      pg_catalog.set_config('qa_micro.cache_limit', found::TEXT, FALSE);
    RETURN found;
  WHEN 'guc' THEN
    RETURN pg_catalog.current_setting('qa_micro.body_limit')::INTEGER;
  END CASE;
END;
$micro$;
REVOKE ALL ON FUNCTION qa_micro_setting_limit FROM PUBLIC;`;

// One append (size 1) or a batch of size items. The check of the body limit runs for each
// event, so a batch reads the setting once for each item. The appends roll back.
const settingReadProcedure = `CREATE PROCEDURE qa_micro_setting_read (design TEXT, size INTEGER, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  roots TEXT[] := (SELECT pg_catalog.array_agg(n::TEXT) FROM pg_catalog.generate_series(1, size) AS n);
  bodies JSONB[] := pg_catalog.array_fill('{"n":1}'::JSONB, ARRAY[size]);
  appended UUID;
  appended_ids UUID[];
  body_limit INTEGER;
BEGIN
  PERFORM
    qa_micro_setting_limit (design);
  COMMIT;
  started := pg_catalog.clock_timestamp();
  FOR operation IN 1 .. operations LOOP
    FOR item IN 1 .. size LOOP
      body_limit := qa_micro_setting_limit (design);
      IF pg_catalog.octet_length(bodies[item]::TEXT) > body_limit THEN
        RAISE EXCEPTION 'body of % bytes is over the limit %', pg_catalog.octet_length(bodies[item]::TEXT), body_limit;
      END IF;
    END LOOP;
    IF size = 1 THEN
      CALL log_insert_with_retry ('qa-micro-setting', roots[1], 'created', '1.0', bodies[1], appended);
    ELSE
      CALL log_insert_batch_with_retry ('qa-micro-setting', roots, 'created', '1.0', bodies, appended_ids);
    END IF;
    ROLLBACK;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_setting_read FROM PUBLIC;`;

// The caches of a session (RFC 0058, "setting-cache"): the read alone, with no append.
// - version (and control): a version row is compared in each call;
// - time: the cache reads the version again only when its last check is older than 1 second;
// - none: the cache never reads again.
const settingCacheFunction = `CREATE FUNCTION qa_micro_setting_cached (design TEXT)
  RETURNS INTEGER
  LANGUAGE plpgsql
  AS $micro$
DECLARE
  checked TEXT := pg_catalog.current_setting('qa_micro.cache_checked', TRUE);
  cached TEXT := pg_catalog.current_setting('qa_micro.cache_limit', TRUE);
BEGIN
  IF design = 'none' AND cached IS NOT NULL AND cached <> '' THEN
    RETURN cached::INTEGER;
  END IF;
  IF design = 'time' AND cached IS NOT NULL AND cached <> '' AND NULLIF(checked, '')::TIMESTAMPTZ > pg_catalog.clock_timestamp() - INTERVAL '1 second' THEN
    RETURN cached::INTEGER;
  END IF;
  -- Only the design time reads the time of its last check, so only it writes it.
  IF design = 'time' THEN
    PERFORM
      pg_catalog.set_config('qa_micro.cache_checked', pg_catalog.clock_timestamp()::TEXT, FALSE);
  END IF;
  RETURN qa_micro_setting_limit ('cache');
END;
$micro$;
REVOKE ALL ON FUNCTION qa_micro_setting_cached FROM PUBLIC;`;

const settingCacheProcedure = `CREATE PROCEDURE qa_micro_setting_cache (design TEXT, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  found INTEGER;
BEGIN
  PERFORM
    qa_micro_setting_cached (design);
  COMMIT;
  started := pg_catalog.clock_timestamp();
  FOR operation IN 1 .. operations LOOP
    found := qa_micro_setting_cached (design);
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
  ROLLBACK;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_setting_cache FROM PUBLIC;`;

// A job at a fixed 1 second that skips each run until the interval of the setting has passed
// (RFC 0058, "job-interval"), against a job that pg_cron starts at the interval after
// cron.alter_job. Both do the same stand-in work when they run.
const intervalProcedures = `CREATE TABLE qa_micro_interval_last
(
  ran_at TIMESTAMPTZ NOT NULL
);
INSERT INTO qa_micro_interval_last (ran_at)
  VALUES ('-infinity');
CREATE PROCEDURE qa_micro_interval_run ()
LANGUAGE plpgsql
AS $micro$
BEGIN
  PERFORM
    pg_catalog.count(*)
  FROM
    cron.job;
END;
$micro$;
CREATE PROCEDURE qa_micro_interval_skip ()
LANGUAGE plpgsql
AS $micro$
DECLARE
  every INTEGER := (system_setting_value ('index_builder.interval_seconds'))::INTEGER;
BEGIN
  UPDATE
    qa_micro_interval_last AS l
  SET
    ran_at = pg_catalog.clock_timestamp()
  WHERE
    l.ran_at <= pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => every);
  IF FOUND THEN
    CALL qa_micro_interval_run ();
  END IF;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_interval_run FROM PUBLIC;
REVOKE ALL ON PROCEDURE qa_micro_interval_skip FROM PUBLIC;`;

// The pause of the write retry after a conflict (RFC 0058, "setting-retry"): the conflict, its
// handler and the read of the pause, with no sleep. The sleep of 10 ms is the same in each
// design, so it is left out. Only the handler reads the pause, so an append without a conflict
// pays nothing in each design.
const settingRetryProcedure = `CREATE PROCEDURE qa_micro_setting_retry (design TEXT, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ := pg_catalog.clock_timestamp();
  pause NUMERIC := 0;
BEGIN
  FOR operation IN 1 .. operations LOOP
    BEGIN
      RAISE EXCEPTION 'conflict'
        USING ERRCODE = 'serialization_failure';
    EXCEPTION
      WHEN serialization_failure THEN
        IF design = 'lookup' THEN
          pause := pause + (system_setting_value ('qa_micro.retry_pause_ms'))::NUMERIC / 1000;
        ELSE
          pause := pause + 0.01;
        END IF;
    END;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_setting_retry FROM PUBLIC;`;

// The CPU time of the database container, in microseconds, from its cgroup.
async function containerCpu(target)
{
  const result = await target.exec(['cat', '/sys/fs/cgroup/cpu.stat']);
  if (result.exitCode) throw new Error(`cpu.stat: ${result.output}`);
  return Number(/usage_usec (\d+)/.exec(result.output)[1]);
}

// The single append with calls of the two shared procedures in place of its inline checks
// (RFC 0052). The lineage keeps them inline, because the calls cost about 7 %. The copy keeps
// the settings of the lineage routine, so only the calls differ.
function appendShared(append, checkEvent, checked)
{
  // The bodies have comments, so the white space stays. A body matches with any white space.
  const pattern = body => new RegExp(body.trim().split(/\s+/u).map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s+'), 'u');
  if (![checkEvent, checked].every(body => pattern(body).test(append))) throw new Error('log_insert_with_retry changed: update the batch step');
  return append.replace('PROCEDURE public.log_insert_with_retry(', 'PROCEDURE qa_log_insert_with_retry_shared(')
    .replace(pattern(checkEvent), () => 'CALL log_insert_check_event (aggregate, event);')
    .replace(pattern(checked), () => 'CALL log_insert_checked (aggregate, root, event, version, event_body, event_id);');
}

// The live waiting query before audit A1: inline in the assignment, with the group as an
// equality, in place of the call of consumer_queues_next_waiting (RFC 0035, RFC 0036 OL1).
function liveWaitingEquality(assignment)
{
  const call = /waiting := consumer_queues_next_waiting \(group_name, chosen_events, CASE WHEN added THEN[\s\S]*?END, pg_catalog\.clock_timestamp\(\)\);/u;
  if (!call.test(assignment)) throw new Error('consumer_queues_assign_waiting changed: update the live_waiting step');
  return assignment.replace(call, () => `SELECT
          q.event_id INTO waiting
        FROM
          consumer_queues AS q
        WHERE
          q.consumer_group_name = group_name
          AND q.consumer_id IS NULL
          AND q.consumer_due_queued_event IS NULL
          AND q.consumer_expired_queued_event IS NULL
          AND (q.consumer_deadline_queued_event IS NULL
            OR q.consumer_deadline_queued_event > pg_catalog.clock_timestamp())
          AND q.event_id <> ALL (chosen_events)
          AND (added OR q.event_id < COALESCE(published_event_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'))
        ORDER BY
          q.event_id
        LIMIT 1;`);
}

// The roots projection (RFC 0055). Variant A, the lineage, reads the log. B keeps one row for
// each aggregate and root: the first and the last event ID, the last event and the number of
// events. C is B with a list partition for each aggregate. D is C with one row for each event
// in a second partitioned table, for the timeline. All tables are scratch tables of the step;
// the kernel does not change.
const rootsAggregates = Array.from({ length: 20 }, (_, index) => `qa-roots-${String(index).padStart(2, '0')}`);
// The appends: each root gets 5 events, and 200 roots are open at a time, so 1 append in 5 adds
// a root, and 4 update one. 200 is a multiple of the 20 aggregates, so each root stays in one
// aggregate. Before the rounds, each projection has 250,000 roots of 4 events. A round of 2000
// appends lasted 15 to 100 ms, less than one period of the CPU quota, and its control was 1.24,
// so a round has 30,000.
const rootsWindow = 200;
const rootsEvents = 5;
const rootsOperations = 30000;
const rootsSeedRoots = 250000;
// The upsert designs write only the projection; control is b again, on its own table. The
// append designs insert into a copy of the log, with the trigger of the variant or with none.
const rootsUpsertDesigns = { b: 'b', control: 'b', c: 'c', d: 'd' };
const rootsAppendDesigns = { none: null, control: null, b: 'b', c: 'c', d: 'd' };
// The read log: the largest aggregate has 40 % of the events and about 100,000 roots at every
// size, so a root has 4 events at 1 million and 40 at 10 million. Each root has its events
// 2850 log rows apart (a multiple of 5 and 57, so each root stays in one aggregate): a root
// lives for 1.1 % of the log. A short-lived root has 5 events in 100 log rows, and a long-lived
// root has 50 events over the whole log.
const rootsReadWindow = 2850;
const rootsReadRoots = 250000;
const rootsLong = 'f0000000-0000-4000-8000-000000000001';
const rootsShort = 'f0000000-0000-4000-8000-000000000002';

// The create statements of a projection, and its indexes, which a seed creates after its load.
// In C and D the primary key has the aggregate, because a key of a partitioned table must have
// the partition key. The sort indexes of a partition have only the event ID.
function rootsTables(name, variant, unlogged = false)
{
  const partitioned = variant !== 'b';
  const create = [`CREATE${unlogged && !partitioned ? ' UNLOGGED' : ''} TABLE ${name}
(
  aggregate TEXT NOT NULL,
  root TEXT NOT NULL,
  first_event_id UUID NOT NULL,
  last_event_id UUID NOT NULL,
  last_event TEXT NOT NULL,
  event_count BIGINT NOT NULL
)${partitioned ? ' PARTITION BY LIST (aggregate)' : ''};`];
  const indexes = [`ALTER TABLE ${name} ADD PRIMARY KEY (aggregate, root);`];
  const leading = partitioned ? '' : 'aggregate, ';
  indexes.push(`CREATE INDEX ${name}_last ON ${name} (${leading}last_event_id);`, `CREATE INDEX ${name}_first ON ${name} (${leading}first_event_id);`);
  if (partitioned) create.push(...rootsAggregates.map((aggregate, index) => rootsPartition(name, `p${index}`, aggregate, unlogged)));
  if (variant === 'd')
  {
    create.push(`CREATE TABLE ${name}_events
(
  aggregate TEXT NOT NULL,
  root TEXT NOT NULL,
  event_id UUID NOT NULL
) PARTITION BY LIST (aggregate);`, ...rootsAggregates.map((aggregate, index) => rootsPartition(`${name}_events`, `p${index}`, aggregate, unlogged)));
    indexes.push(`ALTER TABLE ${name}_events ADD PRIMARY KEY (aggregate, root, event_id);`);
  }
  return { create, indexes };
}
const rootsPartition = (name, suffix, aggregate, unlogged = false) => `CREATE${unlogged ? ' UNLOGGED' : ''} TABLE ${name}_${suffix} PARTITION OF ${name} FOR VALUES IN ('${aggregate}');`;

// The projection write of one event: an upsert of the root, and in D also the event row.
const rootsUpsert = (name, variant, [aggregate, root, eventId, event]) => `INSERT INTO ${name} AS r (aggregate, root, first_event_id, last_event_id, last_event, event_count)
        VALUES (${aggregate}, ${root}, ${eventId}, ${eventId}, ${event}, 1)
      ON CONFLICT (aggregate, root)
        DO UPDATE SET
          last_event_id = EXCLUDED.last_event_id,
          last_event = EXCLUDED.last_event,
          event_count = r.event_count + 1;${variant === 'd' ? `
      INSERT INTO ${name}_events (aggregate, root, event_id)
        VALUES (${aggregate}, ${root}, ${eventId});` : ''}`;

// The trigger of a variant on its copy of the log, as a lineage trigger would write it.
const rootsTrigger = variant => `CREATE FUNCTION qa_roots_on_append_${variant} ()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $trigger$
BEGIN
  ${rootsUpsert(`qa_roots_append_${variant}`, variant, ['NEW.aggregate', 'NEW.root', 'NEW.event_id', 'NEW.event'])}
  RETURN NULL;
END;
$trigger$;
REVOKE ALL ON FUNCTION qa_roots_on_append_${variant} FROM PUBLIC;
CREATE TRIGGER qa_roots_on_append_${variant}
  AFTER INSERT ON qa_roots_log_${variant}
  FOR EACH ROW
  EXECUTE FUNCTION qa_roots_on_append_${variant} ();`;

// One design for `operations` appends, or for `duration_ms` with the start (epoch milliseconds)
// and the time of each append. Each
// append is one transaction, as in production. Step n always gives the same aggregate and root,
// so every design writes the same sequence.
const rootsProcedure = () => `CREATE PROCEDURE qa_micro_roots (design TEXT, first_step INTEGER, operations INTEGER, duration_ms INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL, INOUT latencies DOUBLE PRECISION[] DEFAULT NULL, INOUT starts DOUBLE PRECISION[] DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  aggregates TEXT[] := ARRAY[${rootsAggregates.map(aggregate => `'${aggregate}'`).join(', ')}];
  body JSONB := pg_catalog.jsonb_build_object('status', 'open', 'note', pg_catalog.repeat('x', 100));
  started TIMESTAMPTZ;
  appended TIMESTAMPTZ;
  appended_aggregate TEXT;
  appended_root TEXT;
  appended_id UUID;
  step INTEGER := first_step;
BEGIN
  latencies := '{}';
  starts := '{}';
  started := pg_catalog.clock_timestamp();
  LOOP
    IF duration_ms IS NULL THEN
      EXIT WHEN step >= first_step + operations;
    ELSE
      EXIT WHEN pg_catalog.clock_timestamp() > started + INTERVAL '1 millisecond' * duration_ms;
      appended := pg_catalog.clock_timestamp();
    END IF;
    appended_aggregate := aggregates[step % ${rootsAggregates.length} + 1];
    appended_root := pg_catalog.md5('w' || (step % ${rootsWindow} + ${rootsWindow} * (step / ${rootsWindow * rootsEvents})))::UUID::TEXT;
    CASE design
${Object.entries(rootsUpsertDesigns).map(([design, variant]) => `    WHEN 'upsert_${design}' THEN
      appended_id := pg_catalog.uuidv7 ();
      ${rootsUpsert(`qa_roots_upsert_${design}`, variant, ['appended_aggregate', 'appended_root', 'appended_id', "'qa event'"])}`).join('\n')}
${Object.keys(rootsAppendDesigns).map(design => `    WHEN 'append_${design}' THEN
      INSERT INTO qa_roots_log_${design} (aggregate, root, event, version, event_body)
        VALUES (appended_aggregate, appended_root, 'qa event', '1.0', body);`).join('\n')}
    END CASE;
    COMMIT;
    IF duration_ms IS NOT NULL THEN
      latencies := latencies || (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - appended) * 1000)::DOUBLE PRECISION;
      starts := starts || (EXTRACT(EPOCH FROM appended) * 1000)::DOUBLE PRECISION;
    END IF;
    step := step + 1;
  END LOOP;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / GREATEST (step - first_step, 1);
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_roots FROM PUBLIC;`;

// The two reads of the lineage before RFC 0055, variant A, on the copy of the log. They scan
// the log, because it has no index on the aggregate and the root.
const rootsReadsA = [`CREATE FUNCTION qa_roots_a_read_roots (aggregate TEXT, sort_column TEXT DEFAULT 'updated', descending BOOLEAN DEFAULT TRUE, row_offset INTEGER DEFAULT 0, row_limit INTEGER DEFAULT 25)
  RETURNS TABLE
  (
    root TEXT,
    last_event TEXT,
    created TIMESTAMPTZ,
    updated TIMESTAMPTZ,
    total_count BIGINT
  )
  LANGUAGE plpgsql
  STABLE
  SET jit = OFF
  AS $read$
BEGIN
  RETURN QUERY WITH roots AS
  (
    SELECT DISTINCT ON (l.root)
      l.root,
      l.event,
      pg_catalog.uuid_extract_timestamp (l.event_id) AS updated,
      pg_catalog.min(pg_catalog.uuid_extract_timestamp (l.event_id)) OVER (PARTITION BY l.root) AS created
    FROM
      qa_roots_read_log AS l
    WHERE
      l.aggregate = normalize_lowercased_text (qa_roots_a_read_roots.aggregate)
    ORDER BY
      l.root,
      l.event_id DESC
  ),
  sorted AS
  (
    SELECT
      r.root,
      r.event,
      r.created,
      r.updated,
      CASE WHEN sort_column = 'created' THEN
        r.created
      ELSE
        r.updated
      END AS sort_value
    FROM
      roots AS r
  )
  SELECT
    s.root,
    s.event,
    s.created,
    s.updated,
    pg_catalog.count(*) OVER ()
  FROM
    sorted AS s
  ORDER BY
    CASE WHEN descending THEN
      s.sort_value
    END DESC,
    CASE WHEN descending THEN
      s.root
    END DESC,
    CASE WHEN NOT descending THEN
      s.sort_value
    END,
    CASE WHEN NOT descending THEN
      s.root
    END OFFSET row_offset
  LIMIT row_limit;
END;
$read$;`, 'REVOKE ALL ON FUNCTION qa_roots_a_read_roots FROM PUBLIC;', `CREATE FUNCTION qa_roots_a_read_events (aggregate TEXT, root TEXT, row_limit INTEGER DEFAULT 1000)
  RETURNS TABLE
  (
    event_id UUID,
    event TEXT,
    version TEXT,
    event_body JSONB,
    recorded TIMESTAMPTZ,
    dead_lettered BOOLEAN
  )
  LANGUAGE plpgsql
  STABLE
  SET jit = OFF
  AS $read$
BEGIN
  RETURN QUERY
  SELECT
    l.event_id,
    l.event,
    l.version,
    l.event_body,
    pg_catalog.uuid_extract_timestamp (l.event_id),
    EXISTS
    (
      SELECT
      FROM
        consumer_queues AS q
      WHERE
        q.event_id = l.event_id
        AND q.consumer_dead_lettered_queued_event IS NOT NULL
    )
  FROM
    qa_roots_read_log AS l
  WHERE
    l.aggregate = normalize_lowercased_text (qa_roots_a_read_events.aggregate)
    AND l.root = qa_roots_a_read_events.root
  ORDER BY
    l.event_id
  LIMIT row_limit;
END;
$read$;`, 'REVOKE ALL ON FUNCTION qa_roots_a_read_events FROM PUBLIC;'];

// A read, `repetitions` times, in milliseconds each. The time includes the plan, as for a call
// of a function with new arguments.
const rootsReadFunction = `CREATE FUNCTION qa_micro_roots_read (statement TEXT, repetitions INTEGER)
  RETURNS DOUBLE PRECISION[]
  LANGUAGE plpgsql
  AS $micro$
DECLARE
  started TIMESTAMPTZ;
  times DOUBLE PRECISION[] := '{}';
BEGIN
  FOR repetition IN 1 .. repetitions LOOP
    started := pg_catalog.clock_timestamp();
    EXECUTE statement;
    times := times || (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000)::DOUBLE PRECISION;
  END LOOP;
  RETURN times;
END;
$micro$;
REVOKE ALL ON FUNCTION qa_micro_roots_read FROM PUBLIC;`;

// Autovacuum is off on the scratch tables, so it does not run at random times in a round.
async function rootsAutovacuumOff(client, pattern)
{
  const { rows } = await client.query("SELECT\n  c.relname\nFROM\n  pg_catalog.pg_class AS c\nWHERE\n  c.relname LIKE $1\n  AND c.relkind = 'r'\n  AND c.relnamespace = 'public'::REGNAMESPACE;", [pattern]);
  for (const { relname } of rows) await client.query(`ALTER TABLE ${relname} SET (autovacuum_enabled = OFF);`);
}

// The read log of `size` events, as a copy of the log with its primary key only: the largest
// aggregate has 40 % of the events, with a short-lived and a long-lived root (see above). The
// roots step and the aggregates step read the same log.
async function rootsReadLog(client, table, size)
{
  // The copy of the log is unlogged, so the seed writes no WAL. A read is the same.
  await client.query(`CREATE UNLOGGED TABLE ${table}
(
  LIKE log INCLUDING DEFAULTS INCLUDING CONSTRAINTS
)
WITH ( autovacuum_enabled = OFF);`);
  await client.query(`INSERT INTO ${table} (event_id, aggregate, root, event, version, event_body)
SELECT
  pg_catalog.uuidv7 (INTERVAL '1 second' * ((s.n - $2::BIGINT - 1) * $3::DOUBLE PRECISION)),
  ($1::TEXT[])[s.a + 1],
  CASE s.special
  WHEN 'long' THEN
    $6::TEXT
  WHEN 'short' THEN
    $7::TEXT
  ELSE
    pg_catalog.md5(s.a || '/' || s.root_number)::UUID::TEXT
  END,
  CASE WHEN s.n / $4::BIGINT % $5::BIGINT = 0 THEN
    'created'
  ELSE
    'updated'
  END,
  '1.0',
  pg_catalog.jsonb_build_object('n', s.n, 'status', 'open', 'note', pg_catalog.repeat('x', 80))
FROM
(
  SELECT
    t.n,
    t.special,
    CASE WHEN t.special IS NOT NULL
      OR t.n % 5 < 2 THEN
      0
    ELSE
      1 + t.n % 57 % 19
    END AS a,
    t.n % $4::BIGINT + $4::BIGINT * (t.n / ($4::BIGINT * $5::BIGINT)) AS root_number
  FROM
  (
    SELECT
      n,
      CASE WHEN n % ($2::BIGINT / 50) = 17 THEN
        'long'
      WHEN n BETWEEN $2::BIGINT / 2 AND $2::BIGINT / 2 + 99
        AND n % 20 = 3 THEN
        'short'
      END AS special
    FROM
      pg_catalog.generate_series(1, $2::BIGINT) AS n
  ) AS t
) AS s;`, [rootsAggregates, size, 31536000 / size, rootsReadWindow, size / rootsReadRoots, rootsLong, rootsShort]);
  await client.query(`ALTER TABLE ${table}
  ADD PRIMARY KEY (event_id);`);
  await client.query(`VACUUM (FREEZE, ANALYZE) ${table};`);
}

// The reads of the variants on a log of `size` events. A is the reads of the lineage before RFC
// 0055 on a copy of the log with no index on the aggregate and the root. D reads its roots as C
// does, so only its timeline is measured.
async function rootsReads(client, size, measuredRounds)
{
  const perRoot = size / rootsReadRoots;
  const largest = rootsAggregates[0];
  const built = performance.now();
  await client.query("SET work_mem = '256MB';");
  await client.query("SET maintenance_work_mem = '256MB';");
  await rootsReadLog(client, 'qa_roots_read_log', size);
  // B from the log; C and D from B. The minimum and the maximum of a UUID are taken on its
  // text, which sorts in the same order in the C collation.
  for (const [name, variant] of [['qa_roots_read_b', 'b'], ['qa_roots_read_c', 'c'], ['qa_roots_read_d', 'd']])
  {
    const { create, indexes } = rootsTables(name, variant, true);
    for (const statement of create) await client.query(statement);
    if (variant === 'b') await client.query(`INSERT INTO qa_roots_read_b (aggregate, root, first_event_id, last_event_id, last_event, event_count)
SELECT
  g.aggregate,
  g.root,
  g.first_event_id,
  g.last_event_id,
  (
    SELECT
      l.event
    FROM
      qa_roots_read_log AS l
    WHERE
      l.event_id = g.last_event_id
  ), g.event_count
FROM
(
  SELECT
    l.aggregate,
    l.root,
    pg_catalog.min(l.event_id::TEXT COLLATE "C")::UUID AS first_event_id,
    pg_catalog.max(l.event_id::TEXT COLLATE "C")::UUID AS last_event_id,
    pg_catalog.count(*) AS event_count
  FROM
    qa_roots_read_log AS l
  GROUP BY
    l.aggregate,
    l.root
) AS g;`);
    else await client.query(`INSERT INTO ${name}
SELECT
  *
FROM
  qa_roots_read_b;`);
    if (variant === 'd') await client.query("INSERT INTO qa_roots_read_d_events (aggregate, root, event_id)\nSELECT\n  aggregate,\n  root,\n  event_id\nFROM\n  qa_roots_read_log;");
    for (const statement of indexes) await client.query(statement);
  }
  await rootsAutovacuumOff(client, 'qa\\_roots\\_read\\_%');
  await client.query("VACUUM (FREEZE, ANALYZE) qa_roots_read_b,\nqa_roots_read_c,\nqa_roots_read_d,\nqa_roots_read_d_events;");
  await client.query("RESET work_mem;");
  await client.query("RESET maintenance_work_mem;");
  const buildSeconds = (performance.now() - built) / 1000;
  const { rows: [counts] } = await client.query("SELECT\n  pg_catalog.count(*) FILTER (WHERE aggregate = $1) AS largest,\n  pg_catalog.count(*) AS roots\nFROM\n  qa_roots_read_b;", [largest]);
  const roots = Number(counts.largest);
  // A typical root of the largest aggregate, from the middle of the log.
  const { rows: [{ root: typical }] } = await client.query("SELECT\n  root\nFROM\n  qa_roots_read_b\nWHERE\n  aggregate = $1\n  AND event_count = $2\nORDER BY\n  first_event_id OFFSET $3\nLIMIT 1;", [largest, perRoot, Math.floor(roots / 2)]);
  // Page 100 starts after row 2475: the key of that row is the cursor of a keyset page.
  const cursor = async column => (await client.query(`SELECT
  ${column} AS cursor
FROM
  qa_roots_read_b
WHERE
  aggregate = $1
ORDER BY
  ${column} DESC OFFSET 2474
LIMIT 1;`, [largest])).rows[0].cursor;
  const cursors = { last_event_id: await cursor('last_event_id'), first_event_id: await cursor('first_event_id') };
  const page = (table, column, keyset) => `SELECT
  r.root,
  r.last_event,
  pg_catalog.uuid_extract_timestamp (r.first_event_id) AS created,
  pg_catalog.uuid_extract_timestamp (r.last_event_id) AS updated
FROM
  ${table} AS r
WHERE
  r.aggregate = '${largest}'${keyset ? `\n  AND r.${column} < '${cursors[column]}'` : ''}
ORDER BY
  r.${column} DESC
LIMIT 25;`;
  const timelineColumns = `l.event_id,
  l.event,
  l.version,
  l.event_body,
  pg_catalog.uuid_extract_timestamp (l.event_id) AS recorded,
  EXISTS (
    SELECT
    FROM
      consumer_queues AS q
    WHERE
      q.event_id = l.event_id
      AND q.consumer_dead_lettered_queued_event IS NOT NULL) AS dead_lettered`;
  // B and C read the log between the first and the last event ID of the root.
  const range = (table, root) => `SELECT
  ${timelineColumns}
FROM
  ${table} AS r
  JOIN qa_roots_read_log AS l ON l.event_id BETWEEN r.first_event_id AND r.last_event_id
    AND l.aggregate = r.aggregate
    AND l.root = r.root
WHERE
  r.aggregate = '${largest}'
  AND r.root = '${root}'
ORDER BY
  l.event_id
LIMIT 1000;`;
  const joined = root => `SELECT
  ${timelineColumns}
FROM
  qa_roots_read_d_events AS e
  JOIN qa_roots_read_log AS l ON l.event_id = e.event_id
WHERE
  e.aggregate = '${largest}'
  AND e.root = '${root}'
ORDER BY
  e.event_id
LIMIT 1000;`;
  const count = table => `SELECT\n  pg_catalog.count(*) AS roots\nFROM\n  ${table}\nWHERE\n  aggregate = '${largest}';`;
  const lineage = (sort, offset) => `SELECT\n  *\nFROM\n  qa_roots_a_read_roots ('${largest}', '${sort}', TRUE, ${offset}, 25);`;
  const timeline = root => ({ a: `SELECT\n  *\nFROM\n  qa_roots_a_read_events ('${largest}', '${root}', 1000);`, b: range('qa_roots_read_b', root),
    c: range('qa_roots_read_c', root), d: joined(root) });
  const cases = {
    roots_updated_first: { a: lineage('updated', 0), b: page('qa_roots_read_b', 'last_event_id', false), c: page('qa_roots_read_c', 'last_event_id', false) },
    roots_updated_page_100: { a: lineage('updated', 2475), b: page('qa_roots_read_b', 'last_event_id', true), c: page('qa_roots_read_c', 'last_event_id', true) },
    roots_created_first: { a: lineage('created', 0), b: page('qa_roots_read_b', 'first_event_id', false), c: page('qa_roots_read_c', 'first_event_id', false) },
    roots_created_page_100: { a: lineage('created', 2475), b: page('qa_roots_read_b', 'first_event_id', true), c: page('qa_roots_read_c', 'first_event_id', true) },
    roots_count: { b: count('qa_roots_read_b'), c: count('qa_roots_read_c') },
    timeline_short: timeline(rootsShort),
    timeline_typical: timeline(typical),
    timeline_long: timeline(rootsLong),
  };
  const expected = { timeline_short: 5, timeline_typical: perRoot, timeline_long: 50 };
  // The first pass checks that every design gives the same rows, and warms the cache.
  const checked = {};
  for (const [name, designs] of Object.entries(cases))
  {
    const results = {};
    for (const [design, statement] of Object.entries(designs)) results[design] = (await client.query(statement)).rows;
    let keys;
    if (name === 'roots_count') keys = Object.values(results).map(rows => String(rows[0].roots));
    else if (name.startsWith('roots_')) keys = Object.values(results).map(rows => rows.map(row => row.root).join(','));
    else keys = Object.values(results).map(rows => rows.map(row => row.event_id).join(','));
    const lengths = Object.values(results).map(rows => rows.length);
    const length = name === 'roots_count' ? 1 : expected[name] ?? 25;
    if (new Set(keys).size !== 1 || lengths.some(value => value !== length)) throw new Error(`roots: the designs of ${name} at ${size} disagree, or do not return ${length} rows: ${JSON.stringify(lengths)}`);
    if (results.a && name.startsWith('roots_') && Number(results.a[0].total_count) !== roots) throw new Error(`roots: the lineage counts ${results.a[0].total_count} roots, not ${roots}`);
    checked[name] = length;
  }
  const times = Object.fromEntries(Object.entries(cases).map(([name, designs]) => [name, Object.fromEntries(Object.keys(designs).map(design => [design, []]))]));
  for (let round = 0; round < measuredRounds; round++)
  {
    for (const [name, designs] of Object.entries(cases))
    {
      const keys = Object.keys(designs);
      for (let index = 0; index < keys.length; index++)
      {
        const design = keys[(index + round) % keys.length];
        // A read of the projections takes about a millisecond, so each round takes the median
        // of 21. A read of the lineage scans the log, once.
        const { times: measured } = (await client.query("SELECT\n  qa_micro_roots_read ($1, $2) AS times;", [designs[design].replace(/;$/u, ''), design === 'a' ? 1 : 21])).rows[0];
        times[name][design].push(at(measured, 0.5));
      }
    }
  }
  const plans = {};
  for (const [name, designs] of Object.entries(cases))
  {
    for (const [design, statement] of Object.entries(designs))
    {
      if (design !== 'a') plans[`${name}_${design}`] = planSummary((await client.query(`EXPLAIN ( ANALYZE, BUFFERS, FORMAT JSON) ${statement.replace(/;$/u, '')};`)).rows[0]['QUERY PLAN'][0]);
    }
  }
  const { rows: [sizes] } = await client.query(`SELECT
  pg_catalog.pg_total_relation_size('qa_roots_read_log') / 1048576 AS log_mb,
  pg_catalog.pg_total_relation_size('qa_roots_read_b') / 1048576 AS b_mb,
  (
    SELECT
      pg_catalog.sum(pg_catalog.pg_total_relation_size(relid))
    FROM
      pg_catalog.pg_partition_tree ('qa_roots_read_c')
  ) / 1048576 AS c_mb,
  (
    SELECT
      pg_catalog.sum(pg_catalog.pg_total_relation_size(relid))
    FROM
      pg_catalog.pg_partition_tree ('qa_roots_read_d_events')
  ) / 1048576 AS d_events_mb;`);
  await client.query("DROP TABLE qa_roots_read_log, qa_roots_read_b, qa_roots_read_c, qa_roots_read_d, qa_roots_read_d_events;");
  const report = Object.fromEntries(Object.entries(times).map(([name, designs]) => [name, Object.fromEntries(Object.entries(designs).map(([design, values]) =>
    [design, { median_ms: at(values, 0.5), min_ms: Math.min(...values), max_ms: Math.max(...values) }]))]));
  return { log_events: size, events_per_root: perRoot, roots_largest_aggregate: roots, roots_all: Number(counts.roots), typical_root: typical,
    build_seconds: buildSeconds, measured_rounds: measuredRounds, sizes_mb: Object.fromEntries(Object.entries(sizes).map(([key, value]) => [key, Number(value)])),
    rows_checked: checked, reads: report, plans, raw: times };
}

// The appends of other aggregates while a new aggregate gets its partition (C, D). `none` adds
// no partition, `create` creates it in a transaction of its own, `create_hold` keeps that
// transaction open for 100 ms more, as a registration does until its commit, and `attach`
// creates the table alone and then attaches it.
async function rootsPartitionDdl(client, kind, variant, aggregate, suffix)
{
  const parents = variant === 'd' ? ['qa_roots_append_d', 'qa_roots_append_d_events'] : [`qa_roots_append_${variant}`];
  if (kind === 'attach')
  {
    for (const parent of parents) await client.query(`CREATE TABLE ${parent}_${suffix}
(
  LIKE ${parent}_p0 INCLUDING ALL
);`);
  }
  const clock = async () => Number((await client.query("SELECT\n  (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp()) * 1000)::DOUBLE PRECISION AS at;")).rows[0].at);
  const from = await clock();
  await client.query("BEGIN;");
  for (const parent of parents)
  {
    if (kind === 'attach') await client.query(`ALTER TABLE ${parent} ATTACH PARTITION ${parent}_${suffix}
FOR VALUES IN ('${aggregate}');`);
    else await client.query(rootsPartition(parent, suffix, aggregate));
  }
  if (kind === 'create_hold') await client.query("SELECT\n  pg_catalog.pg_sleep(0.1);");
  await client.query("COMMIT;");
  const to = await clock();
  return { from, to, ms: to - from };
}

// Variant E of the roots projection, as built (RFC 0055): the kernel trigger project_aggregates
// and the two reads of the lineage on the projection aggregates. The appends go to copies of
// the log, as in the roots step: `none` and `control` have no trigger, and `e` has the kernel
// trigger, which writes the real projection. A contract for each of the 20 aggregates creates
// its partition, as a registration does. The projection starts with the seed of the roots
// step: 250,000 roots of 4 events.
const aggregatesDesigns = ['none', 'control', 'e'];
// A batch is 100 appends in one transaction, as an append batch of 100 items, which appends
// each item with its own insert (RFC 0052).
const aggregatesKinds = { single: 1, batch: 100 };

// One design for `operations` appends, with a commit after each `batch` appends. Step n always
// gives the same aggregate and root, as in the roots step, so each design writes the same
// sequence.
const aggregatesProcedure = `CREATE PROCEDURE qa_micro_aggregates (design TEXT, first_step INTEGER, operations INTEGER, batch INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  names TEXT[] := ARRAY[${rootsAggregates.map(aggregate => `'${aggregate}'`).join(', ')}];
  body JSONB := pg_catalog.jsonb_build_object('status', 'open', 'note', pg_catalog.repeat('x', 100));
  started TIMESTAMPTZ;
  appended_aggregate TEXT;
  appended_root TEXT;
  step INTEGER := first_step;
BEGIN
  started := pg_catalog.clock_timestamp();
  WHILE step < first_step + operations LOOP
    appended_aggregate := names[step % ${rootsAggregates.length} + 1];
    appended_root := pg_catalog.md5('w' || (step % ${rootsWindow} + ${rootsWindow} * (step / ${rootsWindow * rootsEvents})))::UUID::TEXT;
    CASE design
${aggregatesDesigns.map(design => `    WHEN '${design}' THEN
      INSERT INTO qa_aggregates_log_${design} (aggregate, root, event, version, event_body)
        VALUES (appended_aggregate, appended_root, 'qa event', '1.0', body);`).join('\n')}
    END CASE;
    step := step + 1;
    IF (step - first_step) % batch = 0 THEN
      COMMIT;
    END IF;
  END LOOP;
  COMMIT;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / GREATEST (operations, 1);
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_aggregates FROM PUBLIC;`;

// The reads of E on a log of `size` events: the lineage's reads, copied onto a copy of the log
// and a projection of it with the same partitions and key. The first page and page 100 of the
// roots of the largest aggregate, by keyset, and the timeline of a short-lived, a typical and
// a long-lived root. The first pass checks each read against the log.
async function aggregatesReads(client, size, measuredRounds)
{
  const perRoot = size / rootsReadRoots;
  const largest = rootsAggregates[0];
  const built = performance.now();
  await client.query("SET work_mem = '256MB';");
  await client.query("SET maintenance_work_mem = '256MB';");
  await rootsReadLog(client, 'qa_aggregates_read_log', size);
  await client.query("CREATE TABLE qa_aggregates_read_e\n(\n  aggregate TEXT NOT NULL,\n  root TEXT NOT NULL,\n  event_id UUID NOT NULL\n)\nPARTITION BY LIST (aggregate);");
  for (const [index, aggregate] of rootsAggregates.entries()) await client.query(rootsPartition('qa_aggregates_read_e', `p${index}`, aggregate, true));
  await client.query("INSERT INTO qa_aggregates_read_e (aggregate, root, event_id)\nSELECT\n  aggregate,\n  root,\n  event_id\nFROM\n  qa_aggregates_read_log;");
  await client.query("ALTER TABLE qa_aggregates_read_e\n  ADD PRIMARY KEY (aggregate, root, event_id);");
  await rootsAutovacuumOff(client, 'qa\\_aggregates\\_read\\_%');
  await client.query("VACUUM (FREEZE, ANALYZE) qa_aggregates_read_e;");
  await client.query("RESET work_mem;");
  await client.query("RESET maintenance_work_mem;");
  const buildSeconds = (performance.now() - built) / 1000;
  // The reads of the lineage, with the copies in place of the log and the projection.
  for (const [signature, name] of [['aggregate_read_roots(TEXT,TEXT,BOOLEAN,INTEGER)', 'aggregate_read_roots'], ['aggregate_read_events(TEXT,TEXT,INTEGER)', 'aggregate_read_events']])
  {
    const { definition } = (await client.query("SELECT\n  pg_catalog.pg_get_functiondef($1::REGPROCEDURE) AS definition;", [signature])).rows[0];
    if ((definition.match(/\blog AS l\b/gu) ?? []).length !== 1 || !/\baggregates AS a\b/u.test(definition)) throw new Error(`${name} changed: update the aggregates step`);
    const copy = name.replace('aggregate_', 'qa_aggregates_e_');
    await client.query(definition.replaceAll(name, copy).replace(/\blog AS l\b/u, 'qa_aggregates_read_log AS l').replaceAll(/\baggregates AS a\b/gu, 'qa_aggregates_read_e AS a'));
    await client.query(`REVOKE ALL ON FUNCTION ${copy} FROM PUBLIC;`);
  }
  // The roots of the largest aggregate, a typical root from the middle of the log, and the
  // cursor of page 100: the root before it, which is root 2475.
  const { rows: [{ roots: counted }] } = await client.query("SELECT\n  pg_catalog.count(DISTINCT e.root) AS roots\nFROM\n  qa_aggregates_read_e AS e\nWHERE\n  e.aggregate = $1;", [largest]);
  const roots = Number(counted);
  const typical = (await client.query(`SELECT
  r.root
FROM
(
  SELECT
    e.root,
    pg_catalog.count(*) AS events,
    pg_catalog.min(e.event_id::TEXT COLLATE "C") AS first_event_id
  FROM
    qa_aggregates_read_e AS e
  WHERE
    e.aggregate = $1
  GROUP BY
    e.root
) AS r
WHERE
  r.events = $2
ORDER BY
  r.first_event_id OFFSET $3
LIMIT 1;`, [largest, perRoot, Math.floor(roots / 2)])).rows[0]?.root;
  const cursor = (await client.query("SELECT\n  e.root\nFROM\n  qa_aggregates_read_e AS e\nWHERE\n  e.aggregate = $1\nGROUP BY\n  e.root\nORDER BY\n  e.root OFFSET 2474\nLIMIT 1;", [largest])).rows[0]?.root;
  if (!typical || !cursor) throw new Error(`aggregates: no typical root or no page 100 at ${size}, of ${roots} roots`);
  const page = after => `SELECT\n  *\nFROM\n  qa_aggregates_e_read_roots ('${largest}'${after ? `, '${after}'` : ''});`;
  const timeline = root => `SELECT\n  *\nFROM\n  qa_aggregates_e_read_events ('${largest}', '${root}', 1000);`;
  const cases = { roots_first: page(null), roots_page_100: page(cursor), timeline_short: timeline(rootsShort), timeline_typical: timeline(typical), timeline_long: timeline(rootsLong) };
  // The expected rows, from the copy of the log alone: the roots of each page, with their last
  // event and their first and last event time, and the event IDs of each timeline.
  const expectedRoots = async after => (await client.query(`SELECT
  g.root,
  (
    SELECT
      l.event
    FROM
      qa_aggregates_read_log AS l
    WHERE
      l.event_id = g.last_event_id
  ) AS last_event,
  pg_catalog.uuid_extract_timestamp (g.first_event_id) AS created,
  pg_catalog.uuid_extract_timestamp (g.last_event_id) AS updated
FROM
(
  SELECT
    l.root,
    pg_catalog.min(l.event_id::TEXT COLLATE "C")::UUID AS first_event_id,
    pg_catalog.max(l.event_id::TEXT COLLATE "C")::UUID AS last_event_id
  FROM
    qa_aggregates_read_log AS l
  WHERE
    l.aggregate = $1
    AND ($2::TEXT IS NULL OR l.root > $2::TEXT)
  GROUP BY
    l.root
  ORDER BY
    l.root
  LIMIT 25
) AS g
ORDER BY
  g.root;`, [largest, after])).rows;
  const expectedTimeline = async root => (await client.query("SELECT\n  l.event_id\nFROM\n  qa_aggregates_read_log AS l\nWHERE\n  l.aggregate = $1\n  AND l.root = $2\nORDER BY\n  l.event_id;", [largest, root])).rows.map(row => row.event_id);
  const expected = { roots_first: await expectedRoots(null), roots_page_100: await expectedRoots(cursor), timeline_short: await expectedTimeline(rootsShort),
    timeline_typical: await expectedTimeline(typical), timeline_long: await expectedTimeline(rootsLong) };
  const lengths = { roots_first: 25, roots_page_100: 25, timeline_short: 5, timeline_typical: perRoot, timeline_long: 50 };
  const checked = {};
  for (const [name, statement] of Object.entries(cases))
  {
    const rows = (await client.query(statement)).rows;
    const actual = name.startsWith('roots_') ? rows.map(row => ({ root: row.root, last_event: row.last_event, created: row.created, updated: row.updated })) : rows.map(row => row.event_id);
    if (rows.length !== lengths[name] || JSON.stringify(actual) !== JSON.stringify(expected[name])) throw new Error(`aggregates: ${name} at ${size} does not return the ${lengths[name]} rows of the log: ${JSON.stringify(actual).slice(0, 500)}`);
    checked[name] = rows.length;
  }
  const times = Object.fromEntries(Object.keys(cases).map(name => [name, []]));
  for (let round = 0; round < measuredRounds; round++)
  {
    for (const [name, statement] of Object.entries(cases))
    {
      const { times: measured } = (await client.query("SELECT\n  qa_micro_roots_read ($1, $2) AS times;", [statement.replace(/;$/u, ''), 21])).rows[0];
      times[name].push(at(measured, 0.5));
    }
  }
  // The plan of a call shows the function only, but its buffers include those of the reads
  // in it.
  const plans = {};
  for (const [name, statement] of Object.entries(cases)) plans[name] = planSummary((await client.query(`EXPLAIN ( ANALYZE, BUFFERS, FORMAT JSON) ${statement.replace(/;$/u, '')};`)).rows[0]['QUERY PLAN'][0]);
  const { rows: [sizes] } = await client.query(`SELECT
  pg_catalog.pg_total_relation_size('qa_aggregates_read_log') / 1048576 AS log_mb,
  (
    SELECT
      pg_catalog.sum(pg_catalog.pg_total_relation_size(relid))
    FROM
      pg_catalog.pg_partition_tree ('qa_aggregates_read_e')
  ) / 1048576 AS e_mb;`);
  await client.query("DROP FUNCTION qa_aggregates_e_read_roots, qa_aggregates_e_read_events;");
  await client.query("DROP TABLE qa_aggregates_read_log, qa_aggregates_read_e;");
  const report = Object.fromEntries(Object.entries(times).map(([name, values]) => [name, { median_ms: at(values, 0.5), min_ms: Math.min(...values), max_ms: Math.max(...values) }]));
  return { log_events: size, events_per_root: perRoot, roots_largest_aggregate: roots, typical_root: typical, page_100_after: cursor, build_seconds: buildSeconds,
    measured_rounds: measuredRounds, sizes_mb: Object.fromEntries(Object.entries(sizes).map(([key, value]) => [key, Number(value)])), rows_checked: checked, reads: report, plans, raw: times };
}

// The sorted dead-letter list (RFC 0053). The seed writes to the real log and queue: one queue
// row for each event, so the event ID makes each order total. 0.5 % of the rows are open dead
// letters, 1 % are handled, and the rest are finalized. One group has half of the rows, and
// nine share the rest. One aggregate has 40 % of the rows. Five event names give many ties,
// and the roots are almost unique. The dead-lettered time is not in the event order.
const deadLetterGroups = Array.from({ length: 10 }, (_, index) => `qa-dl-g${index}`);
const deadLetterAggregates = Array.from({ length: 20 }, (_, index) => `qa-dl-a${index}`);
const deadLetterEvents = ['created', 'updated', 'paid', 'shipped', 'closed'];
const deadLetterChunk = 1000000;
const deadLetterFilters = { none: [null, null], large_group: [null, deadLetterGroups[0]], small_group: [null, deadLetterGroups[9]], large_aggregate: [deadLetterAggregates[0], null] };
// The reference, its control, and each other sort. The other columns run ascending only: a sort
// costs the same in both directions.
// Each `_serial` design calls a copy of the routine with no parallel workers (RFC 0053, "Change
// after smoke 3").
const deadLetterDesigns = { dead_lettered: ['dead lettered', false], control: ['dead lettered', false], dead_lettered_desc: ['dead lettered', true],
  aggregate: ['aggregate', false], root: ['root', false], event: ['event', false], consumer_group: ['consumer group', false],
  dead_lettered_serial: ['dead lettered', false, true], aggregate_serial: ['aggregate', false, true], root_serial: ['root', false, true],
  event_serial: ['event', false, true], consumer_group_serial: ['consumer group', false, true] };
// The copy of the lineage routine with no parallel workers. The rest of the routine is the same.
const deadLetterSerialFunction = () =>
{
  const source = readFileSync(new URL('../lineage/0083-consumer-queue-read-dead-letters.sql', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('CREATE FUNCTION consumer_queue_read_dead_letters'), source.lastIndexOf('$$;') + 3);
  if (!body.includes('  SET enable_incremental_sort = OFF\n')) throw new Error('dead-letter-sort: the lineage routine changed; update its serial copy');
  return body.replace('CREATE FUNCTION consumer_queue_read_dead_letters', 'CREATE OR REPLACE FUNCTION qa_micro_dead_letters_serial')
    .replace('  SET enable_incremental_sort = OFF\n', '  SET enable_incremental_sort = OFF\n  SET max_parallel_workers_per_gather = 0\n');
};
const deadLetterKeys = { 'dead lettered': 'q.consumer_dead_lettered_queued_event', aggregate: 'q.aggregate', root: 'e.root', event: 'e.event', 'consumer group': 'q.consumer_group_name' };
const deadLetterLimit = 1001;
const literal = value => value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`;

// The events n of (from, to], in parts of one million rows. The triggers are off, so the seed
// writes no projection and checks no contract.
async function deadLetterSeed(client, from, to)
{
  for (let low = from + 1; low <= to; low += deadLetterChunk)
  {
    const high = Math.min(low + deadLetterChunk - 1, to);
    await client.query("BEGIN;");
    await client.query("SET LOCAL session_replication_role = REPLICA;");
    await client.query(`WITH s AS
(
  SELECT
    n,
    n * 48271 % 2147483647 AS h
  FROM
    pg_catalog.generate_series($1::BIGINT, $2::BIGINT) AS n
),
e AS
(
  INSERT INTO log (event_id, aggregate, root, event, version, event_body)
  SELECT
    pg_catalog.uuidv7 (INTERVAL '1 millisecond' * 3 * (s.n - 10000001)),
    ($3::TEXT[])[ CASE WHEN s.h / 18 % 5 < 2 THEN
      1
    ELSE
      2 + s.h / 90 % 19
    END],
    'r' || s.n,
    ($5::TEXT[])[s.h / 1710 % 5 + 1],
    '1.0',
    pg_catalog.jsonb_build_object('n', s.n)
  FROM
    s
  ORDER BY
    s.n
  RETURNING
    event_id,
    aggregate,
    root
),
r AS
(
  SELECT
    e.event_id,
    e.aggregate,
    pg_catalog.substr(e.root, 2)::BIGINT AS n,
    pg_catalog.substr(e.root, 2)::BIGINT * 48271 % 2147483647 AS h,
    pg_catalog.uuid_extract_timestamp (e.event_id) AS t
  FROM
    e
)
  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event, consumer_dead_lettered_queued_event, consumer_handled_queued_event)
  SELECT
    ($4::TEXT[])[ CASE WHEN r.h % 2 = 0 THEN
      1
    ELSE
      2 + r.h / 2 % 9
    END],
    r.event_id,
    r.aggregate,
    CASE WHEN r.n % 2 = 0 THEN
      '00000000-0000-0000-0000-0000000000d1'::UUID
    ELSE
      '00000000-0000-0000-0000-0000000000d2'::UUID
    END,
    r.t,
    r.t,
    CASE WHEN r.n % 200 = 7
      OR r.n % 100 = 3 THEN
      NULL
    ELSE
      r.t
    END,
    CASE WHEN r.n % 200 = 7
      OR r.n % 100 = 3 THEN
      r.t + INTERVAL '1 second' * (r.h % 3600)
    END,
    CASE WHEN r.n % 100 = 3 THEN
      r.t + INTERVAL '1 second' * (r.h % 3600) + INTERVAL '1 hour'
    END
  FROM
    r
  ORDER BY
    r.event_id;`, [low, high, deadLetterAggregates, deadLetterGroups, deadLetterEvents]);
    await client.query("COMMIT;");
  }
  await client.query("VACUUM (FREEZE, ANALYZE) log,\nconsumer_queues;");
}

// The read of each design in each cell of one size: the rows, the plan, and the time. A round
// of a design is the median of its calls, and the calls of a round of the reference take about
// 500 ms.
async function deadLetterReads(client, size, rounds)
{
  const read = (handled, [aggregate, group], [column, descending, serial]) => `SELECT
  *
FROM
  ${serial ? 'qa_micro_dead_letters_serial' : 'consumer_queue_read_dead_letters'} (aggregate_filter => ${literal(aggregate)}, group_filter => ${literal(group)}, row_limit => ${deadLetterLimit}, handled_filter => ${handled}, sort_column => ${literal(column)}, descending => ${descending})`;
  const where = (handled, [aggregate, group]) => [handled ? 'q.consumer_handled_queued_event IS NOT NULL' : 'q.consumer_dead_lettered_queued_event IS NOT NULL\n  AND q.consumer_handled_queued_event IS NULL',
    ...aggregate === null ? [] : [`q.aggregate = ${literal(aggregate)}`], ...group === null ? [] : [`q.consumer_group_name = ${literal(group)}`]].join('\n  AND ');
  const names = Object.keys(deadLetterDesigns);
  const cells = {};
  for (const handled of [false, true])
  {
    for (const [filterName, filter] of Object.entries(deadLetterFilters))
    {
      const cell = `${size}m_${handled ? 'handled' : 'open'}_${filterName}`;
      const { rows: [{ count }] } = await client.query(`SELECT
  pg_catalog.count(*) AS count
FROM
  consumer_queues AS q
WHERE
  ${where(handled, filter)};`);
      // Each design returns the rows of a plain query on the tables, in the same order.
      const checked = {};
      for (const [design, [column, descending]] of Object.entries(deadLetterDesigns))
      {
        const direction = descending ? ' DESC' : '';
        const expected = (await client.query(`SELECT
  q.event_id
FROM
  consumer_queues AS q
  INNER JOIN log AS e ON e.event_id = q.event_id
WHERE
  ${where(handled, filter)}
ORDER BY
  ${deadLetterKeys[column]}${direction},
  q.event_id${direction}
LIMIT ${deadLetterLimit};`)).rows.map(row => row.event_id);
        const actual = (await client.query(`${read(handled, filter, [column, descending])};`)).rows.map(row => row.event_id);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`dead-letter-sort: ${cell} ${design} does not return the rows of the plain query`);
        checked[design] = actual.length;
      }
      // The plan of each design, from auto_explain, before the timed rounds.
      const plans = {};
      const notices = [];
      const listen = notice => notices.push(notice.message);
      client.on('notice', listen);
      try
      {
        for (const setting of ["LOAD 'auto_explain';", 'SET auto_explain.log_min_duration = 0;', 'SET auto_explain.log_nested_statements = ON;', 'SET auto_explain.log_analyze = ON;', 'SET auto_explain.log_buffers = ON;', "SET auto_explain.log_level = 'notice';", "SET client_min_messages = 'notice';"]) await client.query(setting);
        for (const [design, sort] of Object.entries(deadLetterDesigns))
        {
          notices.length = 0;
          await client.query(`${read(handled, filter, sort)};`);
          const notice = notices.find(message => message.includes('consumer_queues') && message.includes('Limit'));
          if (!notice) throw new Error(`dead-letter-sort: no plan was captured for ${cell} ${design}`);
          const { execution_ms: _, ...numbers } = planNumbers(notice);
          const duration = /duration: ([\d.]+) ms/u.exec(notice);
          plans[design] = { ...numbers, plan_call_ms: duration ? Number(duration[1]) : null, lines: notice.split('\n').filter(line => /Scan|Sort|Filter|Index Cond|Rows Removed|Buffers|Join|Gather|Workers|Limit|Hash/.test(line)).map(line => line.trim()) };
        }
      }
      finally
      {
        await client.query("RESET auto_explain.log_min_duration;");
        await client.query("RESET client_min_messages;");
        client.off('notice', listen);
      }
      // Three warm-up rounds of one call give the time of each design: the minimum of its calls.
      // From it comes a first number of calls for a round of 1200 ms. One more round of each
      // design with that number, not recorded, gives its real time, and the calls become the
      // first number times 1200 ms over that time, at least 3 and at most 2000. The control has
      // the calls of the reference. A round of a design is the median of its calls, so the ratios
      // do not depend on the number of calls. Each round records its real time and the quota
      // pause of the container (cgroup v2 cpu.stat), read outside the timed calls (RFC 0053,
      // "Change after smoke 2" and "Change after smoke 3").
      const time = async (design, repetitions) => at((await client.query("SELECT\n  qa_micro_roots_read ($1, $2) AS times;", [read(handled, filter, deadLetterDesigns[design]), repetitions])).rows[0].times, 0.5);
      const throttled = async () =>
      {
        const { rows: [{ stat }] } = await client.query("SELECT\n  pg_catalog.pg_read_file('/sys/fs/cgroup/cpu.stat', TRUE) AS stat;");
        const match = /throttled_usec (\d+)/u.exec(stat ?? '');
        return match ? Number(match[1]) : null;
      };
      const warm = Object.fromEntries(names.map(name => [name, Infinity]));
      for (let round = 0; round < 3; round++)
      {
        for (const design of balanced(names, round)) warm[design] = Math.min(warm[design], await time(design, 1));
      }
      const target = 1200;
      const bounded = value => Math.max(3, Math.min(2000, Math.ceil(value)));
      const first = Object.fromEntries(names.map(name => [name, bounded(target / Math.max(warm[name], 0.01))]));
      const trial = {};
      for (const design of balanced(names, 3))
      {
        const started = performance.now();
        await time(design, first[design]);
        trial[design] = performance.now() - started;
      }
      const calibrated = Object.fromEntries(names.map(name => [name, bounded(first[name] * target / Math.max(trial[name], 0.01))]));
      const repetitions = Object.fromEntries(names.map(name => [name, calibrated[name === 'control' ? 'dead_lettered' : name]]));
      const measured = Math.max(...Object.values(warm)) <= 500 ? rounds : rounds / 2;
      const times = Object.fromEntries(names.map(name => [name, []]));
      const roundMs = Object.fromEntries(names.map(name => [name, []]));
      const throttledUs = Object.fromEntries(names.map(name => [name, []]));
      for (let round = 0; round < measured; round++)
      {
        for (const design of balanced(names, round))
        {
          const before = await throttled();
          const started = performance.now();
          times[design].push(await time(design, repetitions[design]));
          roundMs[design].push(performance.now() - started);
          const after = await throttled();
          throttledUs[design].push(before === null || after === null ? null : after - before);
        }
      }
      const designs = Object.fromEntries(names.map(name =>
      {
        const ratios = times[name].map((value, round) => value / times.dead_lettered[round]);
        return [name, { median_ms: at(times[name], 0.5), p25_ms: at(times[name], 0.25), p75_ms: at(times[name], 0.75), min_ms: Math.min(...times[name]), max_ms: Math.max(...times[name]),
          over_reference_median: at(ratios, 0.5), over_reference_p25: at(ratios, 0.25), over_reference_p75: at(ratios, 0.75), warm_up_min_ms: warm[name], calls: repetitions[name],
          round_ms_min: Math.min(...roundMs[name]), round_ms_median: at(roundMs[name], 0.5), throttled_rounds: throttledUs[name].some(value => value === null) ? null : throttledUs[name].filter(value => value > 0).length,
          throttled_us_max: throttledUs[name].some(value => value === null) ? null : Math.max(...throttledUs[name]), plan: plans[name] }];
      }));
      cells[cell] = { handled, filter: filterName, matching_rows: Number(count), rows_checked: checked, repetitions, rounds: measured,
        control_valid: designs.control.over_reference_median >= 0.98 && designs.control.over_reference_median <= 1.02, designs, raw: { times, round_ms: roundMs, throttled_us: throttledUs } };
    }
  }
  return cells;
}

// The sequential event ID (RFC 0056), step 1. Part a, the ID alone: uuidv7 () against
// nextval () of a sequence with a cache of 1 and of 32, in 1 session and in 8 sessions at the
// same time. A cache of 32 breaks the order rule of ADR B02, so it is a reference only. Part b,
// the insert: each append writes a copy of the log, of the projection aggregates and of
// consumer_queues, each with the indexes of the lineage. The keys are a UUIDv7 (now), a BIGINT
// with the time from clock_timestamp () (option B) or from transaction_timestamp (), and a
// BIGINT with a UUID too (option C). The copies have no foreign keys and no triggers, the same
// for each design. Each design starts with the same 1,000,000 events, and the tables are not
// emptied between the rounds, so the keys are in indexes of a real depth.
const eventIdMakeDesigns = ['uuidv7', 'control', 'nextval_1', 'nextval_32', 'nextval_numeric'];
const eventIdMakeOperations = 1000000;
const eventIdSessions = 8;
const eventIdAppendDesigns = ['uuid', 'control', 'bigint_clock', 'bigint_xact', 'bigint_uuid', 'numeric_int', 'numeric_frac'];
const eventIdKinds = { single: 1, batch: 100 };
const eventIdAppendOperations = 10000;
const eventIdSeed = 1000000;
const eventIdGroup = 'qa-event-id';
const eventIdConsumer = '00000000-0000-0000-0000-0000000000e1';
// A design with a number key: BIGINT, or NUMERIC (issue #4 of GitHub, RFC 0056 "NUMERIC event
// ID"). The NUMERIC key gets its integers from a BIGINT sequence too.
const eventIdBigint = design => design.startsWith('bigint') || design.startsWith('numeric');
const eventIdNumeric = design => design.startsWith('numeric');

// The fractional positions of numeric_frac: a batch of `count` items after an integer, as the
// rule of the backlog allocates them (qa/backlog.js). Only the digits after the point.
const eventIdFractions = count =>
{
  const out = [];
  let after = '0';
  for (let index = 0; index < count; index++) out.push((after = between(after, '1')).slice(2));
  return out;
};

// The positions of numeric_frac for the events of `numbers` (event_id, number in UUID order).
// In each tenth block of 100 events, the events after the first of the block are a batch of 99
// at fractional positions after it (4, 4.1 ... 4.9, 4.91 ... 4.99, 4.991 ...). The 999 events
// after the middle event are one batch of 999, which goes to 111 decimals. About 10 % of the
// events have a fractional position. The other events have integers, in order. The times stay in
// the order of the positions.
function eventIdPositions(numbers, target, events)
{
  const middle = events / 2 + 1;
  return [`CREATE UNLOGGED TABLE ${target} WITH
(
  autovacuum_enabled = OFF
) AS
WITH kinds AS
(
  SELECT
    n.event_id,
    n.number,
    CASE WHEN n.number > $3::BIGINT
    AND n.number <= $3::BIGINT + 999 THEN
      'large'
    WHEN (n.number - 1) / 100 % 10 = 9
    AND (n.number - 1) % 100 > 0 THEN
      'small'
    END AS kind
  FROM
    ${numbers} AS n
),
counted AS
(
  SELECT
    k.event_id,
    k.number,
    k.kind,
    pg_catalog.sum(CASE WHEN k.kind IS NULL THEN 1 ELSE 0 END) OVER (ORDER BY k.number) AS whole
  FROM
    kinds AS k
)
SELECT
  c.event_id,
  c.number,
  CASE c.kind
  WHEN 'small' THEN
    (c.whole || '.' || ($1::TEXT[])[(c.number - 1) % 100])::NUMERIC
  WHEN 'large' THEN
    (c.whole || '.' || ($2::TEXT[])[c.number - $3::BIGINT])::NUMERIC
  ELSE
    c.whole::NUMERIC
  END AS position
FROM
  counted AS c;`, [eventIdFractions(99), eventIdFractions(999), middle]];
}

const eventIdMakeProcedure = `CREATE PROCEDURE qa_micro_event_id_make (design TEXT, operations INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  started TIMESTAMPTZ;
  made_uuid UUID;
  made_number BIGINT;
  made_numeric NUMERIC;
BEGIN
  started := pg_catalog.clock_timestamp();
  IF design IN ('uuidv7', 'control') THEN
    FOR step IN 1 .. operations LOOP
      made_uuid := pg_catalog.uuidv7 ();
    END LOOP;
  ELSIF design = 'nextval_1' THEN
    FOR step IN 1 .. operations LOOP
      made_number := pg_catalog.nextval('qa_event_id_cache_1');
    END LOOP;
  ELSIF design = 'nextval_32' THEN
    FOR step IN 1 .. operations LOOP
      made_number := pg_catalog.nextval('qa_event_id_cache_32');
    END LOOP;
  ELSIF design = 'nextval_numeric' THEN
    FOR step IN 1 .. operations LOOP
      made_numeric := pg_catalog.nextval('qa_event_id_cache_1')::NUMERIC;
    END LOOP;
  ELSE
    RAISE EXCEPTION 'unknown design %', design;
  END IF;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / operations;
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_event_id_make FROM PUBLIC;`;

// One append of a design: the ID, then one insert in each copy. The number of option B is
// made at the same place as the UUID now, after the aggregate lock in the real path.
function eventIdAppend(design)
{
  const values = "appended_aggregate, appended_root, 'qa event', '1.0', body";
  if (!eventIdBigint(design)) return `      made_uuid := pg_catalog.uuidv7 ();
      INSERT INTO qa_event_id_log_${design} (event_id, aggregate, root, event, version, event_body)
        VALUES (made_uuid, ${values});
      INSERT INTO qa_event_id_aggregates_${design} (aggregate, root, event_id)
        VALUES (appended_aggregate, appended_root, made_uuid);
      INSERT INTO qa_event_id_queue_${design} (consumer_group_name, event_id, aggregate)
        VALUES ('${eventIdGroup}', made_uuid, appended_aggregate);`;
  const time = design === 'bigint_xact' ? 'pg_catalog.transaction_timestamp()' : 'pg_catalog.clock_timestamp()';
  const uuid = design === 'bigint_uuid';
  if (eventIdNumeric(design)) return `      made_numeric := pg_catalog.nextval('qa_event_id_sequence_${design}')::NUMERIC;
      INSERT INTO qa_event_id_log_${design} (event_id, recorded_at, aggregate, root, event, version, event_body)
        VALUES (made_numeric, ${time}, ${values});
      INSERT INTO qa_event_id_aggregates_${design} (aggregate, root, event_id)
        VALUES (appended_aggregate, appended_root, made_numeric);
      INSERT INTO qa_event_id_queue_${design} (consumer_group_name, event_id, aggregate)
        VALUES ('${eventIdGroup}', made_numeric, appended_aggregate);`;
  return `      made_number := pg_catalog.nextval('qa_event_id_sequence_${design}');
      INSERT INTO qa_event_id_log_${design} (event_id, recorded_at, ${uuid ? 'event_uuid, ' : ''}aggregate, root, event, version, event_body)
        VALUES (made_number, ${time}, ${uuid ? 'pg_catalog.uuidv7 (), ' : ''}${values});
      INSERT INTO qa_event_id_aggregates_${design} (aggregate, root, event_id)
        VALUES (appended_aggregate, appended_root, made_number);
      INSERT INTO qa_event_id_queue_${design} (consumer_group_name, event_id, aggregate)
        VALUES ('${eventIdGroup}', made_number, appended_aggregate);`;
}

// One design for `operations` appends, with a commit after each `batch` appends. Step n always
// gives the same aggregate and root, as in the aggregates step, so each design writes the same
// sequence.
const eventIdAppendProcedure = `CREATE PROCEDURE qa_micro_event_id_append (design TEXT, first_step INTEGER, operations INTEGER, batch INTEGER, INOUT microseconds DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  names TEXT[] := ARRAY[${rootsAggregates.map(aggregate => `'${aggregate}'`).join(', ')}];
  body JSONB := pg_catalog.jsonb_build_object('status', 'open', 'note', pg_catalog.repeat('x', 100));
  started TIMESTAMPTZ;
  appended_aggregate TEXT;
  appended_root TEXT;
  made_uuid UUID;
  made_number BIGINT;
  made_numeric NUMERIC;
  step INTEGER := first_step;
BEGIN
  started := pg_catalog.clock_timestamp();
  WHILE step < first_step + operations LOOP
    appended_aggregate := names[step % ${rootsAggregates.length} + 1];
    appended_root := pg_catalog.md5('w' || (step % ${rootsWindow} + ${rootsWindow} * (step / ${rootsWindow * rootsEvents})))::UUID::TEXT;
    CASE design
${eventIdAppendDesigns.map(design => `    WHEN '${design}' THEN
${eventIdAppend(design)}`).join('\n')}
    END CASE;
    step := step + 1;
    IF (step - first_step) % batch = 0 THEN
      COMMIT;
    END IF;
  END LOOP;
  COMMIT;
  microseconds := EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - started) * 1000000 / GREATEST (operations, 1);
END;
$micro$;
REVOKE ALL ON PROCEDURE qa_micro_event_id_append FROM PUBLIC;`;

// The indexes of a table of the kernel or the lineage, on a copy. The column types of the copy
// decide the key type of each index. A failure names the index.
async function eventIdCopyIndexes(client, source, target, prefix)
{
  const { rows } = await client.query("SELECT\n  pg_catalog.pg_get_indexdef(i.indexrelid) AS definition\nFROM\n  pg_catalog.pg_index AS i\nWHERE\n  i.indrelid = $1::REGCLASS\nORDER BY\n  i.indexrelid;", [source]);
  const pattern = new RegExp(`^(CREATE (?:UNIQUE )?INDEX )\\S+ ON (?:public\\.)?${source} `, 'u');
  for (const [index, { definition }] of rows.entries())
  {
    if (!pattern.test(definition)) throw new Error(`event-id: the index of ${source} has an unknown form: ${definition}`);
    await client.query(definition.replace(pattern, (_, start) => `${start}${prefix}_${index} ON public.${target} `));
  }
  return rows.length;
}

// The heap and the index size of each table in MB, with all its partitions.
async function eventIdSizes(client, tables)
{
  const sizes = {};
  for (const table of tables)
  {
    // pg_partition_tree gives no row for a table without partitions, so that table is read
    // itself (RFC 0056, "Method of run c of step 2").
    const { rows: [row] } = await client.query("SELECT\n  pg_catalog.sum(pg_catalog.pg_table_size(t.relid)) / 1048576 AS table_mb,\n  pg_catalog.sum(pg_catalog.pg_indexes_size(t.relid)) / 1048576 AS indexes_mb\nFROM\n  pg_catalog.pg_partition_tree ($1::REGCLASS) AS t;", [table]);
    const own = row.table_mb === null ? (await client.query("SELECT\n  pg_catalog.pg_table_size($1::REGCLASS) / 1048576.0 AS table_mb,\n  pg_catalog.pg_indexes_size($1::REGCLASS) / 1048576.0 AS indexes_mb;", [table])).rows[0] : row;
    sizes[table] = { table_mb: Number(own.table_mb), indexes_mb: Number(own.indexes_mb) };
    if (!(sizes[table].table_mb > 0)) throw new Error(`event-id: the size of ${table} is 0`);
  }
  return sizes;
}

// The copies of a design: the log, the projection with a partition for each of the 20
// aggregates, and the queue. A BIGINT copy changes the type of event_id before it has rows
// and indexes.
async function eventIdTables(client, design)
{
  const key = eventIdNumeric(design) ? 'NUMERIC' : eventIdBigint(design) ? 'BIGINT' : 'UUID';
  await client.query(`CREATE TABLE qa_event_id_log_${design}
(
  LIKE log INCLUDING DEFAULTS INCLUDING CONSTRAINTS
);`);
  await client.query(`CREATE TABLE qa_event_id_aggregates_${design}
(
  aggregate TEXT NOT NULL,
  root TEXT NOT NULL,
  event_id ${key} NOT NULL
)
PARTITION BY LIST (aggregate);`);
  for (const [index, aggregate] of rootsAggregates.entries()) await client.query(rootsPartition(`qa_event_id_aggregates_${design}`, `p${index}`, aggregate));
  await client.query(`CREATE TABLE qa_event_id_queue_${design}
(
  LIKE consumer_queues INCLUDING DEFAULTS INCLUDING CONSTRAINTS
);`);
  if (!eventIdBigint(design)) return;
  await client.query(`ALTER TABLE qa_event_id_log_${design}
  ALTER COLUMN event_id DROP DEFAULT,
  ALTER COLUMN event_id TYPE ${key}
  USING NULL,
  ADD COLUMN recorded_at TIMESTAMPTZ NOT NULL${design === 'bigint_uuid' ? ',\n  ADD COLUMN event_uuid UUID NOT NULL' : ''};`);
  await client.query(`ALTER TABLE qa_event_id_queue_${design}
  ALTER COLUMN event_id TYPE ${key}
  USING NULL;`);
  await client.query(`CREATE SEQUENCE qa_event_id_sequence_${design}
  CACHE 1;`);
}

// The seed of step 1: 1,000,000 events of the uuid log, 2 ms apart, 30 days ago, with 5 events
// for each root. The other designs get the same rows: control as they are, and the BIGINT
// designs with the number in UUID order and the time of the UUID. Each event has one finalized
// row in the queue. The indexes come after the rows.
async function eventIdSetup(client)
{
  for (const design of eventIdAppendDesigns) await eventIdTables(client, design);
  await client.query(`INSERT INTO qa_event_id_log_uuid (event_id, aggregate, root, event, version, event_body)
SELECT
  pg_catalog.uuidv7 (INTERVAL '-30 days' + INTERVAL '2 milliseconds' * n),
  ($1::TEXT[])[n % 20 + 1],
  pg_catalog.md5('s' || n % 20 || '/' || n / 100)::UUID::TEXT,
  'qa event',
  '1.0',
  pg_catalog.jsonb_build_object('status', 'open', 'note', pg_catalog.repeat('x', 100))
FROM
  pg_catalog.generate_series(1, $2::INTEGER) AS n;`, [rootsAggregates, eventIdSeed]);
  await client.query("INSERT INTO qa_event_id_log_control (event_id, aggregate, root, event, version, event_body)\nSELECT\n  event_id,\n  aggregate,\n  root,\n  event,\n  version,\n  event_body\nFROM\n  qa_event_id_log_uuid;");
  await client.query("CREATE UNLOGGED TABLE qa_event_id_numbers AS\nSELECT\n  l.event_id,\n  pg_catalog.row_number() OVER (ORDER BY l.event_id) AS number\nFROM\n  qa_event_id_log_uuid AS l;");
  await client.query(...eventIdPositions('qa_event_id_numbers', 'qa_event_id_positions', eventIdSeed));
  for (const design of eventIdAppendDesigns.filter(eventIdNumeric))
  {
    const position = design === 'numeric_frac' ? 'p.position' : 'p.number::NUMERIC';
    await client.query(`INSERT INTO qa_event_id_log_${design} (event_id, recorded_at, aggregate, root, event, version, event_body)
SELECT
  ${position},
  pg_catalog.uuid_extract_timestamp (l.event_id),
  l.aggregate,
  l.root,
  l.event,
  l.version,
  l.event_body
FROM
  qa_event_id_log_uuid AS l
  INNER JOIN qa_event_id_positions AS p ON p.event_id = l.event_id
ORDER BY
  p.number;`);
    // The next integer comes after the largest position.
    await client.query(`SELECT
  pg_catalog.setval
  (
    'qa_event_id_sequence_${design}',
    (
      SELECT
        pg_catalog.floor(pg_catalog.max(l.event_id))::BIGINT FROM qa_event_id_log_${design} AS l
    )
  );`);
  }
  await client.query("DROP TABLE qa_event_id_positions;");
  for (const design of eventIdAppendDesigns.filter(design => eventIdBigint(design) && !eventIdNumeric(design)))
  {
    const uuid = design === 'bigint_uuid';
    await client.query(`INSERT INTO qa_event_id_log_${design} (event_id, recorded_at, ${uuid ? 'event_uuid, ' : ''}aggregate, root, event, version, event_body)
SELECT
  n.number,
  pg_catalog.uuid_extract_timestamp (l.event_id),
  ${uuid ? '\n  l.event_id,' : ''} l.aggregate,
  l.root,
  l.event,
  l.version,
  l.event_body
FROM
  qa_event_id_log_uuid AS l
  INNER JOIN qa_event_id_numbers AS n ON n.event_id = l.event_id
ORDER BY
  n.number;`);
    await client.query(`SELECT
  pg_catalog.setval('qa_event_id_sequence_${design}', $1::BIGINT);`, [eventIdSeed]);
  }
  await client.query("DROP TABLE qa_event_id_numbers;");
  const indexes = {};
  for (const design of eventIdAppendDesigns)
  {
    await client.query(`INSERT INTO qa_event_id_aggregates_${design} (aggregate, root, event_id)
SELECT
  l.aggregate,
  l.root,
  l.event_id
FROM
  qa_event_id_log_${design} AS l;`);
    await client.query(`INSERT INTO qa_event_id_queue_${design} (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event)
SELECT
  $1::TEXT,
  l.event_id,
  l.aggregate,
  $2::UUID,
  pg_catalog.now() - INTERVAL '2 days',
  pg_catalog.now() - INTERVAL '2 days',
  pg_catalog.now() - INTERVAL '1 day'
FROM
  qa_event_id_log_${design} AS l;`, [eventIdGroup, eventIdConsumer]);
    const log = await eventIdCopyIndexes(client, 'log', `qa_event_id_log_${design}`, `qa_eid_${design}_log`);
    if (eventIdBigint(design)) await client.query(`CREATE INDEX qa_eid_${design}_recorded ON qa_event_id_log_${design} USING BRIN (recorded_at);`);
    if (design === 'bigint_uuid') await client.query("CREATE UNIQUE INDEX qa_eid_bigint_uuid_uuid ON qa_event_id_log_bigint_uuid (event_uuid);");
    await client.query(`ALTER TABLE qa_event_id_aggregates_${design}
  ADD PRIMARY KEY (aggregate, root, event_id);`);
    const queue = await eventIdCopyIndexes(client, 'consumer_queues', `qa_event_id_queue_${design}`, `qa_eid_${design}_queue`);
    indexes[design] = { log, queue };
  }
  await rootsAutovacuumOff(client, 'qa\\_event\\_id\\_%');
  for (const design of eventIdAppendDesigns)
  {
    for (const table of ['log', 'aggregates', 'queue']) await client.query(`VACUUM (FREEZE, ANALYZE) qa_event_id_${table}_${design};`);
  }
  return indexes;
}

// The reads of step 2 on a log of `size` events: the log of the roots step with its UUIDv7
// keys, and the same rows with a BIGINT key, the number in UUID order and the time of the
// UUID. Each key has its projection and its queue, with the indexes of the lineage. The queue
// has one group with each event and one with each tenth event, and 1 event in 1000 is a dead
// letter. Option C is the BIGINT log with a UUID column too; only its size is measured.
// bigint_brin was removed by its upper limit after runs a and b (RFC 0056); its statements stay.
// numeric_int and numeric_frac are the NUMERIC key with integers only, and with the fractional
// positions of eventIdPositions (issue #4 of GitHub). Each reads a time range through the first
// position of the time.
const eventIdReadDesigns = ['uuid', 'control', 'bigint_search', 'numeric_int', 'numeric_frac'];
const eventIdReadKeys = ['uuid', 'bigint', 'numint', 'numfrac'];
const eventIdReadKey = design => ({ uuid: 'uuid', control: 'uuid', bigint_brin: 'bigint', bigint_search: 'bigint', numeric_int: 'numint', numeric_frac: 'numfrac' })[design];
const eventIdReadTables = ['qa_eid_read_log_uuid', 'qa_eid_read_log_bigint', 'qa_eid_read_log_c', 'qa_eid_read_log_numint', 'qa_eid_read_log_numfrac',
  ...eventIdReadKeys.flatMap(key => [`qa_eid_read_aggregates_${key}`, `qa_eid_read_queue_${key}`]), 'qa_eid_read_numbers', 'qa_eid_read_positions'];
const eventIdHelperTables = ['qa_eid_read_numbers', 'qa_eid_read_positions'];

// The first NUMERIC position at or after a moment: the search of qa_eid_first_number on the
// integers, then the lowest position from the integer before it, because a fractional position
// can sit between two integers.
const eventIdFirstPosition = key => `CREATE FUNCTION qa_eid_first_position_${key} (moment TIMESTAMPTZ)
  RETURNS NUMERIC
  LANGUAGE plpgsql
  STABLE
  AS $micro$
DECLARE
  low NUMERIC;
  high NUMERIC;
  middle NUMERIC;
  found NUMERIC;
  found_at TIMESTAMPTZ;
  first_position NUMERIC;
BEGIN
  SELECT
    pg_catalog.floor(pg_catalog.min(l.event_id)),
    pg_catalog.floor(pg_catalog.max(l.event_id)) + 1 INTO low,
    high
  FROM
    qa_eid_read_log_${key} AS l;
  WHILE low < high LOOP
    middle := low + pg_catalog.floor((high - low) / 2);
    SELECT
      l.event_id,
      l.recorded_at INTO found,
      found_at
    FROM
      qa_eid_read_log_${key} AS l
    WHERE
      l.event_id >= middle
    ORDER BY
      l.event_id
    LIMIT 1;
    IF found_at >= moment THEN
      high := middle;
    ELSE
      low := pg_catalog.floor(found) + 1;
    END IF;
  END LOOP;
  SELECT
    pg_catalog.min(l.event_id) INTO first_position
  FROM
    qa_eid_read_log_${key} AS l
  WHERE
    l.event_id >= low - 1
    AND l.event_id < low
    AND l.recorded_at >= moment;
  RETURN COALESCE (first_position, low);
END;
$micro$;
REVOKE ALL ON FUNCTION qa_eid_first_position_${key} FROM PUBLIC;`;

// The first number at or after a moment: a search on the primary key, because the time grows
// with the number. A gap is no problem: each step reads the next number that exists.
const eventIdFirstNumber = `CREATE FUNCTION qa_eid_first_number (moment TIMESTAMPTZ)
  RETURNS BIGINT
  LANGUAGE plpgsql
  STABLE
  AS $micro$
DECLARE
  low BIGINT;
  high BIGINT;
  middle BIGINT;
  found BIGINT;
  found_at TIMESTAMPTZ;
BEGIN
  SELECT
    pg_catalog.min(l.event_id),
    pg_catalog.max(l.event_id) + 1 INTO low,
    high
  FROM
    qa_eid_read_log_bigint AS l;
  WHILE low < high LOOP
    middle := low + (high - low) / 2;
    SELECT
      l.event_id,
      l.recorded_at INTO found,
      found_at
    FROM
      qa_eid_read_log_bigint AS l
    WHERE
      l.event_id >= middle
    ORDER BY
      l.event_id
    LIMIT 1;
    IF found_at >= moment THEN
      high := middle;
    ELSE
      low := found + 1;
    END IF;
  END LOOP;
  RETURN low;
END;
$micro$;
REVOKE ALL ON FUNCTION qa_eid_first_number FROM PUBLIC;`;

// The statements of the reads for a design. They are the reads of the lineage
// (aggregate_read_events, aggregate_read_roots, statistics_read_events,
// statistics_read_log_growth and statistics_read_assignment without its daily column) on the
// copies. The UUID designs take the time from the ID and a time range through
// event_id_lower_bound. bigint_brin takes a time range through the BRIN index of recorded_at,
// and bigint_search through the first number of the time. The roots page of a BIGINT key
// reads the log row of the first event for its created time.
function eventIdReadStatements(design, largest, typical, cursor)
{
  const key = eventIdReadKey(design);
  const log = `qa_eid_read_log_${key}`, projection = `qa_eid_read_aggregates_${key}`, queue = `qa_eid_read_queue_${key}`;
  const range = design === 'control' ? 'uuid' : design;
  const time = alias => key === 'uuid' ? `pg_catalog.uuid_extract_timestamp (${alias}.event_id)` : `${alias}.recorded_at`;
  const since = days => `((pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, 0, ${days - 1})) AT TIME ZONE 'UTC')`;
  const weeks = "((pg_catalog.date_trunc('week', pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(0, 0, 7)) AT TIME ZONE 'UTC')";
  const logFrom = moment => ({ uuid: `l.event_id >= event_id_lower_bound (${moment})`, bigint_brin: `l.recorded_at >= ${moment}`,
    bigint_search: `l.event_id >= qa_eid_first_number (${moment})`, numeric_int: `l.event_id >= qa_eid_first_position_numint (${moment})`,
    numeric_frac: `l.event_id >= qa_eid_first_position_numfrac (${moment})` })[range];
  const queueFrom = moment => ({ uuid: `event_id_lower_bound (${moment})`,
    bigint_brin: `(\n      SELECT\n        pg_catalog.min(f.event_id)\n      FROM\n        ${log} AS f\n      WHERE\n        f.recorded_at >= ${moment}\n    )`,
    bigint_search: `qa_eid_first_number (${moment})`, numeric_int: `qa_eid_first_position_numint (${moment})`,
    numeric_frac: `qa_eid_first_position_numfrac (${moment})` })[range];
  const timeline = root => `SELECT
  l.event_id,
  l.event,
  l.version,
  l.event_body,
  ${time('l')} AS recorded,
  EXISTS
  (
    SELECT
    FROM
      ${queue} AS q
    WHERE
      q.event_id = l.event_id
      AND q.consumer_dead_lettered_queued_event IS NOT NULL
  ) AS dead_lettered
FROM
  ${projection} AS a
  INNER JOIN ${log} AS l ON l.event_id = a.event_id
WHERE
  a.aggregate = '${largest}'
  AND a.root = '${root}'
ORDER BY
  a.event_id
LIMIT 1000`;
  const created = key === 'uuid' ? 'pg_catalog.uuid_extract_timestamp (first_event.event_id)'
    : `(\n    SELECT\n      f.recorded_at\n    FROM\n      ${log} AS f\n    WHERE\n      f.event_id = first_event.event_id\n  )`;
  const page = after => `WITH RECURSIVE page (page_root, n) AS
(
  SELECT
    (
      SELECT
        a.root
      FROM
        ${projection} AS a
      WHERE
        a.aggregate = '${largest}'${after ? `\n        AND a.root > '${after}'` : ''}
      ORDER BY
        a.root
      LIMIT 1
    ),
    1
  UNION ALL
  SELECT
    (
      SELECT
        a.root
      FROM
        ${projection} AS a
      WHERE
        a.aggregate = '${largest}'
        AND a.root > p.page_root
      ORDER BY
        a.root
      LIMIT 1
    ),
    p.n + 1
  FROM
    page AS p
  WHERE
    p.page_root IS NOT NULL
    AND p.n < 25
)
SELECT
  p.page_root AS root,
  l.event AS last_event,
  ${created} AS created,
  ${time('l')} AS updated
FROM
  page AS p
  CROSS JOIN LATERAL
  (
    SELECT
      a.event_id
    FROM
      ${projection} AS a
    WHERE
      a.aggregate = '${largest}'
      AND a.root = p.page_root
    ORDER BY
      a.event_id
    LIMIT 1
  ) AS first_event
  CROSS JOIN LATERAL
  (
    SELECT
      a.event_id
    FROM
      ${projection} AS a
    WHERE
      a.aggregate = '${largest}'
      AND a.root = p.page_root
    ORDER BY
      a.event_id DESC
    LIMIT 1
  ) AS final_event
  INNER JOIN ${log} AS l ON l.event_id = final_event.event_id
WHERE
  p.page_root IS NOT NULL
ORDER BY
  p.n`;
  const events = `WITH queued AS
(
  SELECT
    q.event_id,
    pg_catalog.count(*) AS group_count
  FROM
    ${queue} AS q
  WHERE
    q.event_id >= ${queueFrom(since(14))}
  GROUP BY
    q.event_id
)
SELECT
  (${time('l')} AT TIME ZONE 'UTC')::DATE AS event_day,
  l.aggregate,
  pg_catalog.count(*) AS events,
  pg_catalog.count(*) FILTER (WHERE queued.group_count >= 1) AS events_one_group,
  pg_catalog.count(*) FILTER (WHERE queued.group_count >= 2) AS events_many_groups
FROM
  ${log} AS l
  LEFT JOIN queued ON queued.event_id = l.event_id
WHERE
  ${logFrom(since(14))}
  AND NOT aggregate_is_system (l.aggregate)
GROUP BY
  event_day,
  l.aggregate
ORDER BY
  event_day,
  l.aggregate`;
  const growth = `SELECT
  pg_catalog.date_trunc('week', ${time('l')} AT TIME ZONE 'UTC')::DATE AS event_week,
  pg_catalog.count(*) AS events,
  pg_catalog.sum(pg_catalog.pg_column_size(l.*))::BIGINT AS bytes
FROM
  ${log} AS l
WHERE
  ${logFrom(weeks)}
GROUP BY
  event_week
ORDER BY
  event_week`;
  const assignment = `WITH assigned AS
(
  SELECT
    q.aggregate AS assigned_aggregate,
    l.event AS assigned_event,
    q.consumer_group_name AS assigned_group,
    pg_catalog.date_part('epoch', q.consumer_assigned_queued_event - GREATEST (${key === 'uuid' ? 'pg_catalog.uuid_extract_timestamp (q.event_id)' : 'l.recorded_at'}, q.consumer_due_queued_event)) * 1000 AS waited_ms
  FROM
    ${queue} AS q
    INNER JOIN ${log} AS l ON l.event_id = q.event_id
  WHERE
    q.consumer_assigned_queued_event >= ${since(7)}
    AND NOT aggregate_is_system (q.aggregate)
)
SELECT
  a.assigned_aggregate,
  a.assigned_event,
  a.assigned_group,
  pg_catalog.percentile_cont(0.5) WITHIN GROUP (ORDER BY a.waited_ms) AS p50_ms,
  pg_catalog.percentile_cont(0.95) WITHIN GROUP (ORDER BY a.waited_ms) AS p95_ms
FROM
  assigned AS a
GROUP BY
  a.assigned_aggregate,
  a.assigned_event,
  a.assigned_group
ORDER BY
  p95_ms DESC,
  a.assigned_aggregate,
  a.assigned_event,
  a.assigned_group`;
  return { timeline_short: timeline(rootsShort), timeline_typical: timeline(typical), timeline_long: timeline(rootsLong), roots_first: page(null), roots_page_100: page(cursor),
    statistics_events: events, statistics_log_growth: growth, statistics_assignment: assignment };
}

// The rows of a read without the event ID and the row sizes, which differ by key, so each
// design must return the same rows as uuid.
const eventIdComparable = rows => JSON.stringify(rows.map(row => Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'event_id' && name !== 'bytes'))));

async function eventIdReads(client, size, measuredRounds)
{
  const perRoot = size / rootsReadRoots;
  const largest = rootsAggregates[0];
  const built = performance.now();
  await client.query(`DROP TABLE IF EXISTS ${eventIdReadTables.join(', ')};`);
  await client.query("DROP FUNCTION IF EXISTS qa_eid_first_number, qa_eid_first_position_numint, qa_eid_first_position_numfrac;");
  // The build of 5 logs of 10 million events stays below the 1 GiB of the container: a sort and
  // a hash of 256 MB with the hash multiplier of 2 can pass it (RFC 0056, run b of issue #4).
  await client.query("SET work_mem = '64MB';");
  await client.query("SET hash_mem_multiplier = 1;");
  await client.query("SET maintenance_work_mem = '256MB';");
  await rootsReadLog(client, 'qa_eid_read_log_uuid', size);
  await client.query("CREATE UNLOGGED TABLE qa_eid_read_numbers WITH\n(\n  autovacuum_enabled = OFF\n) AS\nSELECT\n  l.event_id,\n  pg_catalog.row_number() OVER (ORDER BY l.event_id) AS number\nFROM\n  qa_eid_read_log_uuid AS l;");
  // The BIGINT log in number order, so the BRIN index of the time has ranges as in a real log.
  await client.query(...eventIdPositions('qa_eid_read_numbers', 'qa_eid_read_positions', size));
  for (const [table, uuid, value] of [['qa_eid_read_log_bigint', false, 'n.number'], ['qa_eid_read_log_c', true, 'n.number'],
    ['qa_eid_read_log_numint', false, 'n.number::NUMERIC'], ['qa_eid_read_log_numfrac', false, 'n.position']])
  {
    const type = value === 'n.number' ? 'BIGINT' : 'NUMERIC';
    await client.query(`CREATE UNLOGGED TABLE ${table}
(
  LIKE log INCLUDING DEFAULTS INCLUDING CONSTRAINTS
)
WITH ( autovacuum_enabled = OFF);`);
    await client.query(`ALTER TABLE ${table}
  ALTER COLUMN event_id DROP DEFAULT,
  ALTER COLUMN event_id TYPE ${type}
  USING NULL,
  ADD COLUMN recorded_at TIMESTAMPTZ NOT NULL${uuid ? ',\n  ADD COLUMN event_uuid UUID NOT NULL' : ''};`);
    await client.query(`INSERT INTO ${table} (event_id, recorded_at, ${uuid ? 'event_uuid, ' : ''}aggregate, root, event, version, event_body, pg_session_user)
SELECT
  ${value},
  pg_catalog.uuid_extract_timestamp (l.event_id),
  ${uuid ? '\n  l.event_id,' : ''} l.aggregate,
  l.root,
  l.event,
  l.version,
  l.event_body,
  l.pg_session_user
FROM
  qa_eid_read_log_uuid AS l
  INNER JOIN qa_eid_read_positions AS n ON n.event_id = l.event_id
ORDER BY
  n.number;`);
    await client.query(`ALTER TABLE ${table}
  ADD PRIMARY KEY (event_id);`);
    await client.query(`CREATE INDEX ${table}_recorded ON ${table} USING BRIN (recorded_at);`);
    if (uuid) await client.query(`CREATE UNIQUE INDEX ${table}_uuid ON ${table} (event_uuid);`);
  }
  const keyType = key => ({ uuid: 'UUID', bigint: 'BIGINT', numint: 'NUMERIC', numfrac: 'NUMERIC' })[key];
  for (const key of eventIdReadKeys)
  {
    await client.query(`CREATE TABLE qa_eid_read_aggregates_${key}
(
  aggregate TEXT NOT NULL,
  root TEXT NOT NULL,
  event_id ${keyType(key)} NOT NULL
)
PARTITION BY LIST (aggregate);`);
    for (const [index, aggregate] of rootsAggregates.entries()) await client.query(rootsPartition(`qa_eid_read_aggregates_${key}`, `p${index}`, aggregate, true));
    await client.query(`INSERT INTO qa_eid_read_aggregates_${key} (aggregate, root, event_id)
SELECT
  l.aggregate,
  l.root,
  l.event_id
FROM
  qa_eid_read_log_${key} AS l;`);
    await client.query(`ALTER TABLE qa_eid_read_aggregates_${key}
  ADD PRIMARY KEY (aggregate, root, event_id);`);
    await client.query(`CREATE UNLOGGED TABLE qa_eid_read_queue_${key}
(
  LIKE consumer_queues INCLUDING DEFAULTS INCLUDING CONSTRAINTS
)
WITH ( autovacuum_enabled = OFF);`);
  }
  for (const key of eventIdReadKeys.slice(1)) await client.query(`ALTER TABLE qa_eid_read_queue_${key}
  ALTER COLUMN event_id TYPE ${keyType(key)}
  USING NULL;`);
  // Each event is assigned 40 ms after its time, confirmed after 50 ms and finalized after 60
  // ms, or a dead letter after 60 ms.
  await client.query(`INSERT INTO qa_eid_read_queue_uuid (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event, consumer_dead_lettered_queued_event)
SELECT
  g.group_name,
  l.event_id,
  l.aggregate,
  $1::UUID,
  t.recorded + INTERVAL '40 milliseconds',
  t.recorded + INTERVAL '50 milliseconds',
  CASE WHEN t.n % 1000 <> 7 THEN
    t.recorded + INTERVAL '60 milliseconds'
  END,
  CASE WHEN t.n % 1000 = 7 THEN
    t.recorded + INTERVAL '60 milliseconds'
  END
FROM
  qa_eid_read_log_uuid AS l
  CROSS JOIN LATERAL
  (
    SELECT
      pg_catalog.uuid_extract_timestamp (l.event_id) AS recorded,
      (l.event_body ->> 'n')::BIGINT AS n
  ) AS t
  INNER JOIN
  (
    VALUES ('qa-eid-read-1', 1),
      ('qa-eid-read-2', 10)
  ) AS g (group_name, every) ON t.n % g.every = 0;`, [eventIdConsumer]);
  for (const [key, value] of [['bigint', 'n.number'], ['numint', 'n.number::NUMERIC'], ['numfrac', 'n.position']])
    await client.query(`INSERT INTO qa_eid_read_queue_${key} (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event, consumer_dead_lettered_queued_event)
SELECT
  q.consumer_group_name,
  ${value},
  q.aggregate,
  q.consumer_id,
  q.consumer_assigned_queued_event,
  q.consumer_confirmed_queued_event,
  q.consumer_finalized_queued_event,
  q.consumer_dead_lettered_queued_event
FROM
  qa_eid_read_queue_uuid AS q
  INNER JOIN qa_eid_read_positions AS n ON n.event_id = q.event_id;`);
  const queueIndexes = await eventIdCopyIndexes(client, 'consumer_queues', 'qa_eid_read_queue_uuid', 'qa_eid_read_queue_uuid');
  for (const key of eventIdReadKeys.slice(1)) await eventIdCopyIndexes(client, 'consumer_queues', `qa_eid_read_queue_${key}`, `qa_eid_read_queue_${key}`);
  await rootsAutovacuumOff(client, 'qa\\_eid\\_read\\_%');
  for (const table of eventIdReadTables.filter(table => !eventIdHelperTables.includes(table))) await client.query(`VACUUM (FREEZE, ANALYZE) ${table};`);
  await client.query("RESET work_mem;");
  await client.query("RESET hash_mem_multiplier;");
  await client.query("RESET maintenance_work_mem;");
  await client.query(eventIdFirstNumber);
  for (const key of ['numint', 'numfrac']) await client.query(eventIdFirstPosition(key));
  const buildSeconds = (performance.now() - built) / 1000;
  // The roots of the largest aggregate, a typical root from the middle of the log, and the
  // cursor of page 100, as in the aggregates step.
  const { rows: [{ roots: counted }] } = await client.query("SELECT\n  pg_catalog.count(DISTINCT a.root) AS roots\nFROM\n  qa_eid_read_aggregates_uuid AS a\nWHERE\n  a.aggregate = $1;", [largest]);
  const roots = Number(counted);
  const typical = (await client.query(`SELECT
  r.root
FROM
(
  SELECT
    a.root,
    pg_catalog.count(*) AS events,
    pg_catalog.min(a.event_id::TEXT COLLATE "C") AS first_event_id
  FROM
    qa_eid_read_aggregates_uuid AS a
  WHERE
    a.aggregate = $1
  GROUP BY
    a.root
) AS r
WHERE
  r.events = $2
ORDER BY
  r.first_event_id OFFSET $3
LIMIT 1;`, [largest, perRoot, Math.floor(roots / 2)])).rows[0]?.root;
  const cursor = (await client.query("SELECT\n  a.root\nFROM\n  qa_eid_read_aggregates_uuid AS a\nWHERE\n  a.aggregate = $1\nGROUP BY\n  a.root\nORDER BY\n  a.root OFFSET 2474\nLIMIT 1;", [largest])).rows[0]?.root;
  if (!typical || !cursor) throw new Error(`event-id-reads: no typical root or no page 100 at ${size}, of ${roots} roots`);
  const statements = Object.fromEntries(eventIdReadDesigns.map(design => [design, eventIdReadStatements(design, largest, typical, cursor)]));
  const reads = Object.keys(statements.uuid);
  // Each design returns the rows of uuid. The timelines and the pages have their full length.
  const lengths = { timeline_short: 5, timeline_typical: perRoot, timeline_long: 50, roots_first: 25, roots_page_100: 25 };
  const checked = {};
  for (const read of reads)
  {
    const expected = (await client.query(statements.uuid[read])).rows;
    if (lengths[read] && expected.length !== lengths[read]) throw new Error(`event-id-reads: ${read} at ${size} returns ${expected.length} rows, not ${lengths[read]}`);
    if (!expected.length) throw new Error(`event-id-reads: ${read} at ${size} returns no rows`);
    for (const design of eventIdReadDesigns.slice(1))
    {
      const actual = (await client.query(statements[design][read])).rows;
      if (eventIdComparable(actual) !== eventIdComparable(expected)) throw new Error(`event-id-reads: ${read} of ${design} at ${size} does not return the rows of uuid: ${eventIdComparable(actual).slice(0, 500)}`);
    }
    checked[read] = expected.length;
  }
  // The calls of a read: the lowest of 3 warm-up calls of uuid gives the time of one call, and a
  // round of each design takes about 2 s of calls. All designs of a read have the same number.
  // 2 warm-up rounds, then the measured rounds in a balanced order; a read of more than 2 s has
  // 10 rounds of 1 call. Each round records its real time and the quota pause of the container
  // (RFC 0056, "Method of run c of step 2").
  const throttled = async () =>
  {
    const { rows: [{ stat }] } = await client.query("SELECT\n  pg_catalog.pg_read_file('/sys/fs/cgroup/cpu.stat', TRUE) AS stat;");
    const match = /throttled_usec (\d+)/u.exec(stat ?? '');
    return match ? Number(match[1]) : null;
  };
  const repetitions = {};
  const roundsOf = {};
  const times = Object.fromEntries(reads.map(read => [read, Object.fromEntries(eventIdReadDesigns.map(design => [design, []]))]));
  const roundMs = Object.fromEntries(reads.map(read => [read, Object.fromEntries(eventIdReadDesigns.map(design => [design, []]))]));
  const throttledUs = Object.fromEntries(reads.map(read => [read, Object.fromEntries(eventIdReadDesigns.map(design => [design, []]))]));
  for (const read of reads)
  {
    let once = Infinity;
    for (let call = 0; call < 3; call++) once = Math.min(once, (await client.query("SELECT\n  qa_micro_roots_read ($1, 1) AS times;", [statements.uuid[read]])).rows[0].times[0]);
    const long = once > 2000;
    repetitions[read] = long ? 1 : Math.max(1, Math.min(2000, Math.ceil(2000 / Math.max(once, 0.001))));
    roundsOf[read] = long ? 10 : measuredRounds;
    for (let round = 0; round < 2 + roundsOf[read]; round++)
    {
      for (const design of balanced(eventIdReadDesigns, round))
      {
        const before = await throttled();
        const started = performance.now();
        const { times: measured } = (await client.query("SELECT\n  qa_micro_roots_read ($1, $2) AS times;", [statements[design][read], repetitions[read]])).rows[0];
        const elapsed = performance.now() - started;
        const after = await throttled();
        if (round < 2) continue;
        times[read][design].push(at(measured, 0.5));
        roundMs[read][design].push(elapsed);
        throttledUs[read][design].push(before === null || after === null ? null : after - before);
      }
    }
  }
  const rowCounts = {};
  for (const table of eventIdReadTables) rowCounts[table] = Number((await client.query(`SELECT
  pg_catalog.count(*) AS rows
FROM
  ${table};`)).rows[0].rows);
  const workers = plan =>
  {
    let launched = 0;
    (function visit(node)
    {
      launched += node['Workers Launched'] ?? 0;
      for (const child of node.Plans ?? []) visit(child);
    })(plan.Plan);
    return launched;
  };
  const plans = {};
  for (const read of reads)
  {
    plans[read] = {};
    for (const design of eventIdReadDesigns)
    {
      const plan = (await client.query(`EXPLAIN ( ANALYZE, BUFFERS, FORMAT JSON) ${statements[design][read]};`)).rows[0]['QUERY PLAN'][0];
      plans[read][design] = { ...planSummary(plan), workers_launched: workers(plan) };
    }
  }
  const sizes = await eventIdSizes(client, eventIdReadTables.filter(table => !eventIdHelperTables.includes(table)));
  // The positions of numeric_frac: the number of fractional positions, the most decimals, and
  // the mean size of the key.
  const { rows: [positions] } = await client.query("SELECT\n  pg_catalog.count(*) FILTER (WHERE l.event_id <> pg_catalog.trunc(l.event_id)) AS fractional,\n  pg_catalog.max(pg_catalog.scale (l.event_id)) AS most_decimals,\n  pg_catalog.avg(pg_catalog.pg_column_size(l.event_id)) AS key_bytes\nFROM\n  qa_eid_read_log_numfrac AS l;");
  await client.query("DROP FUNCTION qa_eid_first_number, qa_eid_first_position_numint, qa_eid_first_position_numfrac;");
  await client.query(`DROP TABLE ${eventIdReadTables.join(', ')};`);
  // The ratios of each design over uuid, round by round. The times are in milliseconds.
  const report = Object.fromEntries(reads.map(read => [read, Object.fromEntries(Object.entries(summaries(times[read])).map(([name, value]) => [name.replace(/_us$/u, '_ms'), value]))]));
  return { log_events: size, events_per_root: perRoot, roots_largest_aggregate: roots, typical_root: typical, page_100_after: cursor, build_seconds: buildSeconds,
    measured_rounds: roundsOf, repetitions, queue_indexes: queueIndexes, sizes_mb: sizes,
    numeric_frac_positions: { fractional: Number(positions.fractional), most_decimals: Number(positions.most_decimals), key_bytes: Number(positions.key_bytes) }, row_counts: rowCounts, rows_checked: checked, reads: report, plans,
    round_ms: Object.fromEntries(reads.map(read => [read, Object.fromEntries(eventIdReadDesigns.map(design => [design, { min: Math.min(...roundMs[read][design]), median: at(roundMs[read][design], 0.5) }]))])),
    throttled_rounds: Object.fromEntries(reads.map(read => [read, Object.fromEntries(eventIdReadDesigns.map(design => [design, throttledUs[read][design].some(value => value === null) ? null : throttledUs[read][design].filter(value => value > 0).length]))])),
    raw: { times, round_ms: roundMs, throttled_us: throttledUs } };
}

let container, client;
try
{
  container = await databaseContainer('eventlog-qa-postgres:local', limits, { database: 'micro', username: 'micro_admin', password: 'qa-only' })
    .withLabels({ 'eventlog.qa.run': process.env.QA_RUN_ID ?? 'micro' })
    .withStartupTimeout(120000)
    // pg_cron runs only in the database that it is set to (ADR A12). The idle index builder
    // runs in it, as in a real database.
    .withCommand(['postgres', '-c', 'cron.database_name=micro', ...maxConnections ? ['-c', `max_connections=${maxConnections}`] : []])
    .withCopyDirectoriesToContainer([{ source: resolve('build/init'), target: '/qa/init' }, { source: resolve('migrations'), target: '/qa/migrations' }]).start();
  const containerRecord = await verifyDatabaseContainer(container.getId(), limits);
  for (const [directory, target] of [['build/init', 'init'], ['migrations', 'migrations']])
  {
    for (const file of sqlFiles(directory))
    {
      const result = await container.exec(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'micro_admin', '-d', 'micro', '-f', `/qa/${target}/${file.slice(directory.length + 1)}`]);
      if (result.exitCode) throw new Error(`${file}: initialization failed\n${result.output}`);
    }
  }
  client = new pg.Client({ connectionString: container.getConnectionUri(), statement_timeout: 600_000 });
  // A lost connection also rejects the query, so the catch below reports it with the server log.
  client.on('error', () =>
  {});
  await client.connect();
  // The environment at the start (RFC 0061). A run whose configuration differs from the limits
  // stops before a step runs.
  const environment = async () => ({ host: hostCounters(), database: await databaseCounters(client) });
  const environmentStart = await environment();
  const startProblems = environmentProblems(limits, environmentStart, environmentStart);
  if (startProblems.length) throw new Error(`the environment differs from the limits: ${startProblems.join('; ')}`);
  // Design a of the closed-connection check reads the activity directly, as the owner did before
  // RFC 0049. Only this benchmark gives the owner the statistics role again, so that design a
  // sees the stand-in connections.
  if (selected.has('closed-check')) await client.query("GRANT pg_read_all_stats TO owner_log;");
  if (selected.has('validation')) await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-micro\",\"event\":\"created\",\"schema\":{\"type\":\"object\",\"required\":[\"order_id\"],\"properties\":{\"order_id\":{\"type\":\"integer\"},\"customer\":{\"type\":\"string\"},\"padding\":{\"type\":\"string\"}}}}'::JSONB);");
  // Eight stand-in consumers on the server processes stay open. Each group has the first 1, 4
  // or 8. The two designs are copies of the check: b is the lineage function, and a reads the
  // activity directly. The assignment calls the design that
  // qa.release names, or none. The lifecycle of the group indexes runs with none, so this
  // setup also runs for it, and it measures the same alone as in a full run.
  const consumers = Array.from({ length: 8 }, (_, index) => `00000000-0000-0000-0000-00000000000${index + 1}`);
  const releases = selected.has('closed-check') || selected.has('group-indexes') || selected.has('live-waiting') || selected.has('recovery-parts') || selected.has('attempt-checkpoint');
  if (releases) await standInConnections(client, consumers);
  for (const size of releases ? [1, 4, 8] : [])
  {
    const group = `qa-micro-${size}`;
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [group]);
    await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $1::TEXT, 'event', 'created'::TEXT, 'version', '1.0'));", [group]);
    for (const consumer of consumers.slice(0, size)) await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'consumer_id', $2::TEXT), NULL, $2::UUID);", [group, consumer]);
  }
  const lineage = (await client.query("SELECT\n  pg_catalog.pg_get_functiondef('consumer_queues_release_closed(TEXT)'::REGPROCEDURE) AS definition;")).rows[0].definition;
  // Design a reads the activity directly, as before RFC 0049. Design b, the lineage, reads it
  // through the function of the setup administrator.
  const throughFunction = 'log_administrator.connection_starts (NULL) AS activity';
  if (!lineage.includes(throughFunction)) throw new Error('consumer_queues_release_closed changed: update design a');
  await client.query(lineage.replace('consumer_queues_release_closed', 'qa_release_a').replace(throughFunction, 'pg_catalog.pg_stat_get_activity(NULL) AS activity'));
  await client.query(lineage.replace('consumer_queues_release_closed', 'qa_release_b'));
  await client.query(withoutClosedCheck('qa_release_none'));
  if (releases) await client.query(`CREATE OR REPLACE FUNCTION consumer_queues_release_closed (group_name TEXT)
  RETURNS UUID[]
  LANGUAGE plpgsql
  AS $release$
BEGIN
  CASE pg_catalog.current_setting('qa.release', TRUE)
    WHEN 'a' THEN
      RETURN qa_release_a (group_name);
    WHEN 'b' THEN
      RETURN qa_release_b (group_name);
    ELSE
      RETURN qa_release_none (group_name);
  END CASE;
END;
$release$;`);
  await client.query(`CREATE FUNCTION qa_micro_closed (design TEXT, group_name TEXT, count INTEGER)
  RETURNS DOUBLE PRECISION
  LANGUAGE plv8
  AS $micro$${closed}$micro$;`);
  await client.query(`CREATE FUNCTION qa_micro_measure ()
  RETURNS JSONB
  LANGUAGE plv8
  AS $micro$const ROUNDS = ${ROUNDS};
${measure}$micro$;`);
  await client.query(`CREATE FUNCTION qa_micro_lifecycle (group_name TEXT, consumer UUID, ending TEXT, count INTEGER)
  RETURNS DOUBLE PRECISION
  LANGUAGE plv8
  AS $micro$${lifecycle}$micro$;`);
  // The lifecycle group has one consumer and a finalized history of 100,000 rows, as in the
  // capacity seed. Triggers are skipped, so the seed does not depend on the projections. The
  // seed writes the rows of the projection aggregates itself (RFC 0055).
  const lifecycleGroup = 'qa-micro-lifecycle';
  if (selected.has('group-indexes') || selected.has('live-waiting') || selected.has('recovery-parts') || selected.has('attempt-checkpoint'))
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [lifecycleGroup]);
    await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $1::TEXT, 'event', 'created'::TEXT, 'version', '1.0'));", [lifecycleGroup]);
    await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'consumer_id', $2::TEXT), NULL, $2::UUID);", [lifecycleGroup, consumers[0]]);
    await client.query("BEGIN;");
    await client.query("SET LOCAL session_replication_role = REPLICA;");
    await client.query("WITH seeded AS\n(\n  INSERT INTO log (aggregate, root, event, version, event_body)\n  SELECT\n    $1,\n    n::TEXT,\n    'created',\n    '1.0',\n    jsonb_build_object('token', n)\n  FROM\n    generate_series(1, 100000) AS n\n  RETURNING\n    event_id,\n    aggregate,\n    root\n),\nprojected AS\n(\n  INSERT INTO aggregates (aggregate, root, event_id)\n  SELECT\n    aggregate,\n    root,\n    event_id\n  FROM\n    seeded\n)\n  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event)\n  SELECT\n    $1,\n    seeded.event_id,\n    $1,\n    $2::UUID,\n    pg_catalog.now() - INTERVAL '2 days',\n  pg_catalog.now() - INTERVAL '2 days',\n  pg_catalog.now() - INTERVAL '1 day'\nFROM\n  seeded;", [lifecycleGroup, consumers[0]]);
    await client.query("COMMIT;");
    await client.query("VACUUM ANALYZE consumer_queues;");
    await client.query("VACUUM ANALYZE aggregates;");
  }
  const loadStart = loadavg();
  const started = new Date().toISOString();
  // The commit before the steps, so a partial report has it too.
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const rounds = selected.has('validation') ? (await client.query("SELECT\n  qa_micro_measure () AS rounds;")).rows[0].rounds : {};
  // The designs rotate, so no design always runs first. The first rounds are dropped, as above.
  for (let round = 0; round < (selected.has('closed-check') ? 5 + ROUNDS : 0); round++)
  {
    for (const size of [1, 4, 8])
    {
      const batches = [['alone', ['alone_a', 'a'], ['alone_b', 'b'], 200], ['publication', ['0', 'none'], ['a', 'a'], ['b', 'b'], 50]];
      for (const [kind, ...rest] of batches)
      {
        const count = rest.pop();
        const target = rounds[`closed_${kind}_${size}`] ??= Object.fromEntries(rest.map(([, key]) => [key, []]));
        for (let index = 0; index < rest.length; index++)
        {
          const [design, key] = rest[(index + round) % rest.length];
          const { each } = (await client.query("SELECT\n  qa_micro_closed ($1, $2, $3) AS each;", [design, `qa-micro-${size}`, count])).rows[0];
          if (round >= 5) target[key].push(each);
        }
      }
    }
  }
  // The order alternates, so neither design always runs first. The first rounds are dropped.
  // A round lasts many periods of the CPU quota, so one quota pause does not decide its time.
  // Dead letters are rare, so the normal step finalizes, and each index is also measured
  // alone. The dead-letter step gives the cost of one dead letter.
  // The design without a group index also creates and drops an index, which never gets an
  // entry, so each design runs the same DDL, and the same plan invalidation, before its round.
  const control = { name: 'consumer_queues_qa_control', create: 'CREATE INDEX consumer_queues_qa_control ON consumer_queues (consumer_group_name) WHERE consumer_group_name IS NULL;' };
  if (selected.has('group-indexes'))
  {
    for (const groupIndex of [...groupIndexes, ...aggregateGroupIndexes]) await client.query(`DROP INDEX ${groupIndex.name};`);
    const designs = { without: [control], all: [...groupIndexes, ...aggregateGroupIndexes], groups: groupIndexes, aggregate_groups: aggregateGroupIndexes, dead_letters: [groupIndexes[2]] };
    const steps = { group_indexes_normal: ['event finalized', ['without', 'all', 'groups', 'aggregate_groups', 'dead_letters']],
      group_indexes_dead_letter: ['event dead-lettered', ['without', 'aggregate_groups', 'dead_letters']] };
    for (const [key, [, names]] of Object.entries(steps)) rounds[key] = Object.fromEntries(names.map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const [key, [ending, names]] of Object.entries(steps))
      {
        for (let index = 0; index < names.length; index++)
        {
          const design = names[(index + round) % names.length];
          for (const groupIndex of designs[design]) await client.query(groupIndex.create);
          // CREATE INDEX reads the whole table, from the same CPU quota. The pause lets the
          // quota recover before each timed round, so only the maintenance is measured.
          await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
          const { each } = (await client.query("SELECT\n  qa_micro_lifecycle ($1, $2, $3, $4) AS each;", [lifecycleGroup, consumers[0], ending, 600])).rows[0];
          for (const groupIndex of designs[design]) await client.query(`DROP INDEX ${groupIndex.name};`);
          if (round >= 5) rounds[key][design].push(each);
        }
      }
    }
    // The later steps measure the lineage's indexes.
    for (const groupIndex of [...groupIndexes, ...aggregateGroupIndexes]) await client.query(groupIndex.create);
  }
  // The live waiting query (RFC 0035, audit A1): the group as a range that leads the order,
  // in a function with sorting off (RFC 0036, OL1), against the inline equality that it
  // replaced, which is the reference. The seed has no waiting work, so this measures the cost
  // of the call, not the plan of a backlog. The control is the
  // reference again. Each design creates the function again before its round, so each round
  // has the same DDL and plan invalidation. The lifecycle group has the lineage's indexes.
  if (selected.has('live-waiting'))
  {
    const assignment = (await client.query("SELECT\n  pg_catalog.pg_get_functiondef('consumer_queues_assign_waiting(TEXT[],UUID,TIMESTAMPTZ)'::REGPROCEDURE) AS definition;")).rows[0].definition;
    const equality = liveWaitingEquality(assignment);
    const liveDesigns = { equality, function: assignment, control: equality };
    rounds.live_waiting = Object.fromEntries(Object.keys(liveDesigns).map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      const names = Object.keys(liveDesigns);
      for (let index = 0; index < names.length; index++)
      {
        const design = names[(index + round) % names.length];
        await client.query(liveDesigns[design]);
        const { each } = (await client.query("SELECT\n  qa_micro_lifecycle ($1, $2, $3, $4) AS each;", [lifecycleGroup, consumers[0], 'event finalized', 600])).rows[0];
        if (round >= 5) rounds.live_waiting[design].push(each);
      }
    }
    await client.query(assignment);
  }
  // The pace window (RFC 0035, B1). Each design has its own group of each size, so its window
  // holds only its own times. The designs rotate as above. Each design creates its index
  // before its round, or the empty control index, so every round runs the same DDL. Every
  // design must return an allowance of 0, a full window, in every round, or the designs do not
  // count the same.
  const pace = {};
  if (selected.has('pace-window'))
  {
    const paceGroup = (size, design) => `qa-micro-pace-${size}-${design}`;
    await client.query(paceProcedure);
    await client.query("SET session_replication_role = REPLICA;");
    for (const size of paceSizes)
    {
      for (const design of paceDesigns)
      {
        await client.query(paceSeed, [paceGroup(size, design), size, design === 'row' || design === 'control', paceBase, paceSeconds * 1000000 / size, consumers[0], paceSeconds]);
      }
    }
    await client.query("VACUUM ANALYZE consumer_queues;");
    await client.query("VACUUM ANALYZE consumer_group_paces;");
    // Commits wait for no WAL flush, so the flush time of the disk does not hide the step.
    await client.query("SET synchronous_commit = OFF;");
    // The count in the procedure takes a custom plan for each call, as the EXPLAIN below does,
    // so the recorded plan is the timed one.
    await client.query("SET plan_cache_mode = force_custom_plan;");
    for (const size of paceSizes) rounds[`pace_window_${size}`] = Object.fromEntries(paceDesigns.map(design => [design, []]));
    for (const size of paceSizes) rounds[`pace_window_${size}_throttled_us`] = Object.fromEntries(paceDesigns.map(design => [design, []]));
    const allowances = Object.fromEntries(paceSizes.map(size => [size, {}]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (let index = 0; index < paceDesigns.length; index++)
      {
        // A CPU quota other than the default is the method of runs 4 and 5 of B1: the designs in
        // a balanced order. The default keeps the cycle of runs 1 to 3 (RFC 0035).
        const design = CPU === databaseLimits.cpu ? paceDesigns[(index + round) % paceDesigns.length] : balanced(paceDesigns, round)[index];
        const ddl = design === 'count_index' ? paceIndex : control;
        await client.query(ddl.create);
        await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
        for (const size of paceSizes)
        {
          const call = `CALL qa_micro_pace (${[design, paceGroup(size, design), consumers[0], paceBase].map(value => client.escapeLiteral(value)).join(', ')}, ${paceSeconds * 1000000 / size}, ${round * paceOperations + 1}, ${paceOperations}, NULL, NULL, NULL, NULL);`;
          const { microseconds, allowance, throttled_us: throttled } = (await client.query(call)).rows[0];
          allowances[size][design] = allowance;
          if (round >= 5) rounds[`pace_window_${size}`][design].push(microseconds);
          if (round >= 5) rounds[`pace_window_${size}_throttled_us`][design].push(throttled === null ? null : Number(throttled));
        }
        await client.query(`DROP INDEX ${ddl.name};`);
      }
      for (const size of paceSizes)
      {
        const values = new Set(Object.values(allowances[size]));
        if (values.size !== 1 || Number([...values][0]) !== 0) throw new Error(`pace-window: the designs disagree on the allowance, or the window is not full, at ${size} events: ${JSON.stringify(allowances[size])}`);
      }
    }
    // The allowance of the last round, the same in every design: 0, a full window. The plan of
    // each count at the last clock: the count over the new index, and the count
    // with only the lineage's indexes.
    for (const size of paceSizes)
    {
      const lastClock = new Date(Date.parse(paceBase) + (5 + ROUNDS) * paceOperations * paceSeconds * 1000 / size).toISOString();
      const skip = (await client.query(paceCount, [paceGroup(size, 'count_skip'), lastClock, paceSeconds])).rows[0]['QUERY PLAN'][0];
      await client.query(paceIndex.create);
      const indexed = (await client.query(paceCount, [paceGroup(size, 'count_index'), lastClock, paceSeconds])).rows[0]['QUERY PLAN'][0];
      await client.query(`DROP INDEX ${paceIndex.name};`);
      // The measured rounds of each design with a quota pause in the timed span (null: no cgroup v2).
      const throttledRounds = Object.fromEntries(paceDesigns.map(design => [design, rounds[`pace_window_${size}_throttled_us`][design].some(value => value === null) ? null : rounds[`pace_window_${size}_throttled_us`][design].filter(value => value > 0).length]));
      pace[`pace_window_${size}`] = { ...summaries(rounds[`pace_window_${size}`]), allowance: Number(allowances[size].row), throttled_rounds: throttledRounds, plan_count_index: planSummary(indexed), plan_count_skip: planSummary(skip) };
    }
    await client.query("RESET plan_cache_mode;");
    await client.query("RESET synchronous_commit;");
    await client.query("RESET session_replication_role;");
  }
  // The batches and the shared checks (RFC 0052). Each kind has a control: its reference again.
  // The publications go to one consumer group with no consumer, so each event waits.
  if (selected.has('batch'))
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-micro-batch\",\"event\":\"created\",\"schema\":{\"type\":\"object\"}}'::JSONB);");
    await client.query("CALL log_insert ('system consumer coordination', 'qa-micro-batch', 'consumer group subscription registered', '1.0', '{\"consumer_group_name\":\"qa-micro-batch\",\"aggregate\":\"qa-micro-batch\",\"event\":\"created\",\"version\":\"1.0\"}'::JSONB);");
    await client.query("CALL connections_identify (NULL);");
    const source = async signature => (await client.query("SELECT\n  pg_catalog.pg_get_functiondef($1::REGPROCEDURE) AS definition,\n  p.prosrc\nFROM\n  pg_catalog.pg_proc AS p\nWHERE\n  p.oid = $1::REGPROCEDURE;", [signature])).rows[0];
    const append = await source('log_insert_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)');
    const checkEvent = await source('log_insert_check_event(TEXT,TEXT)');
    const checked = await source('log_insert_checked(TEXT,TEXT,TEXT,TEXT,JSONB,UUID)');
    await client.query(appendShared(append.definition, checkEvent.prosrc, checked.prosrc));
    await client.query(batchProcedure);
    // Each round leaves 2000 dead rows. Autovacuum would remove them at random times, so it is
    // off, and each design gets the same VACUUM and a pause before its round (RFC 0052).
    for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} SET (autovacuum_enabled = OFF);`);
    const kinds = { batch_append: { single: 'append_single', batch: 'append_batch', control: 'append_single' },
      batch_publish: { single: 'publish_single', batch: 'publish_batch', control: 'publish_single' },
      append_checks: { inline: 'append_single', shared: 'append_shared', control: 'append_single' } };
    for (const [kind, designs] of Object.entries(kinds)) rounds[kind] = Object.fromEntries(Object.keys(designs).map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const [kind, designs] of Object.entries(kinds))
      {
        const names = Object.keys(designs);
        for (let index = 0; index < names.length; index++)
        {
          const name = names[(index + round) % names.length];
          await client.query("VACUUM log,\nconsumer_queues;");
          await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
          // 2000 events in a round: a round of 500 lasted about 2 periods of the CPU quota, and
          // its control was 1.14 (RFC 0052).
          const { microseconds } = (await client.query("CALL qa_micro_batch ($1, 100, 20, NULL);", [designs[name]])).rows[0];
          if (round >= 5) rounds[kind][name].push(microseconds);
        }
      }
    }
    for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} RESET (autovacuum_enabled);`);
  }
  // The notification alone (RFC 0057): the lineage, the code before it, the lineage with the
  // lookup of the attempt numbers, and a control.
  if (selected.has('recovery-notify'))
  {
    await client.query(orReplace(recoveryBaseFile('0044-event-notification-form.sql')));
    await client.query(orReplace(recoveryBaseFile('0075-consumer-queues-notifications.sql').replace('CREATE FUNCTION consumer_queues_notifications (', 'CREATE FUNCTION qa_old_notifications (')));
    await client.query(recoveryNotifyProcedure);
    const names = ['lineage', 'base', 'lookup', 'control'];
    rounds.recovery_notify = Object.fromEntries(names.map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (let index = 0; index < names.length; index++)
      {
        const name = names[(index + round) % names.length];
        const { microseconds } = (await client.query("CALL qa_micro_recovery_notify ($1, 5000, NULL);", [name === 'control' ? 'lineage' : name])).rows[0];
        if (round >= 5) rounds.recovery_notify[name].push(microseconds);
      }
    }
  }
  // The recovery modes (RFC 0057). The cycle: the lineage, the code before it, and a control,
  // the lineage again. The closure, with 1, 10 and 100 confirmed events: the dead letters of
  // ACK_RECOVERY, the recoveries of DLQ_RECOVERY, the dead letters of the code before, and a
  // control. Each design installs its code and indexes before its round, so each round has the
  // same DDL and plan invalidation.
  const recovery = {};
  if (selected.has('recovery'))
  {
    // A full run replaced the check with a choice of designs, so the lineage check comes back.
    await client.query(lineage);
    await standInConnections(client, consumers);
    const groups = { cycle: ['qa-micro-recovery', {}], ack: ['qa-micro-close-ack', {}], dlq: ['qa-micro-close-dlq', { recovery_mode: 'DLQ_RECOVERY', recovery_limit: 3 }] };
    for (const [name, mode] of Object.values(groups))
    {
      await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [name]);
      await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $1::TEXT, 'event', 'created'::TEXT, 'version', '1.0') || $2::JSONB);", [name, mode]);
      await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'consumer_id', $2::TEXT), NULL, $2::UUID);", [name, consumers[7]]);
    }
    // The renamed notification routines of the code before, beside the lineage's.
    await client.query(orReplace(recoveryBaseFile('0044-event-notification-form.sql')));
    await client.query(orReplace(recoveryBaseFile('0075-consumer-queues-notifications.sql').replace('CREATE FUNCTION consumer_queues_notifications (', 'CREATE FUNCTION qa_old_notifications (')));
    await client.query(recoveryBaseFile('0062-consumer-queues-notify.sql').replace('CREATE PROCEDURE consumer_queues_notify (', 'CREATE PROCEDURE qa_old_notify (').replace('consumer_queues_notifications (', 'qa_old_notifications ('));
    const definition = async signature => (await client.query("SELECT\n  pg_catalog.pg_get_functiondef($1::REGPROCEDURE) AS definition,\n  COALESCE(p.proconfig, '{}') AS config\nFROM\n  pg_catalog.pg_proc AS p\nWHERE\n  p.oid = $1::REGPROCEDURE;", [signature])).rows[0];
    const publication = await definition('log_insert_and_queue(TEXT,TEXT,TEXT,TEXT,JSONB,UUID,TEXT[])');
    if (!publication.definition.includes('CALL consumer_queues_notify (')) throw new Error('log_insert_and_queue changed: update the recovery step');
    const code = { lineage: [publication.definition], base: [oldNotify(publication.definition)] };
    for (const [file, signature] of recoveryRoutines)
    {
      const current = await definition(signature);
      code.lineage.push(current.definition);
      code.base.push(oldNotify(orReplace(recoveryBaseFile(file))), ...current.config.map(setting => `ALTER ROUTINE ${signature} SET ${setting.replace('=', ' = ')};`));
    }
    const trigger = (await client.query("SELECT\n  pg_catalog.pg_get_triggerdef(t.oid) AS definition\nFROM\n  pg_catalog.pg_trigger AS t\nWHERE\n  t.tgname = 'on_time_work_event';")).rows[0].definition;
    const indexes = { lineage: [], base: [] };
    for (const file of recoveryIndexes)
    {
      const name = file.slice(5, -4).replaceAll('-', '_');
      indexes.lineage.push([name, (await client.query("SELECT\n  pg_catalog.pg_get_indexdef($1::REGCLASS) AS definition;", [name])).rows[0].definition]);
      indexes.base.push([name, recoveryBaseFile(file)]);
    }
    const install = async version =>
    {
      for (const statement of code[version]) await client.query(statement);
      await client.query("DROP TRIGGER on_time_work_event ON log;");
      await client.query(version === 'lineage' ? trigger : recoveryBaseFile('0145-on-time-work-event-trigger.sql'));
      for (const [name, create] of indexes[version])
      {
        await client.query(`DROP INDEX ${name};`);
        await client.query(create);
      }
      await client.query("VACUUM log,\nconsumer_queues;");
      await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
    };
    await client.query(recoveryCycleProcedure);
    await client.query(recoveryCloseProcedure);
    for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} SET (autovacuum_enabled = OFF);`);
    const cycleDesigns = { lineage: 'lineage', base: 'base', control: 'lineage' };
    const closeDesigns = { dead_letter: ['ack', 'lineage'], recovery: ['dlq', 'lineage'], base: ['ack', 'base'], control: ['ack', 'lineage'] };
    const closeSizes = { 1: 40, 10: 10, 100: 3 };
    for (const call of ['publish', 'confirm', 'finalize']) rounds[`recovery_${call}`] = Object.fromEntries(Object.keys(cycleDesigns).map(name => [name, []]));
    for (const size of Object.keys(closeSizes)) rounds[`recovery_close_${size}`] = Object.fromEntries(Object.keys(closeDesigns).map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      const names = Object.keys(cycleDesigns);
      for (let index = 0; index < names.length; index++)
      {
        const name = names[(index + round) % names.length];
        await install(cycleDesigns[name]);
        const times = (await client.query("CALL qa_micro_recovery_cycle ($1, $2, 20, 300, NULL, NULL, NULL);", [groups.cycle[0], consumers[7]])).rows[0];
        if (round >= 5) for (const call of ['publish', 'confirm', 'finalize']) rounds[`recovery_${call}`][name].push(times[`${call}_us`]);
      }
      for (const [size, operations] of Object.entries(closeSizes))
      {
        const closeNames = Object.keys(closeDesigns);
        for (let index = 0; index < closeNames.length; index++)
        {
          const name = closeNames[(index + round) % closeNames.length];
          const [group, version] = closeDesigns[name];
          await install(version);
          const { microseconds } = (await client.query("CALL qa_micro_recovery_close ($1, $2, $3, 1, $4, NULL);", [groups[group][0], consumers[7], Number(size), operations])).rows[0];
          if (round >= 5) rounds[`recovery_close_${size}`][name].push(microseconds);
        }
      }
    }
    await install('lineage');
    for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} RESET (autovacuum_enabled);`);
    for (const key of Object.keys(rounds).filter(name => name.startsWith('recovery_'))) recovery[key] = summaries(rounds[key]);
  }
  // The parts of the recovery modes on the hot path (RFC 0057, review R1), each alone: the six
  // unconfirmed indexes with the extra predicate against the code before them, and the trigger
  // of the rare events with the extra value in its WHEN list against the trigger before it. The
  // queue lifecycle of the group indexes measures each part, so the rest of the code is the
  // same in each design. The control is the lineage again. Each design runs the same DDL, and
  // a pause lets the CPU quota recover before the timed round, as in the group indexes step.
  const recoveryParts = {};
  if (selected.has('recovery-parts'))
  {
    await client.query("SELECT\n  pg_catalog.set_config('qa.release', 'none', FALSE);");
    const lineageIndexes = [];
    const baseIndexes = [];
    for (const file of recoveryIndexes)
    {
      const name = file.slice(5, -4).replaceAll('-', '_');
      lineageIndexes.push([name, (await client.query("SELECT\n  pg_catalog.pg_get_indexdef($1::REGCLASS) AS definition;", [name])).rows[0].definition]);
      baseIndexes.push([name, recoveryBaseFile(file)]);
    }
    const lineageTrigger = (await client.query("SELECT\n  pg_catalog.pg_get_triggerdef(t.oid) AS definition\nFROM\n  pg_catalog.pg_trigger AS t\nWHERE\n  t.tgname = 'on_time_work_event';")).rows[0].definition;
    const baseTrigger = recoveryBaseFile('0145-on-time-work-event-trigger.sql');
    const createIndexes = async indexes =>
    {
      for (const [name, create] of indexes)
      {
        await client.query(`DROP INDEX ${name};`);
        await client.query(create);
      }
    };
    const createTrigger = async create =>
    {
      await client.query("DROP TRIGGER on_time_work_event ON log;");
      await client.query(create);
    };
    const parts = {
      recovery_parts_indexes: { lineage: () => createIndexes(lineageIndexes), base: () => createIndexes(baseIndexes) },
      recovery_parts_trigger: { lineage: () => createTrigger(lineageTrigger), base: () => createTrigger(baseTrigger) },
    };
    const designs = { lineage: 'lineage', base: 'base', control: 'lineage' };
    for (const key of Object.keys(parts)) rounds[key] = Object.fromEntries(Object.keys(designs).map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const [key, install] of Object.entries(parts))
      {
        const names = Object.keys(designs);
        for (let index = 0; index < names.length; index++)
        {
          const name = names[(index + round) % names.length];
          await install[designs[name]]();
          await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
          const { each } = (await client.query("SELECT\n  qa_micro_lifecycle ($1, $2, $3, $4) AS each;", [lifecycleGroup, consumers[0], 'event finalized', 600])).rows[0];
          if (round >= 5) rounds[key][name].push(each);
        }
      }
    }
    await parts.recovery_parts_indexes.lineage();
    await parts.recovery_parts_trigger.lineage();
    for (const key of Object.keys(parts)) recoveryParts[key] = summaries(rounds[key]);
    // The column consumer_recoveries is in each row of both designs, so it is not timed. Its
    // size is a fact: the mean row of the lifecycle group with it and without its 4 bytes.
    recoveryParts.recovery_parts_row_bytes = (await client.query("SELECT\n  pg_catalog.avg(pg_catalog.pg_column_size(q.*))::DOUBLE PRECISION AS with_column,\n  pg_catalog.avg(pg_catalog.pg_column_size(q.*) - pg_catalog.pg_column_size(q.consumer_recoveries))::DOUBLE PRECISION AS without_column\nFROM\n  consumer_queues AS q\nWHERE\n  q.consumer_group_name = $1;", [lifecycleGroup])).rows[0];
  }
  // Idempotent events (RFC 0057, question 4), with the limits of RFC 0057, "Benchmark plan",
  // set before the run. Where the check runs, for an append that is not idempotent: the
  // reference (45c8ffe), the lineage (the flag from the validator cache, the check in the
  // validation trigger), a check in log_insert with a lookup of the contract, and a control.
  // Then the cost of an idempotent append, a hit and a miss, against an append that is not
  // idempotent. Then the probe alone, for each design of the lookup and root size, and the
  // write that each design adds.
  const idempotent = {};
  if (selected.has('idempotent'))
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-idem-bench\",\"event\":\"plain\",\"schema\":{\"type\":\"object\"}}'::JSONB);");
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-idem-bench\",\"event\":\"once\",\"idempotent\":true,\"schema\":{\"type\":\"object\"}}'::JSONB);");
    // 100,000 events in 10,000 roots of 10 events, the roots of the probes, and 400 roots of 15
    // events for the misses on a root with history. The seed skips the triggers and writes the
    // rows of the projection aggregates itself, as the lifecycle seed does.
    await client.query("BEGIN;");
    await client.query("SET LOCAL session_replication_role = REPLICA;");
    const seed = (roots, sql) => client.query(`WITH seeded AS
(
  INSERT INTO log (aggregate, root, event, version, event_body)
  SELECT
    'qa-idem-bench',
    r.root,
    r.event,
    '1.0',
    '{}'::JSONB
  FROM (${sql}) AS r (root, event, n)
  ORDER BY
  r.root,
  r.n
  RETURNING
  event_id,
  aggregate,
  root
)
  INSERT INTO aggregates (aggregate, root, event_id)
  SELECT
    aggregate,
    root,
    event_id
  FROM
    seeded;`, roots);
    await seed([], "SELECT\n  'r' || (n / 10),\n  'plain',\n  n\nFROM\n  pg_catalog.generate_series(0, 99999) AS n");
    await seed([], "SELECT\n  'w-' || (n / 15 + 1),\n  'plain',\n  n\nFROM\n  pg_catalog.generate_series(0, 15 * 2100 - 1) AS n");
    for (const size of [1, 15, 100])
    {
      await seed([], `SELECT\n  'p-hit-${size}',\n  CASE WHEN n = 0 THEN 'once' ELSE 'plain' END,\n  n\nFROM\n  pg_catalog.generate_series(0, ${size - 1}) AS n`);
      await seed([], `SELECT\n  'p-miss-${size}',\n  'plain',\n  n\nFROM\n  pg_catalog.generate_series(0, ${size - 1}) AS n`);
    }
    await client.query("COMMIT;");
    await client.query("CREATE TABLE qa_idempotent_roots\n(\n  aggregate TEXT NOT NULL,\n  root TEXT NOT NULL,\n  event TEXT NOT NULL,\n  event_id UUID NOT NULL,\n  PRIMARY KEY (aggregate, root, event)\n);");
    await client.query("INSERT INTO qa_idempotent_roots (aggregate, root, event, event_id)\nSELECT\n  aggregate,\n  root,\n  event,\n  event_id\nFROM\n  log\nWHERE\n  aggregate = 'qa-idem-bench'\n  AND event = 'once';");
    await client.query("VACUUM ANALYZE log;");
    await client.query("VACUUM ANALYZE aggregates;");
    await client.query("VACUUM ANALYZE qa_idempotent_roots;");
    // The connection of this session is committed, so each round identifies it from the cache.
    await client.query("CALL connections_identify (NULL);");
    const definition = async signature => (await client.query("SELECT\n  pg_catalog.pg_get_functiondef($1::REGPROCEDURE) AS definition,\n  COALESCE(p.proconfig, '{}') AS config\nFROM\n  pg_catalog.pg_proc AS p\nWHERE\n  p.oid = $1::REGPROCEDURE;", [signature])).rows[0];
    const lineageTrigger = (await definition('contract_validate_trigger()')).definition;
    const lineageInsert = (await definition('log_insert(TEXT,TEXT,TEXT,TEXT,JSONB,UUID,UUID)')).definition;
    const entry = await definition('log_insert_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB)');
    const entryConfig = entry.config.map(setting => `ALTER ROUTINE log_insert_with_retry(TEXT,TEXT,TEXT,TEXT,JSONB) SET ${setting.replace('=', ' = ')};`);
    const baseProcedures = idempotentBaseFile('sql/5-procedure.sql');
    const baseValidate = baseProcedures.slice(baseProcedures.indexOf('CREATE PROCEDURE contract_validate ('), baseProcedures.indexOf('$$;', baseProcedures.indexOf('CREATE PROCEDURE contract_validate (')) + 3).replace('CREATE PROCEDURE contract_validate (', 'CREATE OR REPLACE PROCEDURE qa_old_contract_validate (');
    await client.query(baseValidate);
    const baseTrigger = "CREATE OR REPLACE FUNCTION contract_validate_trigger ()\n  RETURNS TRIGGER\n  LANGUAGE plpgsql\n  AS $trigger$\nBEGIN\n  CALL qa_old_contract_validate (NEW.aggregate, NEW.event, NEW.version, NEW.event_body);\n  RETURN NEW;\nEND;\n$trigger$;";
    const insertAnchor = '  INSERT INTO log (event_id, aggregate, root, event, version, event_body, connection_id)';
    if (lineageInsert.split(insertAnchor).length !== 2) throw new Error('log_insert changed: update the idempotent step');
    const checkedInsert = lineageInsert.replace(insertAnchor, `  IF EXISTS
  (
    SELECT
    FROM
      contract AS c
    WHERE
      c.aggregate = log_insert.aggregate
      AND c.event = log_insert.event
      AND c.version = log_insert.version
      AND c.idempotent
  ) THEN
    IF aggregate_root_event_id (log_insert.aggregate, log_insert.root, log_insert.event) IS NOT NULL THEN
      RETURN;
    END IF;
  END IF;
${insertAnchor}`);
    const designs = {
      lineage: [lineageTrigger, lineageInsert, entry.definition, ...entryConfig],
      base: [baseTrigger, lineageInsert, orReplace(idempotentBaseFile('lineage/0008-log-insert-with-retry.sql')), ...entryConfig],
      check_in_insert: [baseTrigger, checkedInsert, entry.definition, ...entryConfig],
    };
    const install = async version =>
    {
      for (const statement of designs[version]) await client.query(statement);
      await client.query("SELECT\n  pg_catalog.pg_sleep(0.2);");
    };
    await client.query(idempotentAppendProcedure);
    await client.query(idempotentProbeProcedure);
    await client.query(idempotentTableInsertProcedure);
    await client.query("ALTER TABLE log SET (autovacuum_enabled = OFF);");
    const placeDesigns = { base: 'base', lineage: 'lineage', check_in_insert: 'check_in_insert', control: 'base' };
    const costDesigns = ['plain', 'hit', 'miss_new', 'miss_15'];
    const probeDesigns = ['aggregates', 'index', 'table', 'control'];
    const indexDesigns = { none: false, index: true, control: false };
    rounds.idempotent_place_single = Object.fromEntries(Object.keys(placeDesigns).map(name => [name, []]));
    rounds.idempotent_place_batch = Object.fromEntries(Object.keys(placeDesigns).map(name => [name, []]));
    rounds.idempotent_cost = Object.fromEntries(costDesigns.map(name => [name, []]));
    rounds.idempotent_index_write = Object.fromEntries(Object.keys(indexDesigns).map(name => [name, []]));
    rounds.idempotent_table_insert = { insert: [] };
    for (const size of [1, 15, 100]) for (const found of ['hit', 'miss']) rounds[`idempotent_probe_${size}_${found}`] = Object.fromEntries(probeDesigns.map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      const names = Object.keys(placeDesigns);
      for (let index = 0; index < names.length; index++)
      {
        const name = names[(index + round) % names.length];
        await install(placeDesigns[name]);
        const single = (await client.query("CALL qa_micro_idempotent_append ('single', 50, 2000, NULL);")).rows[0].microseconds;
        await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
        const batch = (await client.query("CALL qa_micro_idempotent_append ('batch', 2, 20, NULL);")).rows[0].microseconds;
        if (round >= 5)
        {
          rounds.idempotent_place_single[name].push(single);
          rounds.idempotent_place_batch[name].push(batch);
        }
      }
      await install('lineage');
      for (let index = 0; index < costDesigns.length; index++)
      {
        const name = costDesigns[(index + round) % costDesigns.length];
        await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
        const { microseconds } = (await client.query("CALL qa_micro_idempotent_append ($1, 50, 2000, NULL);", [name === 'plain' ? 'single' : name])).rows[0];
        if (round >= 5) rounds.idempotent_cost[name].push(microseconds);
      }
      // The index design needs its index for the probe. It is built for the probes and the
      // writes of the round, and dropped after them, so the other parts do not pay for it.
      const indexNames = Object.keys(indexDesigns);
      for (let index = 0; index < indexNames.length; index++)
      {
        const name = indexNames[(index + round) % indexNames.length];
        await client.query("DROP INDEX IF EXISTS qa_log_root_event;");
        if (indexDesigns[name]) await client.query("CREATE INDEX qa_log_root_event ON log (aggregate, root, event, event_id);");
        await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
        const { microseconds } = (await client.query("CALL qa_micro_idempotent_append ('single', 50, 2000, NULL);")).rows[0];
        if (round >= 5) rounds.idempotent_index_write[name].push(microseconds);
      }
      await client.query("DROP INDEX IF EXISTS qa_log_root_event;");
      await client.query("CREATE INDEX qa_log_root_event ON log (aggregate, root, event, event_id);");
      await client.query("ANALYZE log;");
      for (const size of [1, 15, 100])
      {
        for (const found of ['hit', 'miss'])
        {
          for (let index = 0; index < probeDesigns.length; index++)
          {
            const name = probeDesigns[(index + round) % probeDesigns.length];
            await client.query("SELECT\n  pg_catalog.pg_sleep(0.1);");
            const { microseconds } = (await client.query("CALL qa_micro_idempotent_probe ($1, $2, $3, NULL);", [name === 'control' ? 'aggregates' : name, `p-${found}-${size}`, size === 100 ? 4000 : 20000])).rows[0];
            if (round >= 5) rounds[`idempotent_probe_${size}_${found}`][name].push(microseconds);
          }
        }
      }
      await client.query("DROP INDEX qa_log_root_event;");
      const { microseconds } = (await client.query("CALL qa_micro_idempotent_table_insert (300, NULL);")).rows[0];
      if (round >= 5) rounds.idempotent_table_insert.insert.push(microseconds);
    }
    await install('lineage');
    await client.query("ALTER TABLE log RESET (autovacuum_enabled);");
    for (const key of Object.keys(rounds).filter(name => name.startsWith('idempotent_') && name !== 'idempotent_table_insert')) idempotent[key] = summaries(rounds[key]);
    idempotent.idempotent_table_insert = { insert_median_us: at(rounds.idempotent_table_insert.insert, 0.5) };
  }
  // The connection watcher (RFC 0057, question 7), with the limits of RFC 0057, "Benchmark
  // plan", set before the run. The job is paused, so only the timed runs read the tables. The
  // idle scan at 10, 100 and 1000 online consumers, in groups of 10, each with 3 offline rows of
  // earlier connections: the scan of the lineage, a lookup for each consumer, and a control.
  // Each consumer is a stand-in on one of the server processes that stay open, so the
  // benchmark drops the uniqueness of the process and its start time. Then the work of the run
  // log in each run, and a whole idle run at 1000 consumers.
  const watcher = {};
  if (selected.has('watcher'))
  {
    await pauseWatcher(client);
    const constraint = (await client.query("SELECT\n  c.conname\nFROM\n  pg_catalog.pg_constraint AS c\nWHERE\n  c.conrelid = 'connections'::REGCLASS\n  AND c.contype = 'u';")).rows[0].conname;
    await client.query(`ALTER TABLE connections
  DROP CONSTRAINT ${constraint};`);
    await client.query(watcherLookupFunction);
    await client.query(watcherScanProcedure);
    await client.query(watcherCleanupProcedure);
    await client.query(watcherRunProcedure);
    const live = (await client.query("SELECT\n  s.pid,\n  s.backend_start\nFROM\n  pg_catalog.pg_stat_activity AS s\nWHERE\n  s.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker')\nORDER BY\n  s.pid;")).rows;
    let registered = 0;
    const scanDesigns = ['scan', 'lookup', 'control'];
    const sizes = { 10: 4000, 100: 1500, 1000: 200 };
    for (const [size, operations] of Object.entries(sizes))
    {
      const adding = Number(size) - registered;
      await client.query("WITH added AS\n(\n  SELECT\n    pg_catalog.uuidv7 () AS online_id,\n    n\n  FROM\n    pg_catalog.generate_series($1::INTEGER + 1, $1::INTEGER + $2::INTEGER) AS n\n),\nlive AS\n(\n  SELECT\n    l.pid,\n    l.backend_start,\n    pg_catalog.row_number() OVER (ORDER BY l.pid) AS ordinal\n  FROM\n    pg_catalog.pg_stat_activity AS l\n  WHERE\n    l.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker')\n),\nconnected AS\n(\n  INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)\n  SELECT\n    a.online_id,\n    l.pid,\n    l.backend_start,\n    SESSION_USER\n  FROM\n    added AS a\n    JOIN live AS l ON l.ordinal = a.n % $3::INTEGER + 1\n  RETURNING\n    connection_id\n)\n  INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, pg_session_user)\n  SELECT\n    'qa-watch-' || (a.n / 10),\n    a.online_id,\n    pg_catalog.now(),\n    SESSION_USER\n  FROM\n    added AS a\n    JOIN connected AS c ON c.connection_id = a.online_id;", [registered, adding, live.length]);
      await client.query("WITH added AS\n(\n  SELECT\n    pg_catalog.uuidv7 () AS offline_id,\n    n\n  FROM\n    pg_catalog.generate_series(1, $1::INTEGER * 3) AS n\n),\nconnected AS\n(\n  INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user)\n  SELECT\n    a.offline_id,\n    0,\n    'epoch'::TIMESTAMPTZ + a.n * INTERVAL '1 microsecond',\n    SESSION_USER\n  FROM\n    added AS a\n  RETURNING\n    connection_id\n)\n  INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, consumer_offline, pg_session_user)\n  SELECT\n    'qa-watch-' || ((a.n + $2::INTEGER * 3) / 30),\n    c.connection_id,\n    pg_catalog.now() - INTERVAL '1 day',\n    pg_catalog.now() - INTERVAL '1 day',\n  SESSION_USER\nFROM\n  added AS a\n  JOIN connected AS c ON c.connection_id = a.offline_id;", [adding, registered]);
      registered = Number(size);
      await client.query("VACUUM ANALYZE consumers;");
      await client.query("VACUUM ANALYZE connections;");
      rounds[`watcher_scan_${size}`] = Object.fromEntries(scanDesigns.map(name => [name, []]));
      for (let round = 0; round < 5 + ROUNDS; round++)
      {
        for (let index = 0; index < scanDesigns.length; index++)
        {
          const name = scanDesigns[(index + round) % scanDesigns.length];
          await client.query("SELECT\n  pg_catalog.pg_sleep(0.1);");
          const { microseconds } = (await client.query("CALL qa_micro_watcher_scan ($1, $2, NULL);", [name === 'control' ? 'scan' : name, name === 'lookup' ? Math.max(1, Math.round(operations / 20)) : operations])).rows[0];
          if (round >= 5) rounds[`watcher_scan_${size}`][name].push(microseconds);
        }
      }
      watcher[`watcher_scan_${size}`] = summaries(rounds[`watcher_scan_${size}`]);
    }
    // The run log: 10 minutes of the watcher, an hour of the pacer, and the index builder.
    const jobs = Object.fromEntries((await client.query("SELECT\n  j.jobname,\n  j.jobid\nFROM\n  cron.job AS j;")).rows.map(row => [row.jobname, row.jobid]));
    await client.query("INSERT INTO cron.job_run_details (jobid, job_pid, DATABASE, username, command, status, start_time, end_time)\nSELECT\n  $1::BIGINT,\n  1,\n  'micro',\n  'owner_log',\n  'CALL connections_watch ()',\n  'succeeded',\n  pg_catalog.now() - n * INTERVAL '1 second',\n  pg_catalog.now() - n * INTERVAL '1 second'\nFROM\n  pg_catalog.generate_series(1, 599) AS n;", [jobs['connection watcher']]);
    await client.query("INSERT INTO cron.job_run_details (jobid, job_pid, DATABASE, username, command, status, start_time, end_time)\nSELECT\n  CASE WHEN n <= 60 THEN\n    $1::BIGINT\n  ELSE\n    $2::BIGINT\n  END,\n  1,\n  'micro',\n  'owner_log',\n  'CALL consumer_queues_pace ()',\n  'succeeded',\n  pg_catalog.now() - n * INTERVAL '10 seconds',\n  pg_catalog.now() - n * INTERVAL '10 seconds'\nFROM\n  pg_catalog.generate_series(1, 420) AS n;", [jobs.pacer, jobs['index builder']]);
    await client.query("VACUUM ANALYZE cron.job_run_details;");
    const cleanupDesigns = ['each_run', 'each_minute', 'log_run_off', 'control'];
    rounds.watcher_cleanup = Object.fromEntries(cleanupDesigns.map(name => [name, []]));
    rounds.watcher_run_1000 = { run: [] };
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (let index = 0; index < cleanupDesigns.length; index++)
      {
        const name = cleanupDesigns[(index + round) % cleanupDesigns.length];
        if (name !== 'log_run_off') await client.query("SELECT\n  pg_catalog.pg_sleep(0.1);");
        const { microseconds } = name === 'log_run_off' ? { microseconds: 0 } : (await client.query("CALL qa_micro_watcher_cleanup ($1, $2, $3, NULL);", [name === 'control' ? 'each_run' : name, jobs['connection watcher'], name === 'each_minute' ? 6000 : 600])).rows[0];
        if (round >= 5) rounds.watcher_cleanup[name].push(microseconds);
      }
      await client.query("SELECT\n  pg_catalog.pg_sleep(0.1);");
      const { microseconds } = (await client.query("CALL qa_micro_watcher_run (200, NULL);")).rows[0];
      if (round >= 5) rounds.watcher_run_1000.run.push(microseconds);
    }
    const cleanup = { ...rounds.watcher_cleanup };
    delete cleanup.log_run_off;
    watcher.watcher_cleanup = { ...summaries(cleanup), log_run_off_median_us: 0 };
    watcher.watcher_run_1000 = { run_median_us: at(rounds.watcher_run_1000.run, 0.5), run_p25_us: at(rounds.watcher_run_1000.run, 0.25), run_p75_us: at(rounds.watcher_run_1000.run, 0.75) };
    await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
  }
  // The lookup of the root again (RFC 0057, run d), with the limits of RFC 0057, "Rerun of the
  // comparisons that were not valid", set before the run. Each part runs its designs in a
  // balanced order. First the write of the index on an append that is not idempotent. Then a
  // whole idempotent append for each design: (a) the projection, as built; (b) the index, which
  // exists for the append; (c) the table, with a row written by the validation trigger when the
  // append is not skipped. Then the probe alone. The appends roll back, so the tables are
  // vacuumed after each round, outside the timing.
  const idempotentLookup = {};
  if (selected.has('idempotent-lookup'))
  {
    const aggregate = 'qa-idem-lookup';
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'plain', 'schema', '{\"type\":\"object\"}'::JSONB));", [aggregate]);
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'once', 'idempotent', TRUE, 'schema', '{\"type\":\"object\"}'::JSONB));", [aggregate]);
    const warmup = 50;
    const operations = 1500;
    // 100,000 events in 10,000 roots of 10 events. The roots of the probes and the hits, with
    // the event first. For the misses, warmup + operations roots of each size without it. The
    // seed skips the triggers and writes the rows of the projection aggregates itself.
    await client.query("BEGIN;");
    await client.query("SET LOCAL session_replication_role = REPLICA;");
    const seed = sql => client.query(`WITH seeded AS
(
  INSERT INTO log (aggregate, root, event, version, event_body)
  SELECT
    '${aggregate}',
    r.root,
    r.event,
    '1.0',
    '{}'::JSONB
  FROM (${sql}) AS r (root, event, n)
  ORDER BY
  r.n
  RETURNING
  event_id,
  aggregate,
  root
)
  INSERT INTO aggregates (aggregate, root, event_id)
  SELECT
    aggregate,
    root,
    event_id
  FROM
    seeded;`);
    await seed("SELECT\n  'r' || (n / 10),\n  'plain',\n  n\nFROM\n  pg_catalog.generate_series(0, 99999) AS n");
    for (const size of [1, 15, 100])
    {
      await seed(`SELECT\n  'p-hit-${size}',\n  CASE WHEN n = 0 THEN 'once' ELSE 'plain' END,\n  n\nFROM\n  pg_catalog.generate_series(0, ${size - 1}) AS n`);
      await seed(`SELECT\n  'p-miss-${size}',\n  'plain',\n  n\nFROM\n  pg_catalog.generate_series(0, ${size - 1}) AS n`);
      await seed(`SELECT\n  'm${size}-' || (n / ${size} + 1),\n  'plain',\n  n\nFROM\n  pg_catalog.generate_series(0, ${size * (warmup + operations)} - 1) AS n`);
    }
    await client.query("COMMIT;");
    await client.query("CREATE TABLE qa_idempotent_lookup_roots\n(\n  aggregate TEXT NOT NULL,\n  root TEXT NOT NULL,\n  event TEXT NOT NULL,\n  event_id UUID NOT NULL,\n  PRIMARY KEY (aggregate, root, event)\n);");
    // The owner runs the validation trigger, so it reads and writes the table of design c.
    await client.query("GRANT SELECT, INSERT ON qa_idempotent_lookup_roots TO PUBLIC;");
    await client.query("INSERT INTO qa_idempotent_lookup_roots (aggregate, root, event, event_id)\nSELECT\n  aggregate,\n  root,\n  event,\n  event_id\nFROM\n  log\nWHERE\n  aggregate = $1\n  AND event = 'once';", [aggregate]);
    const vacuum = async () =>
    {
      for (const table of ['log', 'aggregates', 'qa_idempotent_lookup_roots']) await client.query(`VACUUM ANALYZE ${table};`);
    };
    await vacuum();
    await client.query("CALL connections_identify (NULL);");
    const definition = async signature => (await client.query("SELECT\n  pg_catalog.pg_get_functiondef($1::REGPROCEDURE) AS definition;", [signature])).rows[0].definition;
    const lineageTrigger = await definition('contract_validate_trigger()');
    const lineageLookup = await definition('aggregate_root_event_id(TEXT,TEXT,TEXT)');
    const probeAnchor = "    IF aggregate_root_event_id (NEW.aggregate, NEW.root, NEW.event) IS NOT NULL THEN\n      RETURN NULL;\n    END IF;\n";
    if (lineageTrigger.split(probeAnchor).length !== 2) throw new Error('contract_validate_trigger changed: update the idempotent-lookup step');
    const lookupBody = (body) => `CREATE OR REPLACE FUNCTION aggregate_root_event_id (aggregate TEXT, root TEXT, event TEXT)
  RETURNS UUID
  LANGUAGE sql
  STABLE
  AS $lookup$
${body}
$lookup$;`;
    const designs = {
      aggregates: { index: false, statements: [lineageTrigger, lineageLookup] },
      index: { index: true, statements: [lineageTrigger, lookupBody("  SELECT\n    l.event_id\n  FROM\n    log AS l\n  WHERE\n    l.aggregate = $1\n    AND l.root = $2\n    AND l.event = $3\n  ORDER BY\n    l.event_id\n  LIMIT 1;")] },
      table: { index: false, statements: [lineageTrigger.replace(probeAnchor, `${probeAnchor}    INSERT INTO qa_idempotent_lookup_roots (aggregate, root, event, event_id)\n      VALUES (NEW.aggregate, NEW.root, NEW.event, NEW.event_id);\n`),
        lookupBody("  SELECT\n    t.event_id\n  FROM\n    qa_idempotent_lookup_roots AS t\n  WHERE\n    t.aggregate = $1\n    AND t.root = $2\n    AND t.event = $3;")] },
    };
    designs.control = designs.aggregates;
    // A change of the index is followed by a checkpoint and a pause, for each design, so the
    // writes of a build do not fall into the timing of the next design.
    const setIndex = async present =>
    {
      await client.query("DROP INDEX IF EXISTS qa_log_root_event;");
      if (present)
      {
        await client.query("CREATE INDEX qa_log_root_event ON log (aggregate, root, event, event_id);");
        await client.query("ANALYZE log;");
      }
      await client.query("CHECKPOINT;");
      await client.query("SELECT\n  pg_catalog.pg_sleep(0.5);");
    };
    const install = async name =>
    {
      for (const statement of designs[name].statements) await client.query(statement);
      await setIndex(designs[name].index);
    };
    await client.query(idempotentFullProcedure);
    await client.query(idempotentPlainProcedure);
    await client.query(idempotentLookupProbeProcedure);
    await client.query("ALTER TABLE log SET (autovacuum_enabled = OFF);");
    const writeDesigns = { none: false, index: true, control: false };
    const fullDesigns = Object.keys(designs);
    const probeDesigns = ['aggregates', 'index', 'table', 'control'];
    const probeOperations = { aggregates: { 1: 30000, 15: 12000, 100: 2500 }, index: 80000, table: 80000 };
    const cases = [1, 15, 100].flatMap(size => ['hit', 'miss'].map(found => [size, found]));
    rounds.idempotent_lookup_index_write = Object.fromEntries(Object.keys(writeDesigns).map(name => [name, []]));
    for (const [size, found] of cases)
    {
      rounds[`idempotent_full_${size}_${found}`] = Object.fromEntries(fullDesigns.map(name => [name, []]));
      rounds[`idempotent_lookup_probe_${size}_${found}`] = Object.fromEntries(probeDesigns.map(name => [name, []]));
    }
    const pause = seconds => client.query("SELECT\n  pg_catalog.pg_sleep($1);", [seconds]);
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      await install('aggregates');
      for (const name of balanced(Object.keys(writeDesigns), round))
      {
        await setIndex(writeDesigns[name]);
        await pause(0.3);
        const { microseconds } = (await client.query("CALL qa_micro_idempotent_plain ($1, $2, NULL);", [warmup, 2000])).rows[0];
        if (round >= 5) rounds.idempotent_lookup_index_write[name].push(microseconds);
      }
      for (const name of balanced(fullDesigns, round))
      {
        await install(name);
        for (const [size, found] of cases)
        {
          await pause(0.3);
          const { microseconds } = (await client.query("CALL qa_micro_idempotent_full ($1, $2, $3, $4, NULL);", [size, found === 'hit', warmup, operations])).rows[0];
          if (round >= 5) rounds[`idempotent_full_${size}_${found}`][name].push(microseconds);
        }
      }
      await install('aggregates');
      await setIndex(true);
      for (const [size, found] of cases)
      {
        for (const name of balanced(probeDesigns, round))
        {
          const design = name === 'control' ? 'aggregates' : name;
          const count = design === 'aggregates' ? probeOperations.aggregates[size] : probeOperations[design];
          await pause(0.3);
          const { microseconds } = (await client.query("CALL qa_micro_idempotent_lookup_probe ($1, $2, $3, NULL);", [design, `p-${found}-${size}`, count])).rows[0];
          if (round >= 5) rounds[`idempotent_lookup_probe_${size}_${found}`][name].push(microseconds);
        }
      }
      await setIndex(false);
      await vacuum();
    }
    await install('aggregates');
    await client.query("ALTER TABLE log RESET (autovacuum_enabled);");
    for (const key of Object.keys(rounds).filter(name => name.startsWith('idempotent_full_') || name.startsWith('idempotent_lookup_'))) idempotentLookup[key] = summaries(rounds[key]);
  }
  // The connection watcher again (RFC 0057, run d). The idle scan at 10 and 100 consumers, as
  // in the watcher step, in a balanced order with longer rounds. Then the CPU share of the job
  // at 1 and 2 seconds, at 100 and 1000 consumers: the CPU of the container in windows of 20 s
  // with the job at each interval, less that of a paused window next to it. The other jobs are
  // paused during the windows, and the client sends nothing.
  const watcherIdle = {};
  if (selected.has('watcher-idle'))
  {
    // The job runs the watcher before the loop (lineage 0180 of run d), at 1 and 2 seconds.
    const setJob = (name, values) => client.query("SELECT\n  cron.alter_job (j.jobid, schedule => $2, command => $3, active => $4)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = $1;", [name, values.schedule ?? null, values.command ?? null, values.active]);
    const { schedule, command } = (await client.query("SELECT\n  j.schedule,\n  j.command\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';")).rows[0];
    await pauseWatcher(client);
    await client.query(watcherTick('qa_connections_watch_tick'));
    await client.query(watcherLookupFunction);
    await client.query(watcherScanProcedure);
    await client.query(watcherRunProcedure);
    const register = await watchedConsumers(client);
    const pause = seconds => client.query("SELECT\n  pg_catalog.pg_sleep($1);", [seconds]);
    const scanDesigns = ['scan', 'lookup', 'control'];
    // Operations for a round of about 400 ms.
    const scanOperations = { 10: { scan: 8000, lookup: 3500 }, 100: { scan: 5000, lookup: 350 } };
    for (const size of [10, 100])
    {
      await register(size);
      const key = `watcher_idle_scan_${size}`;
      rounds[key] = Object.fromEntries(scanDesigns.map(name => [name, []]));
      for (let round = 0; round < 5 + ROUNDS; round++)
      {
        for (const name of balanced(scanDesigns, round))
        {
          const design = name === 'control' ? 'scan' : name;
          await pause(0.3);
          const { microseconds } = (await client.query("CALL qa_micro_watcher_scan ($1, $2, NULL);", [design, scanOperations[size][design]])).rows[0];
          if (round >= 5) rounds[key][name].push(microseconds);
        }
      }
      watcherIdle[key] = summaries(rounds[key]);
    }
    const others = (await client.query("SELECT\n  j.jobname\nFROM\n  cron.job AS j\nWHERE\n  j.active\n  AND j.jobname <> 'connection watcher';")).rows.map(row => row.jobname);
    for (const name of others) await setJob(name, { active: false });
    const windowSeconds = 20;
    const states = ['paused', '1 second', '2 seconds'];
    for (const size of [100, 1000])
    {
      await register(size);
      // The time of one run in the database, without pg_cron.
      const runs = [];
      for (let repetition = 0; repetition < 20; repetition++)
      {
        await pause(0.3);
        runs.push((await client.query("CALL qa_micro_watcher_run ($1, NULL);", [size === 1000 ? 200 : 1000])).rows[0].microseconds);
      }
      const windows = Object.fromEntries(states.map(state => [state, []]));
      const counts = Object.fromEntries(states.map(state => [state, []]));
      for (let repetition = 0; repetition < 6 + 1; repetition++)
      {
        for (const state of balanced(states, repetition))
        {
          if (state === 'paused') await setJob('connection watcher', { active: false });
          else await setJob('connection watcher', { schedule: state, command: 'CALL qa_connections_watch_tick ()', active: true });
          // The new schedule takes effect within a few seconds; then the window starts.
          await new Promise(done => setTimeout(done, 3000));
          const opened = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS at;")).rows[0].at;
          const startCpu = await containerCpu(container);
          const startClock = process.hrtime.bigint();
          await new Promise(done => setTimeout(done, windowSeconds * 1000));
          const usage = await containerCpu(container) - startCpu;
          const elapsed = Number(process.hrtime.bigint() - startClock) / 1000;
          // The runs that started in the window. The watcher deletes only rows older than 10 minutes.
          const { runs: runsStarted } = (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS runs\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'connection watcher'\n  AND d.start_time >= $1;", [opened])).rows[0];
          // The first repetition is a warm-up.
          if (repetition >= 1)
          {
            windows[state].push(usage / elapsed);
            counts[state].push(runsStarted);
          }
        }
      }
      await setJob('connection watcher', { active: false });
      const report = { run_in_database_median_us: at(runs, 0.5), run_in_database_p25_us: at(runs, 0.25), run_in_database_p75_us: at(runs, 0.75),
        paused_share_median: at(windows.paused, 0.5), window_seconds: windowSeconds };
      for (const state of ['1 second', '2 seconds'])
      {
        // The share of the job: each window less the paused window of the same repetition.
        const shares = windows[state].map((share, index) => share - windows.paused[index]);
        const name = state.replace(' ', '_');
        Object.assign(report, { [`${name}_share_median`]: at(shares, 0.5), [`${name}_share_p25`]: at(shares, 0.25), [`${name}_share_p75`]: at(shares, 0.75),
          [`${name}_runs_per_window_median`]: at(counts[state], 0.5),
          [`${name}_cpu_per_run_median_us`]: at(shares.map((share, index) => share * windowSeconds * 1000000 / Math.max(1, counts[state][index])), 0.5) });
      }
      rounds[`watcher_idle_interval_${size}`] = { ...windows, runs: counts, in_database: runs };
      watcherIdle[`watcher_idle_interval_${size}`] = report;
    }
    for (const name of others) await setJob(name, { active: true });
    await setJob('connection watcher', { schedule, command, active: true });
  }
  // The skip of a schedule run (RFC 0057, review W2): design w1 against design inout, with a
  // control, in a balanced order. A hit runs a schedule of an idempotent event whose root has
  // it; a miss runs a schedule of an event that is not idempotent. Limits set before the run:
  // the run is valid when the control is from 0.98 to 1.02. Design inout stays unless its
  // median over w1 is above 1.02 in a case.
  const scheduleSkip = {};
  if (selected.has('schedule-skip'))
  {
    const aggregate = 'qa-sched-bench';
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'plain', 'schema', '{\"type\":\"object\"}'::JSONB));", [aggregate]);
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'once', 'idempotent', TRUE, 'schema', '{\"type\":\"object\"}'::JSONB));", [aggregate]);
    const warmup = 50;
    const operations = 1000;
    const count = warmup + operations;
    // 100,000 events in 10,000 roots of 10 events, and a root of 15 events for each schedule.
    // The seed skips the triggers and writes the rows of the projection aggregates itself.
    await client.query("BEGIN;");
    await client.query("SET LOCAL session_replication_role = REPLICA;");
    await client.query(`WITH seeded AS
(
  INSERT INTO log (aggregate, root, event, version, event_body)
  SELECT
    $1,
    r.root,
    r.event,
    '1.0',
    '{}'::JSONB
  FROM
  (
    SELECT
      'r' || (n / 10),
      'plain',
      n
    FROM
      pg_catalog.generate_series(0, 99999) AS n
    UNION ALL
    SELECT
      'h' || (n / 15 + 1),
      CASE WHEN n % 15 = 0 THEN
        'once'
      ELSE
        'plain'
      END,
      100000 + n
    FROM
      pg_catalog.generate_series(0, 15 * $2 - 1) AS n
    UNION ALL
    SELECT
      'm' || (n / 15 + 1),
      'plain',
      200000 + n
    FROM
      pg_catalog.generate_series(0, 15 * $2 - 1) AS n
  ) AS r (root, event, n)
  ORDER BY
    r.n
  RETURNING
    event_id,
    aggregate,
    root
)
  INSERT INTO aggregates (aggregate, root, event_id)
  SELECT
    aggregate,
    root,
    event_id
  FROM
    seeded;`, [aggregate, count]);
    await client.query("COMMIT;");
    await client.query("CALL connections_identify (NULL);");
    for (const [prefix, event] of [['h', 'once'], ['m', 'plain']])
    {
      await client.query(`DO $seed$
DECLARE
  registered UUID;
BEGIN
  FOR n IN 1 .. ${count} LOOP
    CALL log_insert ('system consumer coordination', 'qa-sched-${prefix}' || n, 'schedule registered', '1.0', pg_catalog.jsonb_build_object('schedule_name', 'qa-sched-${prefix}' || n, 'aggregate', '${aggregate}', 'root', '${prefix}' || n, 'event', '${event}', 'version', '1.0', 'body', '{}'::JSONB, 'due_at', '2090-01-01T00:00:00Z', 'interval_seconds', 3600), registered);
    registered := NULL;
  END LOOP;
END;
$seed$;`);
    }
    for (const table of ['log', 'aggregates', 'schedules']) await client.query(`VACUUM ANALYZE ${table};`);
    const lineageRun = (await client.query("SELECT\n  pg_catalog.pg_get_functiondef('schedules_run(TEXT,TIMESTAMPTZ,UUID)'::REGPROCEDURE) AS definition;")).rows[0].definition;
    const designs = { w1: scheduleRunW1, control: scheduleRunW1, inout: lineageRun };
    await client.query(scheduleRunProcedure);
    // Each design records the skip of a hit and no skip for a miss.
    for (const name of ['w1', 'inout'])
    {
      await client.query(designs[name]);
      await client.query("BEGIN;");
      for (const prefix of ['h', 'm']) await client.query("CALL schedules_run ($1, '2100-01-01 00:00+00', NULL);", [`qa-sched-${prefix}1`]);
      const { rows } = await client.query("SELECT\n  e.root,\n  COALESCE((e.event_body ->> 'skipped')::BOOLEAN, FALSE) AS skipped\nFROM\n  log AS e\nWHERE\n  e.event = 'schedule run'\n  AND e.root IN ('qa-sched-h1', 'qa-sched-m1')\nORDER BY\n  e.root;");
      await client.query("ROLLBACK;");
      if (rows.length !== 2 || !rows[0].skipped || rows[1].skipped) throw new Error(`schedule-skip: design ${name} records ${JSON.stringify(rows)}, not a skip for the hit only`);
    }
    await client.query("ALTER TABLE log SET (autovacuum_enabled = OFF);");
    for (const found of ['hit', 'miss']) rounds[`schedule_skip_${found}`] = Object.fromEntries(Object.keys(designs).map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const name of balanced(Object.keys(designs), round))
      {
        await client.query(designs[name]);
        for (const found of ['hit', 'miss'])
        {
          await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
          const { microseconds } = (await client.query("CALL qa_micro_schedule_run ($1, $2, $3, NULL);", [found === 'hit', warmup, operations])).rows[0];
          if (round >= 5) rounds[`schedule_skip_${found}`][name].push(microseconds);
        }
      }
      for (const table of ['log', 'aggregates']) await client.query(`VACUUM ${table};`);
    }
    await client.query(lineageRun);
    await client.query("ALTER TABLE log RESET (autovacuum_enabled);");
    for (const found of ['hit', 'miss']) scheduleSkip[`schedule_skip_${found}`] = summaries(rounds[`schedule_skip_${found}`]);
  }
  // The release of the watcher lock after an error (RFC 0057, review W2): a whole idle run with
  // no consumers, the code of review W1 against the blocks, with a control, in a balanced
  // order. The job is paused, so its runs do not hold the lock. Limits set before the run: the
  // run is valid when the control is from 0.98 to 1.02. The blocks stay when they add less
  // than 10 microseconds to a run, 0.1 % of the 9 to 13 ms of CPU of one job run (run d).
  // A run deletes old run rows when the second of the clock is less than 2 (lineage 0180). So
  // each measure starts when the second of the database clock is from 3 to 56. A measure takes
  // less than one second, so it ends before the next delete window.
  const watcherLock = {};
  if (selected.has('watcher-lock'))
  {
    const setWatcher = active => client.query("SELECT\n  cron.alter_job (j.jobid, active => $1)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';", [active]);
    await pauseWatcher(client);
    // Both designs are the watcher before the loop, as a second form without arguments. The
    // blocks are those of review W3 (RFC 0057, run e). The loop keeps them.
    const designs = { w1: watcherLockW1, control: watcherLockW1, blocks: watcherTick('qa_connections_watch_lock') };
    await client.query("DROP PROCEDURE IF EXISTS qa_micro_watcher_run;");
    await client.query(watcherRunProcedure.replace(watcherRunCall, 'CALL qa_connections_watch_lock ();'));
    rounds.watcher_lock = Object.fromEntries(Object.keys(designs).map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const name of balanced(Object.keys(designs), round))
      {
        await client.query(designs[name]);
        await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
        await client.query("SELECT\n  pg_catalog.pg_sleep(\n    CASE WHEN t.second < 3 THEN\n      3 - t.second\n    WHEN t.second >= 57 THEN\n      63 - t.second\n    ELSE\n      0\n    END)\nFROM\n(\n  SELECT\n    pg_catalog.date_part('second', pg_catalog.clock_timestamp()) AS second\n) AS t;");
        const { microseconds } = (await client.query("CALL qa_micro_watcher_run (30000, NULL);")).rows[0];
        if (round >= 5) rounds.watcher_lock[name].push(microseconds);
      }
    }
    await client.query("DROP PROCEDURE qa_connections_watch_lock ();");
    await client.query(watcherRunProcedure);
    await setWatcher(true);
    watcherLock.watcher_lock = summaries(rounds.watcher_lock);
  }
  // The transaction lock of the looping watcher (RFC 0057, review L2): an idle round with the
  // transaction lock against the session lock of review L1, with a control, in a balanced
  // order. The part is the lock work around the two COMMITs of a round; the round adds the
  // scan and a sleep of zero. The job is paused, so its runs do not hold the lock. Limits of
  // RFC 0057, "The transaction lock of the watcher", set before the run.
  const watcherXact = {};
  if (selected.has('watcher-xact'))
  {
    await pauseWatcher(client);
    await client.query("DROP PROCEDURE IF EXISTS qa_micro_watcher_xact;");
    await client.query(watcherXactProcedure);
    const designs = ['session', 'control', 'xact'];
    for (const [part, whole, operations] of [['part', false, 20000], ['round', true, 5000]])
    {
      const key = `watcher_xact_${part}`;
      rounds[key] = Object.fromEntries(designs.map(name => [name, []]));
      for (let round = 0; round < 5 + ROUNDS; round++)
      {
        for (const name of balanced(designs, round))
        {
          const { microseconds } = (await client.query("CALL qa_micro_watcher_xact ($1, $2, $3, NULL);", [name === 'xact' ? 'xact' : 'session', whole, operations])).rows[0];
          if (round >= 5) rounds[key][name].push(microseconds);
        }
      }
      watcherXact[key] = summaries(rounds[key]);
    }
    await client.query("DROP PROCEDURE qa_micro_watcher_xact;");
    await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
  }
  // The read of a setting at the start of a run (RFC 0058, "Benchmark plan"): an idle round of
  // the connection watcher that reads its interval from system_settings, against the interval
  // as a constant, with a control, in a balanced order. The job is paused, so its runs do not
  // hold the lock. The limits are in RFC 0058, "Benchmark runs: limits, set before the run".
  // A round is 30000 idle rounds, so it lasts many CPU quota periods.
  const watcherSetting = {};
  if (selected.has('watcher-setting'))
  {
    await pauseWatcher(client);
    const forms = { constant: watcherRunCall, setting: "CALL connections_watch (run_for => INTERVAL '0');" };
    for (const [form, call] of Object.entries(forms)) await client.query(watcherRunProcedure.replace('qa_micro_watcher_run', `qa_micro_watcher_${form}`).replace(watcherRunCall, call));
    const designs = ['constant', 'control', 'setting'];
    rounds.watcher_setting = Object.fromEntries(designs.map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const name of balanced(designs, round))
      {
        const { microseconds } = (await client.query(`CALL qa_micro_watcher_${name === 'setting' ? 'setting' : 'constant'} (30000, NULL);`)).rows[0];
        if (round >= 5) rounds.watcher_setting[name].push(microseconds);
      }
    }
    for (const form of Object.keys(forms)) await client.query(`DROP PROCEDURE qa_micro_watcher_${form};`);
    await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
    watcherSetting.watcher_setting = summaries(rounds.watcher_setting);
    // The time that the read adds to a round, round by round, against the round of the constant.
    const added = rounds.watcher_setting.setting.map((value, round) => value - rounds.watcher_setting.constant[round]);
    const noise = rounds.watcher_setting.control.map((value, round) => value - rounds.watcher_setting.constant[round]);
    Object.assign(watcherSetting.watcher_setting, { setting_minus_constant_median_us: at(added, 0.5), setting_minus_constant_p25_us: at(added, 0.25),
      setting_minus_constant_p75_us: at(added, 0.75), control_minus_constant_p25_us: at(noise, 0.25), control_minus_constant_p75_us: at(noise, 0.75) });
  }
  // The settings on the paths of the system (RFC 0058, "Benchmark plan"). The steps read the
  // stand-in keys qa_micro.body_limit and qa_micro.retry_pause_ms, which this block inserts
  // into system_settings, and a version row for the session cache.
  if (['setting-read', 'setting-cache', 'setting-retry'].some(step => selected.has(step)))
  {
    await client.query("CREATE TABLE qa_micro_setting_version\n(\n  version BIGINT NOT NULL\n);\n\nINSERT INTO qa_micro_setting_version (version)\n  VALUES (1);");
    await client.query("INSERT INTO system_settings (setting, value, event_id)\n  VALUES ('qa_micro.body_limit', '1048576', pg_catalog.uuidv7 ()),\n  ('qa_micro.retry_pause_ms', '10', pg_catalog.uuidv7 ());");
    await client.query(settingReadFunction);
    await client.query("SET qa_micro.body_limit = '1048576';");
  }
  // A setting on the hot path (RFC 0058, "setting-read"): one append and a batch of 100, with
  // the body limit read in four ways, with a control, in a balanced order. The limits are in RFC
  // 0058, "Benchmark runs: limits, set before the run".
  const settingRead = {};
  if (selected.has('setting-read'))
  {
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-micro-setting\",\"event\":\"created\",\"schema\":{\"type\":\"object\"}}'::JSONB);");
    await client.query(settingReadProcedure);
    const designs = ['constant', 'control', 'lookup', 'cache', 'guc'];
    for (const [part, size, operations] of [['append', 1, 2000], ['batch', 100, 50]])
    {
      const key = `setting_read_${part}`;
      rounds[key] = Object.fromEntries(designs.map(name => [name, []]));
      for (let round = 0; round < 5 + ROUNDS; round++)
      {
        for (const name of balanced(designs, round))
        {
          const { microseconds } = (await client.query("CALL qa_micro_setting_read ($1, $2, $3, NULL);", [name, size, operations])).rows[0];
          if (round >= 5) rounds[key][name].push(microseconds);
        }
      }
      settingRead[key] = summaries(rounds[key]);
    }
    await client.query("DROP PROCEDURE qa_micro_setting_read;");
  }
  // The caches of a session (RFC 0058, "setting-cache"): the read alone, with a control, in a
  // balanced order, 500000 reads in a round. Then another session changes the value, and each
  // design reads once more. A design is a candidate only when it sees the change in that next
  // call. The limits are in RFC 0058, "Benchmark runs: limits, set before the run".
  const settingCache = {};
  if (selected.has('setting-cache'))
  {
    await client.query(settingCacheFunction);
    await client.query(settingCacheProcedure);
    const designs = ['version', 'control', 'time', 'none'];
    rounds.setting_cache = Object.fromEntries(designs.map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const name of balanced(designs, round))
      {
        const { microseconds } = (await client.query("CALL qa_micro_setting_cache ($1, 500000, NULL);", [name === 'control' ? 'version' : name])).rows[0];
        if (round >= 5) rounds.setting_cache[name].push(microseconds);
      }
    }
    settingCache.setting_cache = summaries(rounds.setting_cache);
    const other = new pg.Client({ connectionString: container.getConnectionUri() });
    await other.connect();
    try
    {
      // One transaction with two statements: the value and the version change together.
      const change = value => other.query(`UPDATE\n  system_settings AS s\nSET\n  value = '${Number(value)}'::JSONB\nWHERE\n  s.setting = 'qa_micro.body_limit';\nUPDATE\n  qa_micro_setting_version AS v\nSET\n  version = v.version + 1;`);
      const seen = {};
      for (const design of ['version', 'time', 'none'])
      {
        await client.query("SELECT\n  pg_catalog.set_config('qa_micro.cache_limit', '', FALSE),\n  pg_catalog.set_config('qa_micro.cache_checked', '', FALSE),\n  pg_catalog.set_config('qa_micro.cache_version', '', FALSE);");
        await client.query("SELECT\n  qa_micro_setting_cached ($1);", [design]);
        await change(2097152);
        seen[design] = (await client.query("SELECT\n  qa_micro_setting_cached ($1) AS value;", [design])).rows[0].value === 2097152;
        await change(1048576);
      }
      settingCache.setting_cache_seen_in_next_call = seen;
    }
    finally
    {
      await other.end();
    }
    await client.query("DROP PROCEDURE qa_micro_setting_cache;");
    await client.query("DROP FUNCTION qa_micro_setting_cached;");
  }
  // The pause of the write retry (RFC 0058, "setting-retry"): the conflict handler with the pause
  // as a constant against a lookup, with a control, in a balanced order, 200000 conflicts in a
  // round. Only a conflict pays the read, and the pause after it is 10 ms or more. The limits are
  // in RFC 0058, "Benchmark runs: limits, set before the run".
  const settingRetry = {};
  if (selected.has('setting-retry'))
  {
    await client.query(settingRetryProcedure);
    const designs = ['constant', 'control', 'lookup'];
    rounds.setting_retry = Object.fromEntries(designs.map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const name of balanced(designs, round))
      {
        const { microseconds } = (await client.query("CALL qa_micro_setting_retry ($1, 200000, NULL);", [name])).rows[0];
        if (round >= 5) rounds.setting_retry[name].push(microseconds);
      }
    }
    settingRetry.setting_retry = summaries(rounds.setting_retry);
    await client.query("DROP PROCEDURE qa_micro_setting_retry;");
  }
  if (['setting-read', 'setting-cache', 'setting-retry'].some(step => selected.has(step)))
  {
    await client.query("RESET qa_micro.body_limit;");
    await client.query("DROP FUNCTION qa_micro_setting_limit;");
    await client.query("DELETE FROM system_settings AS s\nWHERE s.setting IN ('qa_micro.body_limit', 'qa_micro.retry_pause_ms');");
    await client.query("DROP TABLE qa_micro_setting_version;");
  }
  // The interval of a pg_cron job (RFC 0058, "job-interval"): the CPU share of the database
  // container in windows of 20 seconds, as run d of RFC 0057 measured the watcher. The states
  // are: the job paused; the job at 10 seconds, as cron.alter_job sets it; and a fixed job at 1
  // second that skips each run until 10 seconds have passed. The other jobs are paused. The state
  // control is the job paused again. A balanced order of 4 states gives rows of 4; 8 rows count,
  // after one row of warm-up. The share of a state is its CPU less that of the paused window of
  // the same row, in one core. The limits are in RFC 0058, "Benchmark runs: limits, set before
  // the run".
  const jobInterval = {};
  if (selected.has('job-interval'))
  {
    await pauseWatcher(client);
    const others = (await client.query("SELECT\n  j.jobid\nFROM\n  cron.job AS j\nWHERE\n  j.active;")).rows.map(row => row.jobid);
    const setJob = (jobid, values) => client.query("SELECT\n  cron.alter_job ($1, schedule => $2, command => $3, active => $4);", [jobid, values.schedule ?? null, values.command ?? null, values.active]);
    for (const jobid of others) await setJob(jobid, { active: false });
    await client.query(intervalProcedures);
    const { jobid } = (await client.query("SELECT\n  cron.schedule ('qa micro interval', '10 seconds', 'CALL qa_micro_interval_run ()') AS jobid;")).rows[0];
    const windowSeconds = 20;
    const states = ['paused', 'control', 'alter_job', 'fixed_skip'];
    const shares = Object.fromEntries(states.map(state => [state, []]));
    const counts = Object.fromEntries(states.map(state => [state, []]));
    for (let repetition = 0; repetition < 8 + 1; repetition++)
    {
      for (const state of balanced(states, repetition))
      {
        if (state === 'paused' || state === 'control') await setJob(jobid, { active: false });
        else if (state === 'alter_job') await setJob(jobid, { schedule: '10 seconds', command: 'CALL qa_micro_interval_run ()', active: true });
        else await setJob(jobid, { schedule: '1 seconds', command: 'CALL qa_micro_interval_skip ()', active: true });
        // The new schedule takes effect within a few seconds; then the window starts.
        await new Promise(done => setTimeout(done, 3000));
        const opened = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS at;")).rows[0].at;
        const startCpu = await containerCpu(container);
        const startClock = process.hrtime.bigint();
        await new Promise(done => setTimeout(done, windowSeconds * 1000));
        const usage = await containerCpu(container) - startCpu;
        const elapsed = Number(process.hrtime.bigint() - startClock) / 1000;
        const { runs } = (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS runs\nFROM\n  cron.job_run_details AS d\nWHERE\n  d.jobid = $1\n  AND d.start_time >= $2;", [jobid, opened])).rows[0];
        console.log(`job-interval row ${repetition}, ${state}: ${(usage / elapsed * 100).toFixed(3)} % of one core, ${runs} runs`);
        // The first repetition is a warm-up.
        if (repetition >= 1)
        {
          shares[state].push(usage / elapsed);
          counts[state].push(runs);
        }
      }
    }
    await client.query("SELECT\n  cron.unschedule ($1::BIGINT);", [jobid]);
    await client.query("DROP PROCEDURE qa_micro_interval_skip;\n\nDROP PROCEDURE qa_micro_interval_run;\n\nDROP TABLE qa_micro_interval_last;");
    for (const id of others) await setJob(id, { active: true });
    await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
    rounds.job_interval = { ...shares, runs: counts };
    jobInterval.job_interval = { paused_share_median: at(shares.paused, 0.5), window_seconds: windowSeconds };
    for (const state of states.filter(name => name !== 'paused'))
    {
      const net = shares[state].map((share, index) => share - shares.paused[index]);
      Object.assign(jobInterval.job_interval, { [`${state}_share_median`]: at(net, 0.5), [`${state}_share_p25`]: at(net, 0.25),
        [`${state}_share_p75`]: at(net, 0.75), [`${state}_runs_min`]: Math.min(...counts[state]), [`${state}_runs_max`]: Math.max(...counts[state]) });
    }
  }
  // The connection watcher as a loop against the job of one run for each round (RFC 0057, run
  // e), with the limits of RFC 0057, "Benchmark plan", set before the run.
  // - The CPU share: windows of 55 s, one each minute, from second 58 to second 53 of the next
  //   minute. The state of the job changes at second 54, so a loop that the job starts at
  //   second 0 runs in the window, with the start of its process. The states: paused, a second
  //   paused state as the control, the job before the loop at 1 and 2 seconds, and the loop at
  //   1 and 2 seconds. A Williams order of 6 rows, after one row of warm-up. The share of a
  //   state is its CPU less that of the paused window of the same row, in one core.
  // - The delay after a crash: a real connection holds unconfirmed work in a quiet group of its
  //   own, and the client ends it at a planned second of the minute. The delay is the time
  //   from the end to the recovery. Each minute has 19 closures at 3 s steps, from a random
  //   phase, and one in the last 1.5 s of the minute. The job before the loop has 3 minutes,
  //   then the loop 6, then the job before the loop 3 again. The gap at the end of a minute
  //   comes from the run log of the loop.
  // The other jobs are paused.
  const watcherLoop = {};
  if (selected.has('watcher-loop'))
  {
    const sleep = milliseconds => new Promise(done => setTimeout(done, Math.max(0, milliseconds)));
    const setJob = (schedule, command, active) => client.query("SELECT\n  cron.alter_job (j.jobid, schedule => $1, command => $2, active => $3)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';", [schedule, command, active]);
    const { schedule, command } = (await client.query("SELECT\n  j.schedule,\n  j.command\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';")).rows[0];
    await pauseWatcher(client);
    await client.query(watcherTick('qa_connections_watch_tick'));
    await client.query(watcherRunProcedure);
    const register = await watchedConsumers(client);
    const others = (await client.query("SELECT\n  j.jobname\nFROM\n  cron.job AS j\nWHERE\n  j.active\n  AND j.jobname <> 'connection watcher';")).rows.map(row => row.jobname);
    for (const name of others) await client.query("SELECT\n  cron.alter_job (j.jobid, active => FALSE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = $1;", [name]);
    const states = {
      paused: null,
      control: null,
      tick_1s: ['1 second', 'CALL qa_connections_watch_tick ()'],
      tick_2s: ['2 seconds', 'CALL qa_connections_watch_tick ()'],
      loop_1s: ['* * * * *', "CALL connections_watch (every => '1 second')"],
      loop_2s: ['* * * * *', "CALL connections_watch (every => '2 seconds')"],
    };
    const enter = async state =>
    {
      await pauseWatcher(client);
      if (states[state]) await setJob(...states[state], true);
    };
    // The clock of the database in milliseconds, less the clock here.
    const skew = async () =>
    {
      const before = Date.now();
      const { at } = (await client.query("SELECT\n  (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp()) * 1000)::FLOAT8 AS at;")).rows[0];
      return Number(at) - (before + Date.now()) / 2;
    };
    const databaseNow = async () => Date.now() + await skew();
    // Waits until the second of the minute of the database clock is the given second.
    const untilSecond = async second =>
    {
      const into = (await databaseNow() % 60000) / 1000;
      await sleep(((second - into) % 60 + 60) % 60 * 1000);
    };
    const names = Object.keys(states);
    for (const size of SIZES)
    {
      await register(size);
      // The time of one idle round in the database, without pg_cron.
      const runs = [];
      for (let repetition = 0; repetition < 20; repetition++)
      {
        await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
        runs.push((await client.query("CALL qa_micro_watcher_run ($1, NULL);", [size === 1000 ? 200 : 1000])).rows[0].microseconds);
      }
      const windows = Object.fromEntries(names.map(state => [state, []]));
      const counts = Object.fromEntries(names.map(state => [state, []]));
      for (let repetition = 0; repetition < 6 + 1; repetition++)
      {
        for (const state of balanced(names, repetition))
        {
          await untilSecond(54);
          await enter(state);
          await untilSecond(58);
          const opened = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS at;")).rows[0].at;
          const startCpu = await containerCpu(container);
          const startClock = process.hrtime.bigint();
          await untilSecond(53);
          const usage = await containerCpu(container) - startCpu;
          const elapsed = Number(process.hrtime.bigint() - startClock) / 1000;
          const { runs: started } = (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS runs\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'connection watcher'\n  AND d.start_time >= $1;", [opened])).rows[0];
          console.log(`watcher-loop ${size} consumers, row ${repetition}, ${state}: ${(usage / elapsed * 100).toFixed(3)} % of one core, ${started} runs`);
          // The first row is a warm-up.
          if (repetition >= 1)
          {
            windows[state].push(usage / elapsed);
            counts[state].push(started);
          }
        }
      }
      await pauseWatcher(client);
      const report = { round_in_database_median_us: at(runs, 0.5), round_in_database_p25_us: at(runs, 0.25), round_in_database_p75_us: at(runs, 0.75),
        paused_share_median: at(windows.paused, 0.5), window_seconds: 55 };
      for (const state of names.filter(name => name !== 'paused'))
      {
        const shares = windows[state].map((share, index) => share - windows.paused[index]);
        Object.assign(report, { [`${state}_share_median`]: at(shares, 0.5), [`${state}_share_p25`]: at(shares, 0.25), [`${state}_share_p75`]: at(shares, 0.75),
          [`${state}_runs_per_window_median`]: at(counts[state], 0.5) });
      }
      rounds[`watcher_loop_share_${size}`] = { ...windows, runs: counts, in_database: runs };
      watcherLoop[`watcher_loop_share_${size}`] = report;
    }
    await register(1000);
    // The delay after a crash, at 1000 consumers. Each closure has a group and an aggregate of
    // its own, so no other consumer or event is in it.
    // 12 minutes of 20 closures, and the closures that are skipped because their time passed.
    const groups = 320;
    for (let index = 1; index <= groups; index++)
    {
      const name = `qa-delay-${index}`;
      await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [name]);
      await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $1::TEXT, 'event', 'created'::TEXT, 'version', '1.0'));", [name]);
    }
    let used = 0;
    // Closes a connection with work at the given time of the database clock, in milliseconds.
    const close = async target =>
    {
      const name = `qa-delay-${++used}`;
      if (used > groups) throw new Error('watcher-loop: no group is left for a closure');
      const consumer = new pg.Client({ connectionString: container.getConnectionUri() });
      consumer.on('error', () => undefined);
      await consumer.connect();
      await consumer.query("CALL connections_identify (NULL);");
      const { pid } = (await consumer.query("SELECT\n  pg_catalog.pg_backend_pid() AS pid;")).rows[0];
      await consumer.query("CALL consumers_register_with_retry ($1, NULL);", [name]);
      await client.query("CALL log_insert_and_queue_with_retry ($1, '1', 'created', '1.0', '{}'::JSONB, NULL);", [name]);
      const held = (await client.query("SELECT\n  q.consumer_id IS NOT NULL AS held\nFROM\n  consumer_queues AS q\nWHERE\n  q.consumer_group_name = $1;", [name])).rows[0]?.held;
      const wait = target - await databaseNow();
      if (!held || wait < 0)
      {
        await consumer.end().catch(() => undefined);
        return null;
      }
      await sleep(wait);
      const closed = Number((await client.query("SELECT\n  pg_catalog.pg_terminate_backend($1) AS ended,\n  (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp()) * 1000)::FLOAT8 AS at;", [pid])).rows[0].at);
      for (;;)
      {
        const { rows } = await client.query("SELECT\n  q.consumer_recoveries > 0 AS recovered,\n  (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp()) * 1000)::FLOAT8 AS at\nFROM\n  consumer_queues AS q\nWHERE\n  q.consumer_group_name = $1;", [name]);
        const now = Number(rows[0].at);
        if (rows[0].recovered) return { second: (closed % 60000) / 1000, delay_ms: now - closed };
        if (now - closed > 90_000) throw new Error(`watcher-loop: no recovery in group ${name} within 90 s`);
        await sleep(10);
      }
    };
    const delays = { tick_1s: { uniform: [], end: [] }, loop_1s: { uniform: [], end: [] } };
    const gaps = [];
    for (const [state, ends] of [['tick_1s', [58.6, 59.2, 59.8]], ['loop_1s', [58.6, 58.9, 59.2, 59.5, 59.8, 59.95]], ['tick_1s', [58.9, 59.5, 59.95]]])
    {
      await untilSecond(54);
      await enter(state);
      let minute = Math.ceil(await databaseNow() / 60000) * 60000;
      for (const end of ends)
      {
        const phase = Math.random() * 3;
        for (let step = 0; step < 19; step++)
        {
          const result = await close(minute + (phase + 3 * step) * 1000);
          if (result) delays[state].uniform.push(result);
        }
        const result = await close(minute + end * 1000);
        if (result) delays[state].end.push(result);
        minute += 60000;
      }
      // The gap at the end of each minute: from the end of a run of the loop to the start of the
      // next. The job before the loop deletes run rows older than 10 minutes, so they are read
      // here.
      if (state === 'loop_1s')
      {
        gaps.push(...(await client.query("SELECT\n  (EXTRACT(EPOCH FROM n.start_time - d.end_time) * 1000)::FLOAT8 AS gap_ms\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job_run_details AS n ON n.jobid = d.jobid\n    AND n.start_time > d.end_time\n    AND n.start_time < d.end_time + INTERVAL '5 seconds'\nWHERE\n  d.command = 'CALL connections_watch (every => ''1 second'')'\n  AND n.command = d.command;")).rows.map(row => Number(row.gap_ms)));
      }
    }
    await pauseWatcher(client);
    for (const name of others) await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = $1;", [name]);
    await setJob(schedule, command, true);
    const summary = values => ({ count: values.length, median_ms: at(values, 0.5), p90_ms: at(values, 0.9), max_ms: values.length ? Math.max(...values) : null });
    watcherLoop.watcher_loop_end_gap = summary(gaps);
    for (const state of Object.keys(delays))
    {
      const uniform = delays[state].uniform.map(sample => sample.delay_ms);
      watcherLoop[`watcher_loop_delay_${state}`] = { uniform: summary(uniform), end_of_minute: delays[state].end, all: summary([...uniform, ...delays[state].end.map(sample => sample.delay_ms)]) };
    }
    rounds.watcher_loop_delay = delays;
    rounds.watcher_loop_end_gap = gaps;
  }
  // The roots projection (RFC 0055): the write cost of each variant, the wait that a new
  // partition causes, and the reads at 1 and 10 million events.
  const roots = {};
  if (selected.has('roots'))
  {
    const upsertTables = Object.fromEntries(Object.entries(rootsUpsertDesigns).map(([design, variant]) => [design, [`qa_roots_upsert_${design}`, variant]]));
    const appendTables = Object.fromEntries(['b', 'c', 'd'].map(variant => [variant, [`qa_roots_append_${variant}`, variant]]));
    const projections = { ...Object.fromEntries(Object.entries(upsertTables).map(([design, table]) => [`upsert_${design}`, table])),
      ...Object.fromEntries(Object.entries(appendTables).map(([design, table]) => [`append_${design}`, table])) };
    // The seed: 250,000 roots over the 20 aggregates, each with 4 events in the past.
    await client.query(`CREATE TEMPORARY TABLE qa_roots_seed AS
SELECT
  ($1::TEXT[])[i % 20 + 1] AS aggregate,
  pg_catalog.md5('s' || i)::UUID::TEXT AS root,
  pg_catalog.uuidv7 (INTERVAL '-30 days' + INTERVAL '1 second' * i + INTERVAL '10 minutes' * k) AS event_id
FROM
  pg_catalog.generate_series(1, $2::INTEGER) AS i,
  pg_catalog.generate_series(0, 3) AS k;`, [rootsAggregates, rootsSeedRoots]);
    for (const [name, variant] of Object.values(projections))
    {
      const { create, indexes } = rootsTables(name, variant);
      for (const statement of create) await client.query(statement);
      await client.query(`INSERT INTO ${name} (aggregate, root, first_event_id, last_event_id, last_event, event_count)
SELECT
  aggregate,
  root,
  pg_catalog.min(event_id::TEXT COLLATE "C")::UUID,
  pg_catalog.max(event_id::TEXT COLLATE "C")::UUID,
  'qa event',
  pg_catalog.count(*)
FROM
  qa_roots_seed
GROUP BY
  aggregate,
  root;`);
      if (variant === 'd') await client.query(`INSERT INTO ${name}_events (aggregate, root, event_id)
SELECT
  aggregate,
  root,
  event_id
FROM
  qa_roots_seed;`);
      for (const statement of indexes) await client.query(statement);
    }
    await client.query("DROP TABLE qa_roots_seed;");
    for (const design of Object.keys(rootsAppendDesigns)) await client.query(`CREATE TABLE qa_roots_log_${design}
(
  LIKE log INCLUDING ALL
);`);
    for (const variant of ['b', 'c', 'd']) await client.query(rootsTrigger(variant));
    await client.query(rootsProcedure());
    await client.query(rootsReadFunction);
    // Variant A: the two reads of the lineage before RFC 0055, on the copy of the log that
    // rootsReads builds. The lineage now reads the projection aggregates, so the step keeps
    // the earlier reads.
    for (const statement of rootsReadsA) await client.query(statement);
    await rootsAutovacuumOff(client, 'qa\\_roots\\_%');
    await client.query("VACUUM ANALYZE;");
    // Commits wait for no WAL flush, so the flush time of the disk does not hide the step.
    await client.query("SET synchronous_commit = OFF;");
    // Before its round, each design empties its copy of the log, so the logs do not grow to
    // gigabytes, and gets a VACUUM of its projection and a pause, as in the batch step. The
    // projections keep their rows. The designs rotate, and the first rounds are dropped.
    const prepare = async design =>
    {
      const [kind, name] = design.split(/_(.*)/u);
      if (kind === 'append') await client.query(`TRUNCATE qa_roots_log_${name};`);
      const projection = projections[design];
      if (projection) await client.query(`VACUUM ${projection[0]}${projection[1] === 'd' ? `, ${projection[0]}_events` : ''};`);
      await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
    };
    const kinds = { roots_upsert: ['upsert', Object.keys(rootsUpsertDesigns)], roots_append: ['append', Object.keys(rootsAppendDesigns)] };
    for (const [key, [, names]] of Object.entries(kinds)) rounds[key] = Object.fromEntries(names.map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const [key, [kind, names]] of Object.entries(kinds))
      {
        for (let index = 0; index < names.length; index++)
        {
          const name = names[(index + round) % names.length];
          await prepare(`${kind}_${name}`);
          const { microseconds } = (await client.query("CALL qa_micro_roots ($1, $2, $3, NULL, NULL, NULL, NULL);", [`${kind}_${name}`, round * rootsOperations, rootsOperations])).rows[0];
          if (round >= 5) rounds[key][name].push(microseconds);
        }
      }
    }
    // Every projection must hold the same roots and events: each trigger ran for each append.
    const written = {};
    for (const [design, [name, variant]] of Object.entries(projections))
    {
      const { rows: [row] } = await client.query(`SELECT
  pg_catalog.count(*) AS roots,
  pg_catalog.sum(event_count) AS events${variant === 'd' ? `,\n  (\n    SELECT\n      pg_catalog.count(*)\n    FROM\n      ${name}_events) AS event_rows` : ''}
FROM
  ${name};`);
      written[design] = Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
    }
    const appended = (5 + ROUNDS) * rootsOperations;
    const events = rootsSeedRoots * 4 + appended;
    for (const [design, row] of Object.entries(written))
    {
      if (row.events !== events || (row.event_rows ?? events) !== events || row.roots !== written.upsert_b.roots) throw new Error(`roots: ${design} holds ${JSON.stringify(row)}, not the same roots and ${events} events`);
    }
    // The trigger cost: each design with a trigger less the append without one, round by round.
    const triggerCost = Object.fromEntries(['control', 'b', 'c', 'd'].map(design =>
    {
      const costs = rounds.roots_append[design].map((value, round) => value - rounds.roots_append.none[round]);
      return [design, { median_us: at(costs, 0.5), p25_us: at(costs, 0.25), p75_us: at(costs, 0.75) }];
    }));
    const upsertSpread = Object.fromEntries(Object.entries(rounds.roots_upsert).map(([design, values]) => [design, { p25_us: at(values, 0.25), p75_us: at(values, 0.75) }]));
    Object.assign(roots, { roots_upsert: { ...summaries(rounds.roots_upsert), spread: upsertSpread }, roots_append: { ...summaries(rounds.roots_append), trigger_cost: triggerCost },
      roots_written: written });
    // The partitions (C, D): a second connection appends to the existing aggregates for 2.5 s,
    // with the time of each append, while this one adds 3 partitions, 400 ms apart. The CPU
    // quota pauses an append at random, so the appends that overlap a partition change are
    // compared with the others in the same run.
    const appender = new pg.Client({ connectionString: container.getConnectionUri(), statement_timeout: 600_000 });
    await appender.connect();
    try
    {
      await appender.query("SET synchronous_commit = OFF;");
      const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds));
      const partitionKinds = ['none', 'create', 'create_hold', 'attach'];
      const runs = Object.fromEntries(['c', 'd'].map(variant => [variant, Object.fromEntries(partitionKinds.map(kind => [kind, []]))]));
      let step = appended;
      let added = 0;
      for (let repetition = 0; repetition < 2; repetition++)
      {
        for (const kind of partitionKinds)
        {
          for (const variant of repetition % 2 ? ['d', 'c'] : ['c', 'd'])
          {
            await prepare(`append_${variant}`);
            let appendsEnded;
            const appending = appender.query("CALL qa_micro_roots ($1, $2, NULL, 2500, NULL, NULL, NULL);", [`append_${variant}`, step]).then(result =>
            {
              appendsEnded = performance.now();
              return result;
            });
            const windows = [];
            let ddlEnded = 0;
            await pause(300);
            for (let index = 0; index < 3; index++)
            {
              if (kind !== 'none')
              {
                added += 1;
                windows.push(await rootsPartitionDdl(client, kind, variant, `qa-roots-new-${added}`, `n${added}`));
                ddlEnded = performance.now();
              }
              await pause(400);
            }
            const { latencies, starts } = (await appending).rows[0];
            if (ddlEnded > appendsEnded) throw new Error(`roots: the appends of ${variant} ended before the partitions of ${kind}`);
            step += latencies.length;
            const sorted = [...latencies].sort((a, b) => a - b);
            const overlapping = latencies.filter((latency, index) => windows.some(({ from, to }) => starts[index] < to && starts[index] + latency > from));
            const others = latencies.filter((latency, index) => !windows.some(({ from, to }) => starts[index] < to && starts[index] + latency > from));
            runs[variant][kind].push({ appends: latencies.length, p50_ms: at(sorted, 0.5), p99_ms: at(sorted, 0.99), max_ms: sorted.at(-1),
              over_10_ms: sorted.filter(value => value > 10).length, slowest_ms: sorted.slice(-5).reverse(), ddl_ms: windows.map(({ ms }) => ms),
              overlapping_appends: overlapping.length, overlapping_max_ms: overlapping.length ? overlapping.reduce((a, b) => Math.max(a, b)) : null,
              others_max_ms: others.reduce((a, b) => Math.max(a, b), 0) });
          }
        }
      }
      roots.roots_partition = runs;
    }
    finally
    {
      await appender.end();
    }
    await client.query("RESET synchronous_commit;");
    // The reads. The 10 million log takes minutes to build; a failure there keeps the rest.
    await client.query("SET statement_timeout = 0;");
    roots.roots_reads = { 1000000: await rootsReads(client, 1000000, 5) };
    try
    {
      roots.roots_reads[10000000] = await rootsReads(client, 10000000, 3);
    }
    catch (error)
    {
      roots.roots_reads[10000000] = { error: error.message };
    }
    await client.query("RESET statement_timeout;");
  }
  // Variant E as built (RFC 0055): the trigger cost of each append, alone and in a batch, and
  // the reads at 1 and 10 million events.
  const aggregates = {};
  if (selected.has('aggregates'))
  {
    for (const aggregate of rootsAggregates) await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'qa event'::TEXT, 'schema', '{}'::JSONB));", [aggregate]);
    const { rows: missing } = await client.query("SELECT\n  n.aggregate\nFROM\n  pg_catalog.unnest($1::TEXT[]) AS n (aggregate)\nWHERE\n  pg_catalog.to_regclass (pg_catalog.format('aggregate_partitions.%I', aggregate_partition_name (n.aggregate))) IS NULL;", [rootsAggregates]);
    if (missing.length) throw new Error(`aggregates: no partition for ${missing.map(row => row.aggregate).join(', ')}`);
    // The seed of the roots step: 250,000 roots over the 20 aggregates, each with 4 events in
    // the past.
    await client.query(`INSERT INTO aggregates (aggregate, root, event_id)
SELECT
  ($1::TEXT[])[i % 20 + 1],
  pg_catalog.md5('s' || i)::UUID::TEXT,
  pg_catalog.uuidv7 (INTERVAL '-30 days' + INTERVAL '1 second' * i + INTERVAL '10 minutes' * k)
FROM
  pg_catalog.generate_series(1, $2::INTEGER) AS i,
  pg_catalog.generate_series(0, 3) AS k;`, [rootsAggregates, rootsSeedRoots]);
    for (const design of aggregatesDesigns) await client.query(`CREATE TABLE qa_aggregates_log_${design}
(
  LIKE log INCLUDING ALL
);`);
    await client.query("CREATE TRIGGER qa_aggregates_project\n  AFTER INSERT ON qa_aggregates_log_e\n  FOR EACH ROW\n  EXECUTE FUNCTION project_aggregates ();");
    await client.query(aggregatesProcedure);
    await client.query(rootsReadFunction.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION'));
    await rootsAutovacuumOff(client, 'qa\\_aggregates\\_%');
    const { rows: leaves } = await client.query("SELECT\n  t.relid::TEXT AS name\nFROM\n  pg_catalog.pg_partition_tree ('aggregates') AS t\nWHERE\n  t.isleaf;");
    for (const { name } of leaves) await client.query(`ALTER TABLE ${name} SET (autovacuum_enabled = OFF);`);
    await client.query("VACUUM ANALYZE aggregates;");
    await client.query("VACUUM ANALYZE;");
    // Commits wait for no WAL flush, so the flush time of the disk does not hide the step.
    await client.query("SET synchronous_commit = OFF;");
    // Before its round, each design empties its copy of the log and gets a pause, and e also a
    // VACUUM of the projection, as in the roots step. The designs rotate, and the first rounds
    // are dropped.
    for (const kind of Object.keys(aggregatesKinds)) rounds[`aggregates_${kind}`] = Object.fromEntries(aggregatesDesigns.map(design => [design, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const [kind, batch] of Object.entries(aggregatesKinds))
      {
        for (let index = 0; index < aggregatesDesigns.length; index++)
        {
          const design = aggregatesDesigns[(index + round) % aggregatesDesigns.length];
          await client.query(`TRUNCATE qa_aggregates_log_${design};`);
          if (design === 'e') await client.query("VACUUM aggregates;");
          await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
          const { microseconds } = (await client.query("CALL qa_micro_aggregates ($1, $2, $3, $4, NULL);", [design, round * rootsOperations, rootsOperations, batch])).rows[0];
          if (round >= 5) rounds[`aggregates_${kind}`][design].push(microseconds);
        }
      }
    }
    await client.query("RESET synchronous_commit;");
    // The trigger ran for each append of e: the seed and each round of both kinds.
    const { rows: [{ rows: written }] } = await client.query("SELECT\n  pg_catalog.count(*) AS rows\nFROM\n  aggregates\nWHERE\n  aggregate = ANY ($1::TEXT[]);", [rootsAggregates]);
    const events = rootsSeedRoots * 4 + (5 + ROUNDS) * rootsOperations * Object.keys(aggregatesKinds).length;
    if (Number(written) !== events) throw new Error(`aggregates: the projection holds ${written} rows of the 20 aggregates, not ${events}`);
    // The trigger cost: each design less the append without a trigger, round by round.
    for (const kind of Object.keys(aggregatesKinds))
    {
      const measured = rounds[`aggregates_${kind}`];
      const triggerCost = Object.fromEntries(['control', 'e'].map(design =>
      {
        const costs = measured[design].map((value, round) => value - measured.none[round]);
        return [design, { median_us: at(costs, 0.5), p25_us: at(costs, 0.25), p75_us: at(costs, 0.75) }];
      }));
      aggregates[`aggregates_${kind}`] = { ...summaries(measured), trigger_cost: triggerCost };
    }
    aggregates.aggregates_rows = Number(written);
    // The reads. The 10 million log takes minutes to build; a failure there keeps the rest.
    await client.query("SET statement_timeout = 0;");
    aggregates.aggregates_reads = { 1000000: await aggregatesReads(client, 1000000, 5) };
    try
    {
      aggregates.aggregates_reads[10000000] = await aggregatesReads(client, 10000000, 3);
    }
    catch (error)
    {
      aggregates.aggregates_reads[10000000] = { error: error.message };
    }
    await client.query("RESET statement_timeout;");
  }
  // The attempt checkpoint of option E2 (RFC 0057, question 5), with the limits of RFC 0057,
  // "The attempt checkpoint", set before the run. Part a: each shape against no checkpoint, in
  // a balanced order. The column and the trigger of the project shape exist in each design.
  // Part b: the items with no checkpoint, without the trigger, with it, and a control. A pause
  // before each round lets the CPU quota recover. The number of items in a round follows the
  // size rule of the RFC; the smoke run on the benchmark host sets it.
  const attemptCheckpoint = {};
  if (selected.has('attempt-checkpoint'))
  {
    const operations = 600;
    // A full run replaced the closed-connection check with a choice of designs, so the lineage
    // check comes back.
    await client.query(lineage);
    for (const event of ['attempt recorded', 'attempt started']) await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-micro-attempt'::TEXT, 'event', $1::TEXT, 'schema', '{\"type\":\"object\",\"required\":[\"event_id\",\"consumer_group_name\",\"consumer_id\",\"attempt\"],\"properties\":{\"event_id\":{\"type\":\"string\"},\"consumer_group_name\":{\"type\":\"string\"},\"consumer_id\":{\"type\":\"string\"},\"attempt\":{\"type\":\"integer\"}}}'::JSONB));", [event]);
    await client.query("ALTER TABLE consumer_queues\n  ADD COLUMN qa_attempt_started TIMESTAMPTZ;");
    await client.query(attemptCheckpointTrigger);
    await client.query(attemptCheckpointTriggerCreate);
    await client.query(attemptCheckpointProcedure);
    const run = async design =>
    {
      await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
      return (await client.query("CALL qa_micro_attempt_checkpoint ($1, $2, $3, $4, NULL, NULL, NULL);", [design, lifecycleGroup, consumers[0], operations])).rows[0];
    };
    const shapes = ['none', 'control', 'append', 'project'];
    for (const key of ['attempt_checkpoint_item', 'attempt_checkpoint_confirm']) rounds[key] = Object.fromEntries(shapes.map(name => [name, []]));
    rounds.attempt_checkpoint_over_confirm = { append: [], project: [] };
    const noneSeconds = [];
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const name of balanced(shapes, round))
      {
        const times = await run(name === 'control' ? 'none' : name);
        if (round < 5) continue;
        rounds.attempt_checkpoint_item[name].push(times.item_us);
        rounds.attempt_checkpoint_confirm[name].push(times.confirm_us);
        if (name in rounds.attempt_checkpoint_over_confirm) rounds.attempt_checkpoint_over_confirm[name].push(times.checkpoint_us / times.confirm_us);
        if (name === 'none') noneSeconds.push(times.item_us * operations / 1e6);
      }
    }
    // The stand-ins did their work: one checkpoint event, and for project one projected row,
    // for each item of their rounds.
    const items = (5 + ROUNDS) * operations;
    const counts = (await client.query("SELECT\n(\n    SELECT\n      COUNT(*)\n    FROM\n      log\n    WHERE\n      aggregate = 'qa-micro-attempt'\n      AND event = 'attempt recorded'\n)::INTEGER AS append_events,\n(\n    SELECT\n      COUNT(*)\n    FROM\n      log\n    WHERE\n      aggregate = 'qa-micro-attempt'\n      AND event = 'attempt started'\n)::INTEGER AS project_events,\n(\n    SELECT\n      COUNT(*)\n    FROM\n      consumer_queues\n    WHERE\n      qa_attempt_started IS NOT NULL\n)::INTEGER AS project_rows;")).rows[0];
    if (counts.append_events !== items || counts.project_events !== items || counts.project_rows !== items) throw new Error(`attempt-checkpoint: the stand-ins did not run once for each item: ${JSON.stringify(counts)}, expected ${items}`);
    const sizes = (await client.query("SELECT\n  pg_catalog.avg(pg_catalog.pg_column_size(l.*)) FILTER (WHERE l.event = 'attempt recorded')::DOUBLE PRECISION AS checkpoint_row_bytes,\n  pg_catalog.avg(pg_catalog.pg_column_size(l.*)) FILTER (WHERE l.event = 'event confirmed')::DOUBLE PRECISION AS confirmation_row_bytes\nFROM\n  log AS l\nWHERE\n  l.event IN ('attempt recorded', 'event confirmed');")).rows[0];
    // Part b: the cost of the trigger for items with no checkpoint. Each design drops and
    // creates the trigger before its round, and without and control drop it again.
    const taxes = ['without', 'control', 'with_trigger'];
    rounds.attempt_checkpoint_tax = Object.fromEntries(taxes.map(name => [name, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const name of balanced(taxes, round))
      {
        await client.query("DROP TRIGGER IF EXISTS qa_micro_on_attempt ON log;");
        await client.query(attemptCheckpointTriggerCreate);
        if (name !== 'with_trigger') await client.query("DROP TRIGGER qa_micro_on_attempt ON log;");
        const times = await run('none');
        if (round >= 5) rounds.attempt_checkpoint_tax[name].push(times.item_us);
      }
    }
    const overConfirm = Object.fromEntries(Object.entries(rounds.attempt_checkpoint_over_confirm).map(([name, values]) => [name, { median: at(values, 0.5), p25: at(values, 0.25), p75: at(values, 0.75) }]));
    Object.assign(attemptCheckpoint, {
      attempt_checkpoint_item: summaries(rounds.attempt_checkpoint_item),
      attempt_checkpoint_confirm: summaries(rounds.attempt_checkpoint_confirm),
      attempt_checkpoint_over_confirm: overConfirm,
      attempt_checkpoint_tax: summaries(rounds.attempt_checkpoint_tax),
      attempt_checkpoint_facts: { operations, items_for_each_design: items, ...counts, ...sizes, log_rows_for_each_item: { none: 3, append: 4, project: 4 },
        none_round_seconds: { median: at(noneSeconds, 0.5), minimum: Math.min(...noneSeconds) } },
    });
    await client.query("DROP TRIGGER IF EXISTS qa_micro_on_attempt ON log;");
    await client.query("DROP FUNCTION qa_micro_on_attempt ();");
    await client.query("DROP PROCEDURE qa_micro_attempt_checkpoint;");
    await client.query("ALTER TABLE consumer_queues\n  DROP COLUMN qa_attempt_started;");
  }
  // The sorted dead-letter list (RFC 0053): the read of each sort column with many open and
  // many handled dead letters, at each size of SIZES.
  const deadLetterSort = {};
  if (selected.has('dead-letter-sort'))
  {
    await client.query(rootsReadFunction.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION'));
    await client.query(deadLetterSerialFunction());
    await client.query("SET statement_timeout = 0;");
    for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} SET (autovacuum_enabled = OFF);`);
    const { rows: [settings] } = await client.query("SELECT\n  pg_catalog.current_setting('work_mem') AS work_mem,\n  pg_catalog.current_setting('shared_buffers') AS shared_buffers,\n  pg_catalog.current_setting('random_page_cost') AS random_page_cost,\n  pg_catalog.current_setting('jit') AS jit,\n  pg_catalog.current_setting('io_method') AS io_method,\n  pg_catalog.current_setting('io_workers') AS io_workers,\n  pg_catalog.current_setting('max_parallel_workers_per_gather') AS max_parallel_workers_per_gather;");
    const report = { sizes_millions: DEAD_LETTER_SIZES, settings, seed_seconds: {}, counts: {}, limits: {}, cells: {} };
    let seeded = 0;
    for (const size of DEAD_LETTER_SIZES)
    {
      const started = performance.now();
      await deadLetterSeed(client, seeded, size * 1000000);
      seeded = size * 1000000;
      report.seed_seconds[size] = (performance.now() - started) / 1000;
      // The seed holds exactly its share of each state, and each handled row is confirmed, dead
      // lettered and not finalized.
      const { rows: [counts] } = await client.query(`SELECT
  pg_catalog.count(*) FILTER (WHERE q.consumer_dead_lettered_queued_event IS NOT NULL
    AND q.consumer_handled_queued_event IS NULL) AS open,
  pg_catalog.count(*) FILTER (WHERE q.consumer_handled_queued_event IS NOT NULL) AS handled,
  pg_catalog.count(*) FILTER (WHERE q.consumer_handled_queued_event IS NOT NULL
    AND (q.consumer_confirmed_queued_event IS NULL
    OR q.consumer_dead_lettered_queued_event IS NULL
    OR q.consumer_finalized_queued_event IS NOT NULL)) AS wrong_handled,
pg_catalog.count(*) AS rows,
pg_catalog.count(*) FILTER (WHERE q.consumer_group_name = $2) AS large_group,
pg_catalog.count(*) FILTER (WHERE q.consumer_group_name = $3) AS small_group,
pg_catalog.count(*) FILTER (WHERE q.aggregate = $4) AS large_aggregate
FROM
  consumer_queues AS q
WHERE
  q.consumer_group_name = ANY ($1::TEXT[]);`, [deadLetterGroups, deadLetterGroups[0], deadLetterGroups[9], deadLetterAggregates[0]]);
      const number = Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, Number(value)]));
      if (number.rows !== seeded || number.open !== seeded / 200 || number.handled !== seeded / 100 || number.wrong_handled !== 0) throw new Error(`dead-letter-sort: the seed of ${size} million has ${JSON.stringify(number)}`);
      if (Math.abs(number.large_group / seeded - 0.5) > 0.01 || Math.abs(number.large_aggregate / seeded - 0.4) > 0.01 || Math.abs(number.small_group / seeded - 0.5 / 9) > 0.01) throw new Error(`dead-letter-sort: the shares of the seed of ${size} million are wrong: ${JSON.stringify(number)}`);
      report.counts[size] = number;
      const cells = await deadLetterReads(client, size, 28);
      for (const [cell, { raw, ...result }] of Object.entries(cells))
      {
        rounds[`dead_letter_sort_${cell}`] = raw;
        report.cells[cell] = result;
      }
      // The longest read that the built design accepts: the default column of the open list
      // with each filter, and of the handled list with a group filter. A read that takes more
      // than two times that is too slow (RFC 0053, "Benchmark plan").
      // Only valid cells give the limit (RFC 0053, "Change after smoke 2").
      const acceptedCells = Object.entries(cells).filter(([, cell]) => !cell.handled || cell.filter.endsWith('_group'));
      const validAccepted = acceptedCells.filter(([, cell]) => cell.control_valid);
      const accepted = validAccepted.length ? Math.max(...validAccepted.map(([, cell]) => cell.designs.dead_lettered.median_ms)) : null;
      report.limits[size] = { longest_accepted_ms: accepted, upper_limit_ms: accepted === null ? null : 2 * accepted, accepted_cells: acceptedCells.map(([name]) => name), invalid_accepted_cells: acceptedCells.filter(([, cell]) => !cell.control_valid).map(([name]) => name) };
    }
    for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} RESET (autovacuum_enabled);`);
    await client.query("RESET statement_timeout;");
    await client.query("DROP FUNCTION qa_micro_dead_letters_serial;");
    deadLetterSort.dead_letter_sort = report;
  }
  // The drain of a due backlog (RFC 0035), and the comparison of the due reads (RFC 0062): only
  // when STEP names them.
  const dueDrainReport = selected.has('due-drain') || selected.has('due-drain-pacer') || selected.has('due-read') || selected.has('due-read-vacuum')
    ? await dueDrain({ client, container, partA: selected.has('due-drain'), partB: selected.has('due-drain-pacer'), partRead: selected.has('due-read') || selected.has('due-read-vacuum'), readVacuum: selected.has('due-read-vacuum'), cells: CELLS, planSummary, budget: BUDGET, environment,
      // The report so far, after each repeat, so a run that stops early still leaves its data.
      checkpoint: partial =>
      {
        mkdirSync(dirname(output), { recursive: true });
        writeFileSync(output, JSON.stringify({ kind: 'microbenchmark', status: 'partial', started_at: started, commit, steps: requested,
          host: { name: hostname(), cpu_model: cpus()[0]?.model ?? null, cpus: cpus().length }, database_limits: limits, host_load_start: loadStart,
          environment: { settings: hostSettings(), container: containerRecord, start: environmentStart }, ...partial }, null, 2) + '\n');
      } }) : {};
  // The sequential event ID (RFC 0056), step 1: the ID alone in 1 and 8 sessions, then the
  // append into the copies, alone and in a batch.
  const eventId = {};
  if (selected.has('event-id'))
  {
    await client.query("CREATE SEQUENCE qa_event_id_cache_1\n  CACHE 1;");
    await client.query("CREATE SEQUENCE qa_event_id_cache_32\n  CACHE 32;");
    await client.query(eventIdMakeProcedure);
    rounds.event_id_make = Object.fromEntries(eventIdMakeDesigns.map(design => [design, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const design of balanced(eventIdMakeDesigns, round))
      {
        await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
        const { microseconds } = (await client.query("CALL qa_micro_event_id_make ($1, $2, NULL);", [design, eventIdMakeOperations])).rows[0];
        if (round >= 5) rounds.event_id_make[design].push(microseconds);
      }
    }
    // 8 sessions at the same time share the 0.5 CPU, so the figure is the database CPU for
    // each ID, from the cgroup of the container. The wall time is recorded too.
    const sessions = [];
    for (let index = 0; index < eventIdSessions; index++)
    {
      const session = new pg.Client({ connectionString: container.getConnectionUri(), statement_timeout: 600_000 });
      await session.connect();
      sessions.push(session);
    }
    try
    {
      rounds.event_id_make_sessions_cpu = Object.fromEntries(eventIdMakeDesigns.map(design => [design, []]));
      rounds.event_id_make_sessions_wall = Object.fromEntries(eventIdMakeDesigns.map(design => [design, []]));
      const each = eventIdMakeOperations / eventIdSessions;
      for (let round = 0; round < 5 + ROUNDS; round++)
      {
        for (const design of balanced(eventIdMakeDesigns, round))
        {
          await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
          const cpuBefore = await containerCpu(container);
          const wallBefore = performance.now();
          await Promise.all(sessions.map(session => session.query("CALL qa_micro_event_id_make ($1, $2, NULL);", [design, each])));
          const wall = (performance.now() - wallBefore) * 1000 / eventIdMakeOperations;
          const cpu = (await containerCpu(container) - cpuBefore) / eventIdMakeOperations;
          if (round < 5) continue;
          rounds.event_id_make_sessions_cpu[design].push(cpu);
          rounds.event_id_make_sessions_wall[design].push(wall);
        }
      }
    }
    finally
    {
      for (const session of sessions) await session.end();
    }
    await client.query("SET statement_timeout = 0;");
    await client.query("SET work_mem = '256MB';");
    await client.query("SET maintenance_work_mem = '256MB';");
    const seeded = performance.now();
    const indexes = await eventIdSetup(client);
    const seedSeconds = (performance.now() - seeded) / 1000;
    await client.query("RESET work_mem;");
    await client.query("RESET maintenance_work_mem;");
    await client.query(eventIdAppendProcedure);
    await client.query("VACUUM ANALYZE;");
    // Commits wait for no WAL flush, so the flush time of the disk does not hide the step.
    await client.query("SET synchronous_commit = OFF;");
    for (const kind of Object.keys(eventIdKinds)) rounds[`event_id_append_${kind}`] = Object.fromEntries(eventIdAppendDesigns.map(design => [design, []]));
    for (let round = 0; round < 5 + ROUNDS; round++)
    {
      for (const [kind, batch] of Object.entries(eventIdKinds))
      {
        for (const design of balanced(eventIdAppendDesigns, round))
        {
          await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
          const { microseconds } = (await client.query("CALL qa_micro_event_id_append ($1, $2, $3, $4, NULL);", [design, round * eventIdAppendOperations, eventIdAppendOperations, batch])).rows[0];
          if (round >= 5) rounds[`event_id_append_${kind}`][design].push(microseconds);
        }
      }
    }
    await client.query("RESET synchronous_commit;");
    // Each design wrote each row: the seed and each round of both kinds.
    const expected = eventIdSeed + (5 + ROUNDS) * eventIdAppendOperations * Object.keys(eventIdKinds).length;
    const counts = {};
    for (const design of eventIdAppendDesigns)
    {
      for (const table of ['log', 'aggregates', 'queue'])
      {
        const { rows: [{ rows: written }] } = await client.query(`SELECT
  pg_catalog.count(*) AS rows
FROM
  qa_event_id_${table}_${design};`);
        if (Number(written) !== expected) throw new Error(`event-id: qa_event_id_${table}_${design} holds ${written} rows, not ${expected}`);
        counts[`${table}_${design}`] = Number(written);
      }
    }
    const sizes = await eventIdSizes(client, eventIdAppendDesigns.flatMap(design => ['log', 'aggregates', 'queue'].map(table => `qa_event_id_${table}_${design}`)));
    await client.query("RESET statement_timeout;");
    // The cost of one ID against one single append of uuid in the same run: the upper limit
    // of RFC 0056.
    const singleUuid = at(rounds.event_id_append_single.uuid, 0.5);
    const share = values => at(values, 0.5) / singleUuid;
    Object.assign(eventId, {
      event_id_make: summaries(rounds.event_id_make),
      event_id_make_sessions_cpu: summaries(rounds.event_id_make_sessions_cpu),
      event_id_make_sessions_wall: summaries(rounds.event_id_make_sessions_wall),
      event_id_append_single: summaries(rounds.event_id_append_single),
      event_id_append_batch: summaries(rounds.event_id_append_batch),
      event_id_facts: { make_operations: eventIdMakeOperations, sessions: eventIdSessions, append_operations: eventIdAppendOperations, seed_events: eventIdSeed, seed_seconds: seedSeconds,
        indexes, rows: counts, sizes_mb: sizes,
        make_share_of_single_append: Object.fromEntries(eventIdMakeDesigns.map(design => [design, share(rounds.event_id_make[design])])),
        make_sessions_cpu_share_of_single_append: Object.fromEntries(eventIdMakeDesigns.map(design => [design, share(rounds.event_id_make_sessions_cpu[design])])) },
    });
    await client.query("DROP PROCEDURE qa_micro_event_id_make, qa_micro_event_id_append;");
    await client.query(`DROP TABLE ${eventIdAppendDesigns.flatMap(design => ['log', 'aggregates', 'queue'].map(table => `qa_event_id_${table}_${design}`)).join(', ')};`);
    await client.query(`DROP SEQUENCE qa_event_id_cache_1
, qa_event_id_cache_32, ${eventIdAppendDesigns.filter(eventIdBigint).map(design => `qa_event_id_sequence_${design}`).join(', ')};`);
  }
  // The reads of the sequential event ID (RFC 0056), step 2, at 1 and 10 million events. The
  // 10 million logs take long to build; a failure there keeps the rest.
  const eventIdReadsReport = {};
  if (selected.has('event-id-reads'))
  {
    await client.query(rootsReadFunction.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION'));
    await client.query("SET statement_timeout = 0;");
    eventIdReadsReport.event_id_reads = {};
    for (const size of EVENT_ID_READ_SIZES)
    {
      try
      {
        eventIdReadsReport.event_id_reads[size * 1000000] = await eventIdReads(client, size * 1000000, 20);
      }
      catch (error)
      {
        if (size === EVENT_ID_READ_SIZES[0]) throw error;
        eventIdReadsReport.event_id_reads[size * 1000000] = { error: error.message };
      }
    }
    await client.query("RESET statement_timeout;");
  }
  // Registration (RFC 0038, audit B3), last, in a server of its own.
  let registration = {};
  if (selected.has('registration'))
  {
    const measured = await registrationStep();
    registration = measured.report;
    rounds.registration_contract = measured.rounds.contract;
    rounds.registration_subscription = measured.rounds.subscription;
  }
  const closedKeys = Object.keys(rounds).filter(key => key.startsWith('closed_'));
  const environmentEnd = await environment();
  const problems = environmentProblems(limits, environmentStart, environmentEnd);
  const report = { kind: 'microbenchmark', started_at: started, completed_at: new Date().toISOString(), commit, steps: requested,
    host: { name: hostname(), cpu_model: cpus()[0]?.model ?? null, cpus: cpus().length },
    database_limits: limits, max_connections: (await client.query("SHOW max_connections;")).rows[0].max_connections,
    host_load_start: loadStart, host_load_end: loadavg(), rounds: ROUNDS,
    environment: { settings: hostSettings(), container: containerRecord, start: environmentStart, end: environmentEnd, problems, at_memory_limit: atMemoryLimit(environmentStart, environmentEnd) },
    ...selected.has('validation') && { validation: summary(rounds.validation), lookup: summary(rounds.lookup),
      connection: summary(rounds.connection), connection_append: summary(rounds.connection_append), body_check: summary(rounds.body_check) },
    ...selected.has('group-indexes') && { group_indexes_normal: summaries(rounds.group_indexes_normal), group_indexes_dead_letter: summaries(rounds.group_indexes_dead_letter) },
    ...selected.has('closed-check') && { closed: Object.fromEntries(closedKeys.map(key => [key, summaries(rounds[key])])) },
    ...selected.has('live-waiting') && { live_waiting: summaries(rounds.live_waiting) },
    ...selected.has('batch') && { batch_append: summaries(rounds.batch_append), batch_publish: summaries(rounds.batch_publish), append_checks: summaries(rounds.append_checks) },
    ...selected.has('recovery-notify') && { recovery_notify: summaries(rounds.recovery_notify) }, ...recovery, ...recoveryParts, ...idempotent, ...watcher, ...idempotentLookup, ...watcherIdle, ...scheduleSkip, ...watcherLock, ...watcherXact, ...watcherSetting, ...settingRead, ...settingCache, ...settingRetry, ...jobInterval, ...watcherLoop, ...pace, ...roots, ...aggregates, ...attemptCheckpoint, ...deadLetterSort, ...dueDrainReport, ...eventId, ...eventIdReadsReport, ...registration, raw: rounds };
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  const context = ['kind', 'started_at', 'completed_at', 'commit', 'steps', 'host', 'database_limits', 'max_connections', 'host_load_start', 'host_load_end', 'rounds', 'environment', 'raw'];
  console.log(JSON.stringify(Object.fromEntries(Object.entries(report).filter(([key]) => !context.includes(key))), null, 2));
  console.log(`Report: ${output}`);
  // The report stays, so the reader sees the cause of a problem.
  for (const problem of problems) console.error(`ENVIRONMENT PROBLEM: ${problem}`);
  if (problems.length) process.exitCode = 1;
}
catch (error)
{
  console.error(`MICROBENCHMARK FAIL: ${error.stack || error.message}`);
  if (container) await serverLog(container, crashLines).then(log => console.error(`Server log (crashes and errors):\n${log}`), () =>
  {});
  process.exitCode = 1;
}
finally
{
  if (client) await client.end().catch(() =>
  {});
  if (container) await container.stop();
}
