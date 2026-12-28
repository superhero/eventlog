import pg from 'pg';
import { loadavg } from 'node:os';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

// The drain of a due backlog after downtime (RFC 0035, "Drain of a due backlog"). Part A
// (`due-drain`) pauses the pacer and calls the step of one group in a loop, with stand-in
// consumers that confirm and finish each assignment, so it measures the step alone. Part B
// (`due-drain-pacer`) lets the real pacer job drain the backlog, while a second session
// consumes. Each repeat has a new group with a finalized history, work that is not due yet and
// D due rows whose time has passed, in a due order that differs from the event order. The mode
// `due-read` runs part A with two designs of the due read in one server: the read before RFC
// 0062 (`old`) and the read in the order of the due times (`new`).

// The cells of part A: D due rows, k free consumers, the repeats, the cap in minutes, and the
// steps of a cell that only times single steps.
const partACells = [
  ...[1, 10, 100].map(consumers => ({ size: 1000, consumers, repeats: 5, cap: 30 })),
  ...[1, 10, 100, 200].map(consumers => ({ size: 10000, consumers, repeats: 3, cap: 30 })),
  ...[10, 100, 200].map(consumers => ({ size: 100000, consumers, repeats: 3, cap: 30 })),
  { size: 100000, consumers: 1, repeats: 1, cap: 120 },
  ...[1, 100].map(consumers => ({ size: 1000000, consumers, repeats: 1, cap: null, steps: 10 })),
];
const partBCells = [
  ...[[1000, 1], [10000, 10], [10000, 100]].map(([size, consumers]) => ({ size, consumers, repeats: 3, cap: 60 })),
  ...[[10000, 1], [100000, 10], [100000, 100]].map(([size, consumers]) => ({ size, consumers, repeats: 1, cap: 60 })),
];
// The cells of `due-read` (RFC 0062, "Benchmark"): D due rows, k free consumers, the designs in
// the order of their repeats, the cap in minutes, and the steps of a cell that only times single
// steps. The cells run in the order of the table, so a budget stop loses only the last cells.
const readCells = [
  ...[1, 10, 100, 200].map(consumers => ({ size: 1000, consumers, order: ['old', 'new', 'new', 'old', 'old', 'new'], cap: 30 })),
  ...[1, 10, 100, 200].map(consumers => ({ size: 10000, consumers, order: ['old', 'new', 'new', 'old'], cap: 30 })),
  ...[10, 100].map(consumers => ({ size: 100000, consumers, order: ['old', 'new'], cap: 30 })),
  { size: 100000, consumers: 1, order: ['new'], cap: 30 },
  { size: 1000000, consumers: 100, order: ['old', 'new'], cap: null, steps: 10 },
];
const historyRows = 100000;
const laterRows = 10000;
// The upper limit: a step holds the group lock, and a writer of the group waits for it. The
// writers of the benchmarks give up after a lock_timeout of 750 ms (SOP 0006).
const lockHoldLimitMs = 750;
const noiseRepeats = 5;
const driftRepeats = 3;
const chunkSeconds = 50;
// The batch size of the due read in consumer_queues_assign_waiting.
const dueBatchSize = 100;
// Part B has no step boundaries, so its order check allows this much time between two rows.
// One step appends its `event assigned` events in much less time.
const pacerOrderToleranceMs = 1000;

// The design `old` of `due-read`: consumer_queues_assign_waiting of commit 1dd2da1. It is a file,
// not `git show`, because the clone on the benchmark host can have no history.
const oldAssignment = readFileSync(new URL('./due-read-old.sql', import.meta.url), 'utf8');

// The cells of `--cells` (make bench-micro CELLS=...): `<D>x<k>`, separated by commas. D is
// from 1 to 1,000,000 and k from 1 to 200. Each part takes the repeats, the cap and the steps of
// a cell from its own table. A cell that is not in the table runs once, with a cap of 30 minutes.
// In `due-read`, such a cell runs `old` once and then `new` once.
export function dueCells(value)
{
  if (value === null) return null;
  const cells = value.split(',').map(part => part.trim()).map(part =>
  {
    const match = /^(\d+)x(\d+)$/u.exec(part);
    if (!match) throw new Error(`--cells: "${part}" is not <D>x<k>; give cells such as 1000x1,10000x10`);
    const [size, consumers] = [Number(match[1]), Number(match[2])];
    if (size < 1 || size > 1000000) throw new Error(`--cells: ${size} due rows is not from 1 to 1,000,000`);
    if (consumers < 1 || consumers > 200) throw new Error(`--cells: ${consumers} consumers is not from 1 to 200`);
    return { size, consumers };
  });
  if (!cells.length) throw new Error('--cells: give at least one cell, such as 1000x1');
  return cells;
}

const tableCells = (table, cells, fallback = { repeats: 1, cap: 30 }) => cells?.map(({ size, consumers }) =>
  table.find(cell => cell.size === size && cell.consumers === consumers) ?? { size, consumers, ...fallback }) ?? table;

const squeeze = text => text.replace(/\s+/gu, ' ').trim();

// The statement of the due read for PREPARE: the body of consumer_queues_next_due, with $1 to $n
// for its arguments. If the body does not use an argument name, the function changed.
export function nextDueStatement(source, names)
{
  let statement = squeeze(source).replace(/;$/u, '');
  names.forEach((name, index) =>
  {
    const pattern = new RegExp(`\\b${name}\\b`, 'gu');
    if (!statement.match(pattern)) throw new Error(`due-drain: consumer_queues_next_due does not use its argument ${name}; update the plan of the due read`);
    statement = statement.replace(pattern, () => `$${index + 1}`);
  });
  return statement;
}

// The plan of the due read is valid when it scans consumer_queues_due, has no sort, removes no
// row, and reads at most one batch from the index (RFC 0062, limit 1).
export const readPlanValid = plan => plan.indexes.includes('consumer_queues_due') && !plan.node_types.some(type => /Sort$/u.test(type)) &&
  plan.rows_removed === 0 && plan.index_actual_rows !== null && plan.index_actual_rows <= dueBatchSize;

// The rows of a drained group that break the order of the design. `assigned` has the assigned
// times in milliseconds, in the order of the design. A step appends its `event assigned` events
// in the order of the event IDs, so in one step the times follow the event IDs, not the design.
// With the rows of each step (part A), each time of a step must be at most each time of the
// next step. A step boundary in one millisecond is not found. Without the steps (part B), a
// time must not be more than `tolerance` ms before an earlier time in the order. That check
// finds only an inversion between steps that are more than `tolerance` apart.
export function orderInversions(assigned, steps, tolerance = 0)
{
  const inverted = [];
  if (steps)
  {
    let position = 0, highest = null;
    steps.forEach((count, step) =>
    {
      const times = assigned.slice(position, position + count);
      position += count;
      if (!times.length) return;
      const lowest = Math.min(...times);
      if (highest !== null && lowest < highest) inverted.push({ step, lowest, highest_before: highest });
      highest = Math.max(highest ?? -Infinity, ...times);
    });
    if (position !== assigned.length) inverted.push({ rows: assigned.length, assigned_by_steps: position });
    return inverted;
  }
  let highest = -Infinity;
  assigned.forEach((time, rank) =>
  {
    if (time < highest - tolerance) inverted.push({ rank, time, highest_before: highest });
    highest = Math.max(highest, time);
  });
  return inverted;
}

// The rows that the stand-in consumers hold: for each consumer of the group, its newest
// assignment, when it is not confirmed. A consumer gets new work only after it confirmed the
// work before, so it holds at most one such row. The read takes the end of
// consumer_queues_last_assigned, as consumer_queues_select_consumer does. So it does not pass
// the dead entries of the unconfirmed indexes (RFC 0035, change 13). LIMIT 2 covers two
// assignments of one consumer in the same millisecond.
const assignedRows = `SELECT
        q.event_id,
        q.consumer_id
      FROM
        consumers AS c
        CROSS JOIN LATERAL
        (
          SELECT
            a.event_id,
            a.consumer_id,
            a.consumer_confirmed_queued_event,
            a.consumer_dead_lettered_queued_event
          FROM
            consumer_queues AS a
          WHERE
            a.consumer_group_name = c.consumer_group_name
            AND a.consumer_id = c.consumer_id
          ORDER BY
            a.consumer_assigned_queued_event DESC
          LIMIT 2
        ) AS q
      WHERE
        c.consumer_group_name = group_name
        AND q.consumer_confirmed_queued_event IS NULL
        AND q.consumer_dead_lettered_queued_event IS NULL
      ORDER BY
        q.event_id`;

// Part A: steps of one group, each in its own transaction, then the stand-in consumers confirm
// and finish each assignment. They append the confirmation without consumers_confirm, which would
// assign the next due work itself (RFC 0035, design C1), so only the step assigns. It stops after run_for seconds, after max_steps steps, when no
// row is left, or when a step assigns nothing.
const drainProcedure = `CREATE PROCEDURE qa_micro_due_drain (group_name TEXT, run_for DOUBLE PRECISION, max_steps INTEGER, INOUT remaining BIGINT, INOUT step_us DOUBLE PRECISION[] DEFAULT NULL, INOUT assigned INTEGER[] DEFAULT NULL, INOUT consumer_us DOUBLE PRECISION DEFAULT NULL, INOUT stalled BOOLEAN DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  ending TIMESTAMPTZ := pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => run_for);
  started TIMESTAMPTZ;
  stepped TIMESTAMPTZ;
  item RECORD;
  chosen INTEGER;
  confirmed NUMERIC;
  appended NUMERIC;
BEGIN
  step_us := '{}';
  assigned := '{}';
  consumer_us := 0;
  stalled := FALSE;
  WHILE remaining > 0 AND pg_catalog.clock_timestamp() < ending AND (max_steps IS NULL OR pg_catalog.cardinality(step_us) < max_steps) LOOP
    started := pg_catalog.clock_timestamp();
    CALL consumer_queues_step (group_name, pg_catalog.clock_timestamp());
    COMMIT;
    stepped := pg_catalog.clock_timestamp();
    chosen := 0;
    FOR item IN
      ${assignedRows}
    LOOP
      confirmed := NULL;
      CALL log_insert ('system consumer coordination', group_name, 'event confirmed', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'consumer_id', event_id_text (item.consumer_id), 'event_id', event_id_text (item.event_id)), confirmed, item.consumer_id);
      appended := NULL;
      CALL log_insert ('system consumer coordination', group_name, 'event finalized', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'consumer_id', event_id_text (item.consumer_id), 'event_id', event_id_text (item.event_id)), appended, item.consumer_id);
      chosen := chosen + 1;
    END LOOP;
    COMMIT;
    step_us := step_us || (EXTRACT(EPOCH FROM stepped - started) * 1000000)::DOUBLE PRECISION;
    assigned := assigned || chosen;
    consumer_us := consumer_us + (EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - stepped) * 1000000)::DOUBLE PRECISION;
    remaining := remaining - chosen;
    IF chosen = 0 THEN
      stalled := TRUE;
      EXIT;
    END IF;
  END LOOP;
END;
$micro$;`;

// Part B: the consumer session. It confirms and finishes each assignment of the group, and
// waits 10 ms when it finds none, until it has consumed the target or run_for ends.
const consumeProcedure = `CREATE PROCEDURE qa_micro_due_consume (group_name TEXT, run_for DOUBLE PRECISION, target BIGINT, INOUT consumed BIGINT)
LANGUAGE plpgsql
AS $micro$
DECLARE
  ending TIMESTAMPTZ := pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => run_for);
  item RECORD;
  chosen INTEGER;
  confirmed NUMERIC;
  appended NUMERIC;
BEGIN
  WHILE consumed < target AND pg_catalog.clock_timestamp() < ending LOOP
    chosen := 0;
    FOR item IN
      ${assignedRows}
    LOOP
      confirmed := NULL;
      CALL consumers_confirm (group_name, item.consumer_id, item.event_id, confirmed);
      appended := NULL;
      CALL log_insert ('system consumer coordination', group_name, 'event finalized', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'consumer_id', event_id_text (item.consumer_id), 'event_id', event_id_text (item.event_id)), appended, item.consumer_id);
      chosen := chosen + 1;
    END LOOP;
    COMMIT;
    consumed := consumed + chosen;
    IF chosen = 0 THEN
      PERFORM
        pg_catalog.pg_sleep(0.01);
      COMMIT;
    END IF;
  END LOOP;
END;
$micro$;`;

const nodeTypes = plan =>
{
  const types = [];
  (function visit(node)
  {
    types.push(node['Node Type']);
    for (const child of node.Plans ?? []) visit(child);
  })(plan.Plan);
  return types;
};
// The rows that the scans of an index returned, over all loops, or null without such a scan.
const indexActualRows = (plan, index) =>
{
  let rows = null;
  (function visit(node)
  {
    if (node['Index Name'] === index) rows = (rows ?? 0) + node['Actual Rows'] * (node['Actual Loops'] ?? 1);
    for (const child of node.Plans ?? []) visit(child);
  })(plan.Plan);
  return rows;
};
const at = (values, fraction) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))] : null;
const spread = values => values.length ? (Math.max(...values) - Math.min(...values)) / at(values, 0.5) : null;
// The median: the mean of the two middle values for an even count.
const median = values =>
{
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const field = (list, key) => list.map(run => run[key]);

// The noise control and the drift of the drains of cell 1000x10 (RFC 0035, part A).
function controlReport(noise, drift)
{
  const pairs = Math.min(noise.reference.length, noise.control.length);
  const ratios = Array.from({ length: pairs }, (_, index) => noise.control[index].drain_seconds / noise.reference[index].drain_seconds);
  const control = { reference_seconds: field(noise.reference, 'drain_seconds'), reference_step_seconds: field(noise.reference, 'step_seconds'),
    reference_consumer_seconds: field(noise.reference, 'consumer_seconds'), control_seconds: field(noise.control, 'drain_seconds'),
    control_step_seconds: field(noise.control, 'step_seconds'), control_consumer_seconds: field(noise.control, 'consumer_seconds'),
    control_over_reference_median: at(ratios, 0.5), control_over_reference_p25: at(ratios, 0.25), control_over_reference_p75: at(ratios, 0.75) };
  control.valid = control.control_over_reference_median >= 0.98 && control.control_over_reference_median <= 1.02;
  const driftRatio = drift.length ? at(field(drift, 'drain_seconds'), 0.5) / at([...field(noise.reference, 'drain_seconds'), ...field(noise.control, 'drain_seconds')], 0.5) : null;
  return { noise_control: control, drift: { seconds: field(drift, 'drain_seconds'), step_seconds: field(drift, 'step_seconds'), consumer_seconds: field(drift, 'consumer_seconds'),
    end_over_start_median: driftRatio, flagged: driftRatio !== null && (driftRatio < 0.90 || driftRatio > 1.10) } };
}

// The record of one design in one cell of `due-read`, from its repeats.
export function readDesign(repeats)
{
  const times = repeats.filter(run => run.drained).map(run => run.drain_seconds);
  const stepped = repeats.filter(run => run.steps);
  // The spread is judged only for a design with 3 repeats in the cell (RFC 0062, "Repeats").
  const repeatSpread = times.length >= 3 ? spread(times) : null;
  return { drain_median_seconds: median(times), drain_min_seconds: times.length ? Math.min(...times) : null, drain_max_seconds: times.length ? Math.max(...times) : null,
    repeat_spread: repeatSpread, repeats_valid: repeatSpread === null || repeatSpread <= 0.10,
    reads_per_step: field(stepped, 'reads_per_step'), reads_per_step_median: median(field(stepped, 'reads_per_step')),
    reads_per_step_max: stepped.length ? Math.max(...field(stepped, 'reads_per_step')) : null,
    unassigned_scans: field(stepped, 'unassigned_scans'), unassigned_scans_max: stepped.length ? Math.max(...field(stepped, 'unassigned_scans')) : null,
    longest_step_ms: stepped.length ? Math.max(...field(stepped, 'longest_step_ms')) : null, median_step_ms: median(field(stepped, 'median_step_ms')),
    plans: repeats.find(run => run.plans)?.plans ?? null, repeats };
}

// The limits 1 to 13 of RFC 0062, "Benchmark", from the cells of `due-read`. `cells` maps
// `<D>x<k>` to a cell with `designs.old` and `designs.new` from readDesign. Each limit has its
// values and `pass`: true, false, or null when a value is not measured (a CELLS subset or a
// budget stop). `planned` names the cells of the run with `new`, so a limit for each cell is
// null when one of them has no value. A limit fails when one of its values fails, also when
// other values are not measured. The time limits are valid only in a run whose times are valid.
export function readLimits(cells, planned = [])
{
  const value = (size, consumers, name, key) => cells[`${size}x${consumers}`]?.designs?.[name]?.[key] ?? null;
  const ratio = (above, below) => above === null || below === null || below === 0 ? null : above / below;
  const hundredTimes = item => item === null ? null : 100 * item;
  const names = [...new Set([...planned, ...Object.keys(cells).filter(name => cells[name].designs?.new)])];
  const eachNew = key => Object.fromEntries(names.map(name => [name, cells[name]?.designs?.new?.[key] ?? null]));
  const judge = (measure, limit, values, within, time = false) =>
  {
    const list = Object.values(values);
    const pass = list.some(item => item !== null && !within(item)) ? false : !list.length || list.some(item => item === null) ? null : true;
    return { measure, limit, time_limit: time, values, pass };
  };
  const atMost = maximum => item => item <= maximum;
  const plans = Object.fromEntries(Object.entries(eachNew('plans')).map(([name, plan]) => [name, plan ? { custom: plan.custom, generic: plan.generic } : null]));
  const byConsumers = (consumers, compute) => Object.fromEntries(consumers.map(k => [`k=${k}`, compute(k)]));
  return {
    1: judge('plan of the new read, custom and generic, at each D', 'consumer_queues_due, no sort, 0 rows removed, at most 100 rows read', plans, item => item.custom.valid && item.generic.valid),
    2: judge('scans of consumer_queues_unassigned in a repeat of new (the most in a cell)', 0, eachNew('unassigned_scans_max'), item => item === 0),
    3: judge('reads for each step of new, 100,000 rows over 1,000 rows (medians)', 2.0,
      byConsumers([10, 100], k => ratio(value(100000, k, 'new', 'reads_per_step_median'), value(1000, k, 'new', 'reads_per_step_median'))), atMost(2.0)),
    4: judge('reads for each step of new, 10,000 rows over 1,000 rows (medians)', 2.0,
      byConsumers([1, 10, 100, 200], k => ratio(value(10000, k, 'new', 'reads_per_step_median'), value(1000, k, 'new', 'reads_per_step_median'))), atMost(2.0)),
    5: judge('reads for each step of new (the most in a cell)', 1500, eachNew('reads_per_step_max'), atMost(1500)),
    6: judge('drain time of new over old, 100000x10 (medians)', 0.80,
      { '100000x10': ratio(value(100000, 10, 'new', 'drain_median_seconds'), value(100000, 10, 'old', 'drain_median_seconds')) }, atMost(0.80), true),
    7: judge('drain time of new over old, 100000x100 (medians)', 0.95,
      { '100000x100': ratio(value(100000, 100, 'new', 'drain_median_seconds'), value(100000, 100, 'old', 'drain_median_seconds')) }, atMost(0.95), true),
    8: judge('drain time of new in seconds, 100000x1', 400, { '100000x1': value(100000, 1, 'new', 'drain_median_seconds') }, atMost(400), true),
    9: judge('drain time of new at 100,000 rows over 100 times cell 1000xk (medians)', 1.10,
      byConsumers([10, 100], k => ratio(value(100000, k, 'new', 'drain_median_seconds'), hundredTimes(value(1000, k, 'new', 'drain_median_seconds')))), atMost(1.10), true),
    10: judge('drain time of new at 100,000 rows over 100 times cell 1000xk, k = 1 (medians)', 1.15,
      byConsumers([1], k => ratio(value(100000, k, 'new', 'drain_median_seconds'), hundredTimes(value(1000, k, 'new', 'drain_median_seconds')))), atMost(1.15), true),
    11: judge('longest step of new in ms', lockHoldLimitMs, eachNew('longest_step_ms'), atMost(lockHoldLimitMs)),
    12: judge('median step of new at 1000000x100 over the median step at 1000x100', 2.0,
      { '1000000x100': ratio(value(1000000, 100, 'new', 'median_step_ms'), value(1000, 100, 'new', 'median_step_ms')) }, atMost(2.0), true),
    13: judge('drain time of new over old, each cell of 1,000 rows (medians)', 1.05,
      byConsumers([1, 10, 100, 200], k => ratio(value(1000, k, 'new', 'drain_median_seconds'), value(1000, k, 'old', 'drain_median_seconds'))), atMost(1.05), true),
  };
}

export async function dueDrain({ client, container, partA, partB, partRead, readVacuum = false, cells, planSummary, checkpoint, budget, environment })
{
  // The budget (make bench-micro BUDGET=...) counts from the start of the due-drain steps. It
  // stops only the cells, not the noise control and not the drift check.
  const budgetEnd = budget ? performance.now() + budget * 60000 : Infinity;
  const overBudget = () => performance.now() >= budgetEnd;
  // The report of each part so far, for the checkpoint after each repeat and for the end.
  const parts = {};
  const snapshot = () => Object.fromEntries(Object.entries(parts).map(([name, build]) => [name, build()]));
  // The end of a repeat: one JSON line on the console, then the report so far in the output file.
  const saved = (part, cell, record) =>
  {
    console.log(JSON.stringify({ part, cell, ...Object.fromEntries(Object.entries(record).filter(([key]) => !['samples', 'plans', 'environment_start', 'environment_end'].includes(key))) }));
    if (checkpoint) checkpoint(snapshot());
  };
  await client.query("SET statement_timeout = 0;");
  await client.query(drainProcedure);
  await client.query(consumeProcedure);
  // The design `new` of `due-read`: the definition of the lineage, with its settings.
  const definition = (await client.query("SELECT\n  pg_catalog.pg_get_functiondef('consumer_queues_assign_waiting(TEXT[], NUMERIC, TIMESTAMPTZ)'::REGPROCEDURE) AS definition;")).rows[0].definition;
  if (!definition.includes('consumer_queues_next_due (')) throw new Error('due-drain: consumer_queues_assign_waiting does not call consumer_queues_next_due; update the plan of the due read');
  // The settings of the lineage's assignment. The file of `old` has no SET clause, and CREATE OR
  // REPLACE removes the settings, so `old` gets them again. Then the two designs differ only in
  // their code.
  const assignmentSignature = 'consumer_queues_assign_waiting(TEXT[], NUMERIC, TIMESTAMPTZ)';
  const assignmentConfig = (await client.query("SELECT\n  COALESCE(p.proconfig, '{}') AS config\nFROM\n  pg_catalog.pg_proc AS p\nWHERE\n  p.oid = $1::REGPROCEDURE;", [assignmentSignature])).rows[0].config;
  const install = async design =>
  {
    await client.query(design === 'old' ? oldAssignment : definition);
    if (design !== 'old') return;
    for (const setting of assignmentConfig)
    {
      const [name, ...rest] = setting.split('=');
      await client.query(`ALTER ROUTINE ${assignmentSignature} SET ${name} = ${client.escapeLiteral(rest.join('='))};`);
    }
  };
  // The due read of the step, with the settings of its function, so the plan in the report is
  // the plan of the step.
  const nextDue = (await client.query("SELECT\n  p.prosrc,\n  COALESCE(p.proconfig, '{}') AS config,\n  p.proargnames AS names,\n  COALESCE(p.proargmodes::TEXT[], '{}') AS modes\nFROM\n  pg_catalog.pg_proc AS p\nWHERE\n  p.oid = 'consumer_queues_next_due(TEXT, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, INTEGER)'::REGPROCEDURE;")).rows[0];
  const nextDueText = nextDueStatement(nextDue.prosrc, nextDue.names.filter((_, index) => !nextDue.modes.length || ['i', 'b'].includes(nextDue.modes[index])));
  // Many stand-in consumers share the few server processes that stay open, as in the watcher
  // steps, so the uniqueness of the process and its start time is dropped.
  const constraint = (await client.query("SELECT\n  c.conname\nFROM\n  pg_catalog.pg_constraint AS c\nWHERE\n  c.conrelid = 'connections'::REGCLASS\n  AND c.contype = 'u';")).rows[0]?.conname;
  if (constraint) await client.query(`ALTER TABLE connections
  DROP CONSTRAINT ${constraint};`);
  const facts = { history_rows: historyRows, later_rows: laterRows, lock_hold_limit_ms: lockHoldLimitMs, seeds: [] };
  // A partitioned table has no autovacuum setting, so part A sets it on each partition of
  // aggregates, also on the partition of each new group (RFC 0055).
  let autovacuumOff = false;
  // The tables that part A keeps from autovacuum: the tables that the drain writes, and the small
  // tables that the assignment reads (RFC 0035, change 12).
  const quietTables = ['log', 'consumer_queues', 'consumers', 'connections', 'connections_closed', 'consumer_group_paces'];
  const aggregatesAutovacuum = async setting =>
  {
    const { rows } = await client.query("SELECT\n  p.relid::TEXT AS name\nFROM\n  pg_catalog.pg_partition_tree ('aggregates'::REGCLASS) AS p\nWHERE\n  p.isleaf;");
    for (const { name } of rows) await client.query(`ALTER TABLE ${name} ${setting};`);
  };
  let ordinal = 0;
  const seed = async (prefix, size, consumers, base) =>
  {
    const group = `qa-drain-${prefix}-${size}x${consumers}-${++ordinal}`;
    const started = Date.now();
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [group]);
    if (autovacuumOff) await aggregatesAutovacuum('SET (autovacuum_enabled = OFF)');
    await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $1::TEXT, 'event', 'created'::TEXT, 'version', '1.0'));", [group]);
    await client.query("WITH live AS\n(\n  SELECT\n    l.pid,\n    l.backend_start,\n    pg_catalog.row_number() OVER (ORDER BY l.pid) AS ordinal,\n    pg_catalog.count(*) OVER () AS live\n  FROM\n    pg_catalog.pg_stat_activity AS l\n  WHERE\n    l.backend_type IN ('checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher', 'io worker')\n),\nadded AS\n(\n  SELECT\n    pg_catalog.nextval('log_event_id')::NUMERIC AS consumer_id,\n    n\n  FROM\n    pg_catalog.generate_series(1, $2::INTEGER) AS n\n),\nconnected AS\n(\n  INSERT INTO connections (connection_id, pg_backend_pid, pg_backend_start, pg_session_user, channel)\n  SELECT\n    a.consumer_id,\n    l.pid,\n    l.backend_start,\n    SESSION_USER,\n    'qa_channel_' || a.consumer_id\n  FROM\n    added AS a\n    JOIN live AS l ON l.ordinal = a.n % l.live + 1\n  RETURNING\n    connection_id\n)\n  INSERT INTO consumers (consumer_group_name, consumer_id, consumer_online, pg_session_user)\n  SELECT\n    $1,\n    c.connection_id,\n    pg_catalog.now(),\n    SESSION_USER\n  FROM\n    connected AS c;", [group, consumers]);
    // One row through the entry point, due later. The seed must give its rows the same columns.
    await client.query("CALL log_insert_and_queue_due ($1, 'check', 'created', '1.0', '{}'::JSONB, pg_catalog.now() + INTERVAL '1 day', NULL, NULL);", [group]);
    await client.query("BEGIN;");
    await client.query("SET LOCAL session_replication_role = REPLICA;");
    // The finalized history, spread over the consumers.
    await client.query("WITH ids AS\n(\n  SELECT\n    pg_catalog.array_agg(c.consumer_id ORDER BY c.consumer_id) AS ids\n  FROM\n    consumers AS c\n  WHERE\n    c.consumer_group_name = $1\n),\nseeded AS\n(\n  INSERT INTO log (aggregate, root, event, version, event_body)\n  SELECT\n    $1,\n    'h' || n,\n    'created',\n    '1.0',\n    jsonb_build_object('token', n)\n  FROM\n    generate_series(1, $2::INTEGER) AS n\n  RETURNING\n    event_id,\n    aggregate,\n    root\n),\nprojected AS\n(\n  INSERT INTO aggregates (aggregate, root, event_id)\n  SELECT\n    aggregate,\n    root,\n    event_id\n  FROM\n    seeded\n)\n  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event)\n  SELECT\n    $1,\n    s.event_id,\n    $1,\n    i.ids[substring(s.root FROM 2)::INTEGER % pg_catalog.cardinality(i.ids) + 1],\n  pg_catalog.now() - INTERVAL '2 days',\n  pg_catalog.now() - INTERVAL '2 days',\n  pg_catalog.now() - INTERVAL '1 day'\nFROM\n  seeded AS s\n  CROSS JOIN ids AS i;", [group, historyRows]);
    // Work that is not due yet: one row less, for the row of the entry point.
    await client.query("WITH seeded AS\n(\n  INSERT INTO log (aggregate, root, event, version, event_body)\n  SELECT\n    $1,\n    'w' || n,\n    'created',\n    '1.0',\n    jsonb_build_object('token', n)\n  FROM\n    generate_series(1, $2::INTEGER - 1) AS n\n  RETURNING\n    event_id,\n    aggregate,\n    root\n),\nprojected AS\n(\n  INSERT INTO aggregates (aggregate, root, event_id)\n  SELECT\n    aggregate,\n    root,\n    event_id\n  FROM\n    seeded\n)\n  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_due_queued_event)\n  SELECT\n    $1,\n    s.event_id,\n    $1,\n    pg_catalog.now() + INTERVAL '1 day' + substring(s.root FROM 2)::INTEGER * INTERVAL '1 millisecond'\nFROM\n  seeded AS s;", [group, laterRows]);
    // The due rows. A prime step spreads their due times over D microseconds before the base,
    // in an order that differs from the event order.
    await client.query("WITH seeded AS\n(\n  INSERT INTO log (aggregate, root, event, version, event_body)\n  SELECT\n    $1,\n    'd' || n,\n    'created',\n    '1.0',\n    jsonb_build_object('token', n)\n  FROM\n    generate_series(1, $2::INTEGER) AS n\n  RETURNING\n    event_id,\n    aggregate,\n    root\n),\nprojected AS\n(\n  INSERT INTO aggregates (aggregate, root, event_id)\n  SELECT\n    aggregate,\n    root,\n    event_id\n  FROM\n    seeded\n)\n  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_due_queued_event)\n  SELECT\n    $1,\n    s.event_id,\n    $1,\n    $3::TIMESTAMPTZ - (substring(s.root FROM 2)::BIGINT * 7919 % $2::INTEGER) * INTERVAL '1 microsecond'\n  FROM\n    seeded AS s;", [group, size, base]);
    await client.query("COMMIT;");
    const committed = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS committed;")).rows[0].committed;
    // The small tables that the assignment reads get the same statistics for each group. Their
    // statistics decide the plans of the statements that run for each event (RFC 0035, change 12).
    await client.query("VACUUM (ANALYZE) consumer_queues,\nlog,\naggregates,\nconsumers,\nconnections,\nconnections_closed,\nconsumer_group_paces;");
    await client.query("CHECKPOINT;");
    // The row of the entry point and a seeded row have NULL in the same columns.
    const { rows: patterns } = await client.query("SELECT\n  q.event_id = e.event_id AS published,\n  (\n    SELECT\n      pg_catalog.array_agg(c.key ORDER BY c.key)\n    FROM\n      pg_catalog.jsonb_each(pg_catalog.to_jsonb (q)) AS c\n    WHERE\n      c.value = 'null'::JSONB\n  ) AS nulls\n  FROM\n    consumer_queues AS q\n    JOIN log AS e ON e.aggregate = $1\n      AND e.root = 'check'\n  WHERE\n    q.consumer_group_name = $1\n    AND\n    (\n      q.event_id = e.event_id\n      OR q.event_id =\n      (\n        SELECT\n          w.event_id\n        FROM\n          log AS w\n        WHERE\n          w.aggregate = $1\n          AND w.root = 'w1'\n      )\n    );", [group]);
    if (patterns.length !== 2 || JSON.stringify(patterns[0].nulls) !== JSON.stringify(patterns[1].nulls)) throw new Error(`due-drain: a seeded row differs from a row of log_insert_and_queue_due: ${JSON.stringify(patterns)}`);
    facts.seeds.push({ group, size, consumers, seconds: (Date.now() - started) / 1000 });
    return { group, committed };
  };
  // The counters of each index of consumer_queues. A server process sends its counters when it
  // becomes idle after pg_stat_force_next_flush, or when it stops. So the sessions of a drain
  // send theirs before the second read.
  const indexStats = async () =>
  {
    await client.query("SELECT\n  pg_catalog.pg_stat_force_next_flush ();");
    await client.query("SELECT\n  pg_catalog.pg_stat_clear_snapshot();");
    const { rows } = await client.query("SELECT\n  i.indexrelname AS name,\n  i.idx_scan,\n  i.idx_tup_read\nFROM\n  pg_catalog.pg_stat_user_indexes AS i\nWHERE\n  i.relid = 'consumer_queues'::REGCLASS;");
    return Object.fromEntries(rows.map(row => [row.name, { idx_scan: Number(row.idx_scan), idx_tup_read: Number(row.idx_tup_read) }]));
  };
  // The indexes whose counters changed, with the change.
  const indexChanges = (before, after) => Object.fromEntries(Object.entries(after)
    .map(([name, value]) => [name, { idx_scan: value.idx_scan - (before[name]?.idx_scan ?? 0), idx_tup_read: value.idx_tup_read - (before[name]?.idx_tup_read ?? 0) }])
    .filter(([, change]) => change.idx_scan || change.idx_tup_read));
  // The rows and the analyses of the small tables that the assignment reads (RFC 0035, change 12).
  const smallTables = async () =>
  {
    const tables = Object.fromEntries((await client.query("SELECT\n  s.relname AS name,\n  s.n_live_tup,\n  s.autoanalyze_count,\n  s.autovacuum_count\nFROM\n  pg_catalog.pg_stat_user_tables AS s\nWHERE\n  s.relname IN ('consumers', 'connections', 'connections_closed', 'consumer_group_paces', 'consumer_queues');")).rows
      .map(row => [row.name, { n_live_tup: Number(row.n_live_tup), autoanalyze_count: Number(row.autoanalyze_count), autovacuum_count: Number(row.autovacuum_count) }]));
    // An exact count: the statistics counter can lag behind the deletes of the last group.
    tables.consumers.rows = Number((await client.query("SELECT\n  pg_catalog.count(*) AS rows\nFROM\n  consumers;")).rows[0].rows);
    return tables;
  };
  const databaseSize = async () => Number((await client.query("SELECT\n  pg_catalog.pg_database_size(pg_catalog.current_database()) AS size;")).rows[0].size);
  // The custom and the generic plan of the first due read of a step at the clock, with the
  // settings of consumer_queues_next_due in the transaction of each EXPLAIN.
  const plans = async (group, clock) =>
  {
    await client.query(`PREPARE qa_due_batch (TEXT, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, INTEGER) AS ${nextDueText};`);
    const execute = `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE qa_due_batch (${client.escapeLiteral(group)}, ${client.escapeLiteral(clock)}, '-infinity', 0, ${dueBatchSize});`;
    const result = {};
    for (const mode of ['force_custom_plan', 'force_generic_plan'])
    {
      await client.query("BEGIN;");
      for (const setting of nextDue.config)
      {
        const [name, ...rest] = setting.split('=');
        await client.query(`SET LOCAL ${name} = ${client.escapeLiteral(rest.join('='))};`);
      }
      await client.query(`SET LOCAL plan_cache_mode = ${mode};`);
      const explained = (await client.query(execute)).rows[0]['QUERY PLAN'][0];
      await client.query("COMMIT;");
      const plan = { ...planSummary(explained), node_types: nodeTypes(explained), index_actual_rows: indexActualRows(explained, 'consumer_queues_due') };
      result[mode === 'force_custom_plan' ? 'custom' : 'generic'] = { ...plan, valid: readPlanValid(plan) };
    }
    await client.query("DEALLOCATE qa_due_batch;");
    return result;
  };
  // The self-checks of a drained group: each due row assigned once, confirmed and finished, in
  // the order of the design, none expired and none left. The order of `old` is the event IDs.
  // The order of `new` is the due times, then the event IDs. The seed has no waiting work
  // without a due time, so the order of `new` does not merge such work, and the check is exact.
  // `steps` has the rows of each step, or null in part B (see orderInversions).
  const verify = async (group, size, design = 'new', steps = null) =>
  {
    const checked = (await client.query("SELECT\n  pg_catalog.count(*) FILTER (WHERE q.consumer_finalized_queued_event IS NOT NULL\n    AND q.consumer_recoveries = 0)::INTEGER AS finished,\n  pg_catalog.count(*) FILTER (WHERE q.consumer_expired_queued_event IS NOT NULL)::INTEGER AS expired,\n  pg_catalog.count(*) FILTER (WHERE q.consumer_id IS NULL\n    AND q.consumer_due_queued_event <= pg_catalog.now())::INTEGER AS left_due\nFROM\n  consumer_queues AS q\n  JOIN log AS e ON e.event_id = q.event_id\nWHERE\n  q.consumer_group_name = $1\n  AND e.root LIKE 'd%';", [group])).rows[0];
    const order = design === 'old' ? 'q.event_id' : 'q.consumer_due_queued_event,\n  q.event_id';
    const { rows } = await client.query(`SELECT
  q.consumer_assigned_queued_event AS assigned
FROM
  consumer_queues AS q
  JOIN log AS e ON e.event_id = q.event_id
WHERE
  q.consumer_group_name = $1
  AND e.root LIKE 'd%'
ORDER BY
  ${order};`, [group]);
    const inverted = orderInversions(rows.map(row => row.assigned?.getTime() ?? NaN), steps, steps ? 0 : pacerOrderToleranceMs);
    if (checked.finished !== size || checked.expired || checked.left_due || inverted.length)
      throw new Error(`due-drain: group ${group} failed its self-checks: ${JSON.stringify({ size, design, ...checked, unordered: inverted.length, inverted: inverted.slice(0, 10) })}`);
  };
  // The rows that a cap or a cell of single steps left: no later step may take them.
  const retire = async group =>
  {
    await client.query("BEGIN;");
    await client.query("SET LOCAL session_replication_role = REPLICA;");
    await client.query("UPDATE\n  consumer_queues AS q\nSET\n  consumer_expired_queued_event = pg_catalog.now()\nWHERE\n  q.consumer_group_name = $1\n  AND q.consumer_id IS NULL\n  AND q.consumer_due_queued_event IS NOT NULL\n  AND q.consumer_expired_queued_event IS NULL;", [group]);
    await client.query("COMMIT;");
  };
  // After its repeat, the rows of a group leave the tables, with the triggers off. So the time
  // for each event does not rise with the number of groups in one server (RFC 0035, change 10).
  const remove = async group =>
  {
    await client.query("BEGIN;");
    await client.query("SET LOCAL session_replication_role = REPLICA;");
    await client.query("DELETE FROM consumer_queues AS q\nWHERE q.consumer_group_name = $1;", [group]);
    await client.query("DELETE FROM aggregates AS a\nWHERE a.aggregate = $1;", [group]);
    await client.query("DELETE FROM log AS l\nWHERE l.aggregate = $1;", [group]);
    // The stand-in consumers and their connections leave too (RFC 0035, change 12).
    await client.query("WITH gone AS\n(\n  DELETE FROM consumers AS c\n  WHERE c.consumer_group_name = $1\n  RETURNING\n    c.consumer_id\n)\nDELETE FROM connections AS n USING gone\nWHERE n.connection_id = gone.consumer_id;", [group]);
    await client.query("COMMIT;");
  };
  // One repeat of part A. The budget stops only a repeat of a cell. With a design (`due-read`),
  // the repeat first installs the assignment of that design, so each drain of the mode has the
  // same DDL before it. Without a design (`due-drain`), the lineage stays and the order is `new`.
  const drain = async (prefix, cell, withPlans, budgeted, design = null) =>
  {
    if (design) await install(design);
    const base = (await client.query("SELECT\n  pg_catalog.clock_timestamp() - INTERVAL '1 hour' AS base;")).rows[0].base;
    const { group } = await seed(prefix, cell.size, cell.consumers, base);
    // The environment of the repeat (RFC 0061), with the load.
    const result = { group, ...design && { design }, load_start: loadavg()[0], ...environment && { environment_start: await environment() } };
    if (withPlans) result.plans = await plans(group, new Date().toISOString());
    const indexesBefore = await indexStats();
    const steps = [], assigned = [];
    let remaining = cell.size, consumerUs = 0, stalled = false, cut = false;
    const started = performance.now();
    while (remaining > 0 && !stalled && (!cell.steps || steps.length < cell.steps))
    {
      if (cell.cap && performance.now() - started > cell.cap * 60000) break;
      if (budgeted && overBudget())
      {
        cut = true;
        break;
      }
      // A new session for each call, as each run of the pacer job has, so the plan cache of the
      // step starts empty, as in the pacer.
      const session = new pg.Client({ connectionString: container.getConnectionUri(), statement_timeout: 600_000 });
      await session.connect();
      let out;
      try
      {
        // A literal call, not a prepared one, so the procedure can commit, as in the other steps.
        out = (await session.query(`CALL qa_micro_due_drain (${session.escapeLiteral(group)}, ${chunkSeconds}, ${cell.steps ? cell.steps - steps.length : 'NULL'}, ${remaining}, NULL, NULL, NULL, NULL);`)).rows[0];
        await session.query("SELECT\n  pg_catalog.pg_stat_force_next_flush ();");
      }
      finally
      {
        await session.end();
      }
      steps.push(...out.step_us.map(Number));
      assigned.push(...out.assigned.map(Number));
      consumerUs += Number(out.consumer_us);
      remaining = Number(out.remaining);
      stalled = out.stalled;
      console.log(`due-drain: ${group}: ${remaining} rows left, ${Math.round((performance.now() - started) / 1000)} s`);
    }
    const seconds = (performance.now() - started) / 1000;
    const indexes = indexChanges(indexesBefore, await indexStats());
    const small = await smallTables();
    const reads = indexes.consumer_queues_due?.idx_tup_read ?? 0;
    // The reads of RFC 0062: the entries read through the due index and the unassigned index.
    const readEntries = reads + (indexes.consumer_queues_unassigned?.idx_tup_read ?? 0);
    if (stalled && remaining > 0) throw new Error(`due-drain: a step of ${group} assigned nothing, with ${remaining} due rows left`);
    const drained = remaining === 0;
    if (drained) await verify(group, cell.size, design ?? 'new', assigned);
    await retire(group);
    await remove(group);
    if (drained && steps.length !== Math.ceil(cell.size / cell.consumers)) throw new Error(`due-drain: ${group} took ${steps.length} steps, not ${Math.ceil(cell.size / cell.consumers)}`);
    const stride = Math.max(1, Math.ceil(steps.length / 500));
    let left = cell.size;
    const samples = [];
    steps.forEach((us, index) =>
    {
      if (index % stride === 0) samples.push([left, us / 1000]);
      left -= assigned[index];
    });
    return { ...result, drained, rows_left: remaining, drain_seconds: seconds, step_seconds: steps.reduce((a, b) => a + b, 0) / 1e6,
      consumer_seconds: consumerUs / 1e6, steps: steps.length, longest_step_ms: steps.length ? Math.max(...steps) / 1000 : null,
      p95_step_ms: steps.length ? at(steps, 0.95) / 1000 : null, median_step_ms: steps.length ? at(steps, 0.5) / 1000 : null, due_index_reads: reads,
      reads_over_model: reads / (cell.size * cell.size / (2 * cell.consumers)), reads_per_step: steps.length ? readEntries / steps.length : null,
      unassigned_scans: indexes.consumer_queues_unassigned?.idx_scan ?? 0, index_changes: indexes, small_tables: small, database_size: await databaseSize(), samples,
      load_end: loadavg()[0], ...environment && { environment_end: await environment() }, ...cut && { stopped_by_budget: true } };
  };
  // The pacer is paused and autovacuum is off for the tables of the drain, in part A and in
  // `due-read`.
  // The step due-read-vacuum keeps autovacuum on for consumer_queues (RFC 0062, diagnostic).
  const quiet = async (vacuumQueues = false) =>
  {
    await pausePacer(client);
    for (const table of quietTables.filter(name => !(vacuumQueues && name === 'consumer_queues'))) await client.query(`ALTER TABLE ${table} SET (autovacuum_enabled = OFF);`);
    autovacuumOff = true;
    await aggregatesAutovacuum('SET (autovacuum_enabled = OFF)');
  };
  const unquiet = async () =>
  {
    for (const table of quietTables) await client.query(`ALTER TABLE ${table} RESET (autovacuum_enabled);`);
    autovacuumOff = false;
    await aggregatesAutovacuum('RESET (autovacuum_enabled)');
  };
  // The noise control: cell 1000x10 as reference and as control, in the order ABBA, before the
  // cells; and the drift: the same cell again after them.
  const noiseCell = { size: 1000, consumers: 10, cap: 30 };
  const noiseDrains = async (part, noise, design) =>
  {
    for (let index = 0; index < 2 * noiseRepeats; index++)
    {
      const side = [0, 3].includes(index % 4) ? 'reference' : 'control';
      noise[side].push(await drain(`noise-${side}`, noiseCell, false, false, design));
      saved(part, `noise-${side}`, noise[side].at(-1));
    }
  };
  const driftDrains = async (part, drift, design) =>
  {
    for (let index = 0; index < driftRepeats; index++)
    {
      drift.push(await drain('drift', noiseCell, false, false, design));
      saved(part, 'drift', drift.at(-1));
    }
  };
  const skippedCells = (runs, skipped) => [...runs.filter(({ repeats }) => !repeats.some(run => run.steps)).map(({ cell }) => `${cell.size}x${cell.consumers}`), ...skipped];
  if (partA)
  {
    await quiet();
    const noise = { reference: [], control: [] };
    const runs = [], skipped = [], drift = [];
    let stopped = null;
    parts.due_drain = () =>
    {
      // A cell without a step has no record: it is a skipped cell.
      const measured = {};
      for (const { cell, repeats, cut } of runs.filter(({ repeats }) => repeats.some(run => run.steps)))
      {
        const name = `${cell.size}x${cell.consumers}`;
        const times = repeats.filter(run => run.drained).map(run => run.drain_seconds);
        const longest = Math.max(...repeats.filter(run => run.steps).map(run => run.longest_step_ms));
        measured[name] = { size: cell.size, consumers: cell.consumers, cap_minutes: cell.cap, single_steps: cell.steps ?? null,
          drain_median_seconds: at(times, 0.5), drain_min_seconds: times.length ? Math.min(...times) : null, drain_max_seconds: times.length ? Math.max(...times) : null,
          repeat_spread: cell.repeats >= 3 ? spread(times) : null, longest_step_ms: longest, lock_hold_within_limit: longest <= lockHoldLimitMs, ...cut && { stopped_by_budget: true }, repeats };
        measured[name].repeats_valid = measured[name].repeat_spread === null || measured[name].repeat_spread <= 0.10;
      }
      // The time of a drain against D times the time for each event of the cell 1000xk.
      for (const cell of Object.values(measured))
      {
        const small = measured[`1000x${cell.consumers}`];
        cell.quadratic_share = small?.drain_median_seconds && cell.drain_median_seconds ? cell.drain_median_seconds / (cell.size * small.drain_median_seconds / 1000) : null;
      }
      const largest = Object.fromEntries([...new Set(Object.values(measured).map(cell => cell.consumers))].sort((a, b) => a - b).map(consumers =>
        [consumers, Math.max(0, ...Object.values(measured).filter(cell => cell.consumers === consumers && cell.lock_hold_within_limit).map(cell => cell.size))]));
      return { ...controlReport(noise, drift), cells: measured, largest_size_within_lock_hold: largest, skipped_cells: skippedCells(runs, skipped), stopped, facts };
    };
    await noiseDrains('due-drain', noise, null);
    for (const cell of tableCells(partACells, cells))
    {
      if (stopped || overBudget())
      {
        stopped = 'budget';
        skipped.push(`${cell.size}x${cell.consumers}`);
        continue;
      }
      const repeats = [];
      const run = { cell, repeats, cut: false };
      runs.push(run);
      for (let repeat = 0; repeat < cell.repeats && !overBudget(); repeat++)
      {
        repeats.push(await drain('a', cell, repeat === 0, true));
        saved('due-drain', `${cell.size}x${cell.consumers}`, repeats.at(-1));
      }
      run.cut = repeats.length < cell.repeats || repeats.some(repeat => repeat.stopped_by_budget);
      if (run.cut) stopped = 'budget';
    }
    await driftDrains('due-drain', drift, null);
    await unquiet();
  }
  if (partRead)
  {
    await quiet(readVacuum);
    const noise = { reference: [], control: [] };
    const runs = [], skipped = [], drift = [];
    let stopped = null;
    const table = tableCells(readCells, cells, { order: ['old', 'new'], cap: 30 });
    const planned = table.filter(cell => cell.order.includes('new')).map(cell => `${cell.size}x${cell.consumers}`);
    parts.due_read = () =>
    {
      // A cell without a step has no record: it is a skipped cell.
      const measured = {};
      for (const { cell, repeats, cut } of runs.filter(({ repeats }) => repeats.some(run => run.steps)))
      {
        const designs = Object.fromEntries(['old', 'new'].filter(name => repeats.some(run => run.design === name))
          .map(name => [name, readDesign(repeats.filter(run => run.design === name))]));
        measured[`${cell.size}x${cell.consumers}`] = { size: cell.size, consumers: cell.consumers, order: cell.order, cap_minutes: cell.cap, single_steps: cell.steps ?? null,
          ...cut && { stopped_by_budget: true }, designs };
      }
      const control = controlReport(noise, drift);
      // The noise control, the drift and the repeats judge the times only (RFC 0062).
      const timesValid = control.noise_control.valid && control.drift.end_over_start_median !== null && !control.drift.flagged &&
        Object.values(measured).every(cell => Object.values(cell.designs).every(design => design.repeats_valid));
      return { ...control, autovacuum_consumer_queues: readVacuum, times_valid: timesValid, cells: measured, limits: readLimits(measured, planned), skipped_cells: skippedCells(runs, skipped), stopped, facts };
    };
    try
    {
      // One drain of a group whose name sorts after all other groups of the run, before the
      // noise control, with no record. Then no later group of the run has the fast name (RFC
      // 0035, "Result of the diagnostic of the noise control", change 14, and RFC 0062).
      await drain('zz-sentinel', noiseCell, false, false, 'new');
      await noiseDrains('due-read', noise, 'new');
      for (const cell of table)
      {
        const name = `${cell.size}x${cell.consumers}`;
        if (stopped || overBudget())
        {
          stopped = 'budget';
          skipped.push(name);
          continue;
        }
        const repeats = [];
        const run = { cell, repeats, cut: false };
        runs.push(run);
        for (const design of cell.order)
        {
          if (overBudget()) break;
          // The plans of the new read, on the first repeat of `new` in each cell.
          repeats.push(await drain('r', cell, design === 'new' && !repeats.some(repeat => repeat.design === 'new'), true, design));
          saved('due-read', `${name}-${design}`, repeats.at(-1));
        }
        run.cut = repeats.length < cell.order.length || repeats.some(repeat => repeat.stopped_by_budget);
        if (run.cut) stopped = 'budget';
      }
      await driftDrains('due-read', drift, 'new');
    }
    finally
    {
      // The assignment of the lineage comes back for the steps after this one.
      await install('new');
    }
    await unquiet();
  }
  if (partB) await pacerDrain({ client, container, cells: tableCells(partBCells, cells), seed, verify, retire, remove, facts, parts, saved, overBudget, indexStats, indexChanges, smallTables, databaseSize, environment });
  await client.query("RESET statement_timeout;");
  return snapshot();
}

// Pauses the pacer job, and stops a run that loops: its run goes on for up to 55 seconds.
async function pausePacer(client)
{
  await client.query("SELECT\n  cron.alter_job (j.jobid, active => FALSE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'pacer';");
  let empty = 0;
  for (let attempt = 0; attempt < 60; attempt++)
  {
    const { running } = (await client.query("SELECT\n  pg_catalog.count(pg_catalog.pg_terminate_backend(a.pid))::INTEGER AS running\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  a.pid <> pg_catalog.pg_backend_pid()\n  AND a.query LIKE 'CALL consumer_queues_pace%';")).rows[0];
    empty = running ? 0 : empty + 1;
    if (empty === 2) return;
    await delay(1000);
  }
  throw new Error('due-drain: the pacer did not stop after its job was paused');
}

// Waits until a run of the pacer job is active. pg_cron 1.6.7 can lose a change of its jobs after
// a reset of the invalidation queue of its launcher, and a reload repairs that (RFC 0041). No QA
// run showed the loss, but the wait still tries one reload, and the report records it.
async function resumePacer(client)
{
  await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'pacer';");
  const active = async () => (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS running\nFROM\n  pg_catalog.pg_stat_activity AS a\nWHERE\n  a.pid <> pg_catalog.pg_backend_pid()\n  AND a.state = 'active'\n  AND a.query LIKE 'CALL consumer_queues_pace%';")).rows[0].running;
  for (const reload of [false, true])
  {
    if (reload) await client.query("SELECT\n  pg_catalog.pg_reload_conf();");
    const until = Date.now() + 130000;
    while (Date.now() < until)
    {
      if (await active()) return { reloaded: reload };
      await delay(500);
    }
  }
  throw new Error('due-drain-pacer: no run of the pacer job started');
}

// The start of the first run of the pacer job after the seed. pg_cron adds the row of a run
// before the run starts, and sets its start time when the run starts.
async function firstRun(client, committed)
{
  for (let attempt = 0; attempt < 600; attempt++)
  {
    const { first } = (await client.query("SELECT\n  pg_catalog.min(d.start_time) AS first\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'pacer'\n  AND d.start_time > $1::TIMESTAMPTZ;", [committed])).rows[0];
    if (first) return first;
    await delay(100);
  }
  throw new Error('due-drain-pacer: no run of the pacer job after the seed has a start time after 60 seconds');
}

// Part B: the real pacer job drains each backlog, while a second session consumes.
async function pacerDrain({ client, container, cells, seed, verify, retire, remove, facts, parts, saved, overBudget, indexStats, indexChanges, smallTables, databaseSize, environment })
{
  const time = value => new Date(value).getTime();
  const consumer = new pg.Client({ connectionString: container.getConnectionUri(), statement_timeout: 600_000 });
  await consumer.connect();
  const measured = {}, skipped = [];
  let stopped = null, reloaded = false;
  parts.due_drain_pacer = () => ({ pacer_reloaded: reloaded, cells: measured, skipped_cells: skipped, stopped, facts });
  try
  {
    for (const cell of cells.filter(cell => cell.size < 1000000))
    {
      const name = `${cell.size}x${cell.consumers}`;
      if (stopped || overBudget())
      {
        stopped = 'budget';
        skipped.push(name);
        continue;
      }
      const repeats = [];
      measured[name] = { repeats };
      for (let repeat = 0; repeat < cell.repeats; repeat++)
      {
        if (overBudget())
        {
          stopped = 'budget';
          break;
        }
        // The seed runs while the pacer is paused, and its due times passed an hour before. So
        // the first pacer run after the seed finds the whole backlog due, as after downtime.
        await pausePacer(client);
        const base = (await client.query("SELECT\n  pg_catalog.clock_timestamp() - INTERVAL '1 hour' AS base;")).rows[0].base;
        const { group, committed } = await seed('b', cell.size, cell.consumers, base);
        const indexesBefore = await indexStats();
        reloaded = (await resumePacer(client)).reloaded || reloaded;
        const from = await firstRun(client, committed);
        const loadStart = loadavg()[0];
        const environmentStart = environment ? await environment() : null;
        let consumed = 0;
        const until = time(from) + (cell.cap ?? 60) * 60000;
        while (consumed < cell.size && Date.now() < until)
        {
          if (overBudget())
          {
            stopped = 'budget';
            break;
          }
          const runFor = Math.round(Math.min(50, Math.max(1, (until - Date.now()) / 1000)));
          consumed = Number((await consumer.query(`CALL qa_micro_due_consume (${consumer.escapeLiteral(group)}, ${runFor}, ${cell.size}, ${consumed});`)).rows[0].consumed);
          console.log(`due-drain-pacer: ${group}: ${consumed} rows consumed, ${Math.round((Date.now() - time(from)) / 1000)} s`);
        }
        // The pause stops the pacer process, so it sends its counters, and no run assigns more.
        await consumer.query("SELECT\n  pg_catalog.pg_stat_force_next_flush ();");
        await pausePacer(client);
        const indexes = indexChanges(indexesBefore, await indexStats());
        const small = await smallTables();
        const drained = consumed === cell.size;
        if (drained) await verify(group, cell.size);
        await retire(group);
        const times = (await client.query("SELECT\n  pg_catalog.min(q.consumer_assigned_queued_event) AS first,\n  pg_catalog.max(q.consumer_assigned_queued_event) AS last\nFROM\n  consumer_queues AS q\n  JOIN log AS e ON e.event_id = q.event_id\nWHERE\n  q.consumer_group_name = $1\n  AND e.root LIKE 'd%';", [group])).rows[0];
        const runs = (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS runs,\n  pg_catalog.count(DISTINCT pg_catalog.date_trunc('minute', d.start_time))::INTEGER AS minutes\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'pacer'\n  AND d.start_time >= $1::TIMESTAMPTZ\n  AND d.start_time <= pg_catalog.clock_timestamp();", [from])).rows[0];
        // The times are read, so the rows of the group can go (change 10).
        await remove(group);
        const lastAssigned = times.last ? time(times.last) : Date.now();
        const wholeMinutes = Math.floor((lastAssigned - time(from)) / 60000);
        repeats.push({ group, drained, consumed, pacer_wait_seconds: (time(from) - time(committed)) / 1000, drain_seconds: drained ? (lastAssigned - time(from)) / 1000 : null,
          first_to_last_seconds: times.first ? (time(times.last) - time(times.first)) / 1000 : null,
          events_per_second: drained ? cell.size / ((lastAssigned - time(from)) / 1000) : null, pacer_runs: runs.runs, pacer_minutes: runs.minutes,
          pacer_minutes_missed: Math.max(0, wholeMinutes - runs.minutes), due_index_reads: indexes.consumer_queues_due?.idx_tup_read ?? 0, index_changes: indexes,
          small_tables: small, database_size: await databaseSize(), load_start: loadStart, load_end: loadavg()[0],
          ...environment && { environment_start: environmentStart, environment_end: await environment() } });
        saved('due-drain-pacer', name, repeats.at(-1));
        if (!drained) break;
      }
      if (!repeats.length)
      {
        delete measured[name];
        skipped.push(name);
        continue;
      }
      const times = repeats.filter(run => run.drained).map(run => run.drain_seconds);
      measured[name] = { size: cell.size, consumers: cell.consumers, cap_minutes: cell.cap, drain_median_seconds: at(times, 0.5),
        drain_min_seconds: times.length ? Math.min(...times) : null, drain_max_seconds: times.length ? Math.max(...times) : null,
        repeat_spread: cell.repeats >= 3 ? spread(times) : null, ...stopped && { stopped_by_budget: true }, repeats };
      // A cell at its cap leaves rows that would change the next cell, so the part stops. The
      // rows of a repeat that the budget stopped are retired, and the part records the cells left.
      if (!stopped && repeats.some(run => !run.drained)) break;
    }
  }
  finally
  {
    await consumer.end();
  }
  // The pacer logs a failed step of a group as a warning in the server log.
  const logs = spawnSync('docker', ['logs', container.getId()], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const text = `${logs.stdout ?? ''}${logs.stderr ?? ''}`;
  for (const cell of Object.values(measured))
  {
    for (const run of cell.repeats) run.pacer_warnings = text.split('\n').filter(line => line.includes(`the pacer step of group ${run.group} failed`)).length;
    cell.valid = cell.repeats.every(run => run.pacer_warnings === 0 && run.pacer_minutes_missed === 0);
  }
}
