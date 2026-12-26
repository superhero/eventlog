import { readFileSync } from 'node:fs';
import { pauseWatcher } from './watcher.js';

// The admin read of the paces (RFC 0069, "Admin read of the paces"): the cost of a rolling peak
// from the log events, by two ways, against the read of the queue rows and against the other
// statistics of the overview of the admin portal, on the same log.

const GROUPS = Array.from({ length: 10 }, (_, index) => `qa-pace-g${index}`);
const DAYS = 14;
// Each item has 6 places in the event IDs. 4 to 6 of them hold an event, 4.22 on average.
const PLACES = 6;
const ROWS_EACH = 4.22;
const CHUNK = 250000;
// One small group with 5.6 % of the queue; the large group with 50 % and two small ones; and all
// groups with 990 paced groups that have no work, only for 7 days.
const idle = Array.from({ length: 990 }, (_, index) => [`qa-pace-idle-${index}`, 1]);
const PACED = { small: [[GROUPS[9], 1]], large: [[GROUPS[0], 1], [GROUPS[1], 60], [GROUPS[9], 1]], many: [...GROUPS.map(group => [group, 1]), ...idle] };
const WARMUP = 1;

const DESIGNS = {
  log: days => `SELECT * FROM statistics_read_paces (${days})`,
  control: days => `SELECT * FROM statistics_read_paces (${days})`,
  queue: days => `SELECT * FROM qa_pace_read_queue (${days})`,
  fixed: days => `SELECT * FROM qa_pace_read_fixed (${days})`,
  events: () => `SELECT * FROM statistics_read_events (${DAYS})`,
  growth: () => 'SELECT * FROM statistics_read_log_growth (8)',
};

const at = (values, fraction) => [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];

// The items (from, to]. The triggers are off, so the statement writes the projections too. An
// item is published to one group and assigned at once, or waits and gets an "event assigned"
// (20 %). 1 % of the items are released and assigned again. Each is confirmed and finalized.
async function seedItems(client, { from, to, items, base })
{
  await client.query("BEGIN;");
  await client.query("SET LOCAL session_replication_role = REPLICA;");
  await client.query(`WITH item AS
(
  SELECT
    n,
    $4::NUMERIC + (n - 1) * ${PLACES} AS first_id,
    pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - INTERVAL '${DAYS - 1} days' + (pg_catalog.now() - (pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - INTERVAL '${DAYS - 1} days')) * ((n - 1)::DOUBLE PRECISION / $3::BIGINT) AS published_at,
    ($5::TEXT[])[ CASE WHEN n * 48271 % 2147483647 % 2 = 0 THEN
      1
    ELSE
      2 + n * 48271 % 2147483647 / 2 % 9
    END] AS group_name,
    n % 5 = 0 AS waited,
    n % 100 = 1 AS released
  FROM
    pg_catalog.generate_series($1::BIGINT + 1, $2::BIGINT) AS n
),
entry AS
(
  SELECT
    i.first_id + e.place AS event_id,
    i.published_at + INTERVAL '1 millisecond' * e.place AS recorded_at,
    e.aggregate,
    e.root,
    e.event,
    e.event_body
  FROM
    item AS i
    CROSS JOIN LATERAL
    (
      VALUES (0, 'qa-pace', i.n::TEXT, 'created', pg_catalog.jsonb_build_object('order_id', i.n, 'padding', pg_catalog.repeat('x', 200)),
          TRUE),
        (1, 'system consumer coordination', i.first_id::TEXT, 'event queued', pg_catalog.jsonb_build_object('event_id', i.first_id::TEXT, 'aggregate', 'qa-pace', 'consumer_group_names', pg_catalog.jsonb_build_array(i.group_name)) || CASE WHEN i.waited THEN
            '{}'::JSONB
          ELSE
            '{"consumer_ids":["1000000000209"]}'::JSONB
          END,
          TRUE),
        (2, 'system consumer coordination', i.group_name, 'event released', pg_catalog.jsonb_build_object('event_id', i.first_id::TEXT, 'consumer_group_name', i.group_name, 'consumer_id', '1000000000209'),
          i.released),
        (3, 'system consumer coordination', i.first_id::TEXT, 'event assigned', pg_catalog.jsonb_build_object('event_id', i.first_id::TEXT, 'consumer_group_names', pg_catalog.jsonb_build_array(i.group_name), 'consumer_ids', pg_catalog.jsonb_build_array('1000000000210')),
          i.waited
            OR i.released),
          (4, 'system consumer coordination', i.group_name, 'event confirmed', pg_catalog.jsonb_build_object('event_id', i.first_id::TEXT, 'consumer_group_name', i.group_name, 'consumer_id', '1000000000210'),
            TRUE),
          (5, 'system consumer coordination', i.group_name, 'event finalized', pg_catalog.jsonb_build_object('event_id', i.first_id::TEXT, 'consumer_group_name', i.group_name, 'consumer_id', '1000000000210'),
            TRUE)
    ) AS e (place, aggregate, root, event, event_body, STORED)
    WHERE
      e.stored
),
LOGGED AS
(
  INSERT INTO log (event_id, recorded_at, aggregate, root, event, version, event_body)
  SELECT
    e.event_id,
    e.recorded_at,
    e.aggregate,
    e.root,
    e.event,
    '1.0',
    e.event_body
  FROM
    entry AS e
  ORDER BY
    e.event_id
),
projected AS
(
  INSERT INTO aggregates (aggregate, root, event_id)
  SELECT
    e.aggregate,
    e.root,
    e.event_id
  FROM
    entry AS e
)
  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event)
  SELECT
    i.group_name,
    i.first_id,
    'qa-pace',
    '1000000000210'::NUMERIC,
    i.published_at + INTERVAL '1 millisecond' * CASE WHEN i.waited
      OR i.released THEN
      3
    ELSE
      1
    END,
    i.published_at + INTERVAL '4 milliseconds',
    i.published_at + INTERVAL '5 milliseconds'
  FROM
    item AS i
  ORDER BY
    i.first_id;`, [from, to, items, base, GROUPS]);
  await client.query("COMMIT;");
}

async function capturePlan(client, statement)
{
  const notices = [];
  const listen = notice => notices.push(notice.message);
  client.on('notice', listen);
  try
  {
    for (const setting of ["LOAD 'auto_explain';", 'SET auto_explain.log_min_duration = 0;', 'SET auto_explain.log_nested_statements = ON;', 'SET auto_explain.log_analyze = ON;', 'SET auto_explain.log_buffers = ON;', 'SET auto_explain.log_timing = OFF;', "SET auto_explain.log_level = 'notice';", "SET client_min_messages = 'notice';"]) await client.query(setting);
    await client.query(`${statement};`);
  }
  finally
  {
    await client.query("RESET auto_explain.log_min_duration;");
    await client.query("RESET client_min_messages;");
    client.off('notice', listen);
  }
  // The plan of the read is the last nested statement before the caller's own one: the longest.
  return notices.filter(notice => /Scan/.test(notice)).sort((a, b) => b.length - a.length)[0]?.split('\n').slice(0, 90) ?? null;
}

// The step: client is the owner session of the micro server, size is in millions of log events.
export async function paceReadStep({ client, size, rounds, balanced })
{
  const report = { days: DAYS, groups: GROUPS.length, size_millions: size, cells: {} };
  await client.query("SET statement_timeout = 0;");
  await client.query(readFileSync(new URL('./pace-read-designs.sql', import.meta.url), 'utf8'));
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-pace\",\"event\":\"created\",\"schema\":{}}'::JSONB);");
  await pauseWatcher(client);
  const started = performance.now();
  const items = Math.round(size * 1000000 / ROWS_EACH);
  const { rows: [{ base }] } = await client.query("SELECT\n  (pg_catalog.nextval('log_event_id') + 1)::TEXT AS base;");
  for (let from = 0; from < items; from += CHUNK) await seedItems(client, { from, to: Math.min(from + CHUNK, items), items, base });
  await client.query("SELECT\n  pg_catalog.setval('log_event_id', $1::BIGINT + $2::BIGINT);", [base, items * PLACES]);
  for (const table of ['log', 'aggregates', 'consumer_queues']) await client.query(`VACUUM (FREEZE, ANALYZE) ${table};`);
  const { rows: [facts] } = await client.query(`SELECT
(
    SELECT
      pg_catalog.count(*)
    FROM
      log
)::INTEGER AS log_events,
(
    SELECT
      pg_catalog.count(*)
    FROM
      consumer_queues
)::INTEGER AS queue_rows,
  pg_catalog.pg_total_relation_size('log')::BIGINT / 1048576 AS log_mb,
  pg_catalog.pg_total_relation_size('consumer_queues')::BIGINT / 1048576 AS queue_mb,
  pg_catalog.current_setting('work_mem') AS work_mem,
  pg_catalog.current_setting('shared_buffers') AS shared_buffers;`);
  report.seed = { ...facts, items, seconds: (performance.now() - started) / 1000 };
  for (const [paced, groups] of Object.entries(PACED))
  {
    await client.query("DELETE FROM consumer_group_paces;");
    for (const [group, seconds] of groups) await client.query("INSERT INTO consumer_group_paces (consumer_group_name, pace_events, pace_seconds)\n  VALUES ($1, 100, $2);", [group, seconds]);
    await client.query("ANALYZE consumer_group_paces;");
    for (const days of paced === 'many' ? [7] : [7, DAYS])
    {
      const cell = `${size}m_${paced}_${days}d`;
      const names = Object.keys(DESIGNS);
      const results = {}, plans = {}, times = Object.fromEntries(names.map(name => [name, []]));
      for (const name of names)
      {
        if (name !== 'control') plans[name] = await capturePlan(client, DESIGNS[name](days));
        if (name !== 'events' && name !== 'growth') results[name] = (await client.query(`${DESIGNS[name](days)};`)).rows;
      }
      if (JSON.stringify(results.log) !== JSON.stringify(results.queue)) throw new Error(`pace-read: ${cell}: log and queue differ: ${JSON.stringify(results)}`);
      for (let round = 0; round < WARMUP + rounds; round++)
      {
        for (const name of balanced(names, round))
        {
          const begin = performance.now();
          await client.query(`${DESIGNS[name](days)};`);
          if (round >= WARMUP) times[name].push(performance.now() - begin);
        }
      }
      const ratios = (name, reference) => times[name].map((value, round) => value / times[reference][round]);
      const ratio = values => ({ p25: at(values, 0.25), median: at(values, 0.5), p75: at(values, 0.75) });
      report.cells[cell] = {
        peaks: { log: results.log.slice(0, 10), fixed: results.fixed.slice(0, 10) },
        median_ms: Object.fromEntries(names.map(name => [name, at(times[name], 0.5)])),
        over_log: Object.fromEntries(names.filter(name => name !== 'log').map(name => [name, ratio(ratios(name, 'log'))])),
        over_events: Object.fromEntries(names.filter(name => name !== 'events').map(name => [name, ratio(ratios(name, 'events'))])),
        plans, raw: times,
      };
      console.error(`pace-read ${cell}: ${JSON.stringify(report.cells[cell].median_ms)}`);
    }
  }
  await client.query("DROP FUNCTION qa_pace_read_fixed, qa_pace_read_queue;");
  await client.query("RESET statement_timeout;");
  return report;
}
