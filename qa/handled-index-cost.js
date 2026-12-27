import { BENCH_INDEXES, INDEX_2, INDEX_3, median } from './dead-letter-history.js';
import { medianInterval } from './pace-window.js';
import { pauseWatcher } from './watcher.js';

// The write cost of an index for the handled dead letters of all groups (RFC 0053, S10). Each design
// runs the same DDL before its round. A design with no index drops it again before the round, so the
// round of an index design also pays for the test of its predicate on each change of a queue row.
export const DESIGNS = { without: null, control: null, index2: INDEX_2, index3: INDEX_3 };
// The last call of an item. `handled` is a dead letter that a call then marks as handled, and only
// this ending adds an entry to the index.
export const ENDINGS = ['finalized', 'dead_lettered', 'handled'];
export const PARTS = ['item', 'publish', 'confirm', 'end', 'handle'];
// The limits, set in RFC 0053 before the runs.
export const LIMITS = { controlLow: 0.98, controlHigh: 1.02, intervalWidth: 0.04, finalized: 1.03, dead_lettered: 1.03, handled: 1.1 };
// The finalized events of the history, and also its handled dead letters: as many as at size 10 of
// dead-letter-history.
export const HISTORY = 100000;
const GROUP = 'qa-micro-handled';

const at = (values, fraction) => [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];

// One round: each call in its own transaction, as a client sends it. The session is the consumer.
const procedure = `CREATE PROCEDURE qa_micro_handled (ending TEXT, group_name TEXT, operations INTEGER, INOUT publish_us DOUBLE PRECISION DEFAULT NULL, INOUT confirm_us DOUBLE PRECISION DEFAULT NULL, INOUT end_us DOUBLE PRECISION DEFAULT NULL, INOUT handle_us DOUBLE PRECISION DEFAULT NULL, INOUT wal_bytes DOUBLE PRECISION DEFAULT NULL)
LANGUAGE plpgsql
AS $micro$
DECLARE
  consumer NUMERIC := connections_current ();
  first_lsn PG_LSN := pg_catalog.pg_current_wal_insert_lsn();
  moment TIMESTAMPTZ;
  published NUMERIC;
  appended NUMERIC;
  publishing INTERVAL := INTERVAL '0';
  confirming INTERVAL := INTERVAL '0';
  closing INTERVAL := INTERVAL '0';
  handling INTERVAL := INTERVAL '0';
BEGIN
  FOR operation IN 1 .. operations LOOP
    moment := pg_catalog.clock_timestamp();
    CALL log_insert_and_queue_with_retry (group_name, '1', 'created', '1.0', '{}'::JSONB, published);
    publishing := publishing + (pg_catalog.clock_timestamp() - moment);
    COMMIT;
    moment := pg_catalog.clock_timestamp();
    CALL consumers_confirm_with_retry (group_name, published, appended);
    confirming := confirming + (pg_catalog.clock_timestamp() - moment);
    COMMIT;
    moment := pg_catalog.clock_timestamp();
    IF ending = 'finalized' THEN
      CALL consumers_finalize_with_retry (group_name, published, appended);
    ELSE
      appended := NULL;
      CALL log_insert ('system consumer coordination', group_name, 'event dead-lettered', '1.0', pg_catalog.jsonb_build_object('consumer_group_name', group_name, 'consumer_id', event_id_text (consumer), 'event_id', event_id_text (published)), appended, consumer);
    END IF;
    closing := closing + (pg_catalog.clock_timestamp() - moment);
    COMMIT;
    IF ending = 'handled' THEN
      moment := pg_catalog.clock_timestamp();
      CALL consumers_handle_dead_letter_with_retry (group_name, published, appended);
      handling := handling + (pg_catalog.clock_timestamp() - moment);
      COMMIT;
    END IF;
  END LOOP;
  publish_us := EXTRACT(EPOCH FROM publishing) * 1000000 / operations;
  confirm_us := EXTRACT(EPOCH FROM confirming) * 1000000 / operations;
  end_us := EXTRACT(EPOCH FROM closing) * 1000000 / operations;
  handle_us := EXTRACT(EPOCH FROM handling) * 1000000 / operations;
  wal_bytes := (pg_catalog.pg_current_wal_insert_lsn() - first_lsn)::DOUBLE PRECISION / operations;
END;
$micro$;`;

// The facts and the verdicts of one ending. `times` has the item times of each design, round by round,
// and `throttledUs` the quota pause of each round. The limits judge the item. The run is valid by the
// control only, so an index cannot make its own run valid.
export function judgeEnding(ending, { times, throttledUs })
{
  const ratios = name => times[name].map((value, round) => value / times.without[round]);
  const interval = medianInterval(ratios('control'));
  const control = median(ratios('control'));
  const problems = [];
  if (!(control >= LIMITS.controlLow && control <= LIMITS.controlHigh)) problems.push(`the control is ${control.toFixed(4)}`);
  if (!interval || interval.high - interval.low > LIMITS.intervalWidth) problems.push(`the interval of the control is ${interval ? `${interval.low.toFixed(4)} to ${interval.high.toFixed(4)}` : 'not known'}`);
  for (const [name, values] of Object.entries(throttledUs))
  {
    if (values.some(value => value !== 0)) problems.push(`${name} has a throttled round, or a round with no counter`);
  }
  const valid = problems.length === 0;
  const designs = Object.fromEntries(Object.keys(times).map(name =>
  {
    const over = ratios(name);
    return [name, { median_us: median(times[name]), over_without_median: median(over), over_without_p25: at(over, 0.25), over_without_p75: at(over, 0.75), over_without_interval: medianInterval(over),
      ...DESIGNS[name] && { limit: LIMITS[ending], fit: valid ? median(over) <= LIMITS[ending] : null } }];
  }));
  return { valid, problems, designs };
}

async function seedHandled(client)
{
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', $1::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));", [GROUP]);
  await client.query("CALL log_insert ('system consumer coordination', $1::TEXT, 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', $1::TEXT, 'aggregate', $1::TEXT, 'event', 'created'::TEXT, 'version', '1.0'));", [GROUP]);
  await client.query("CALL consumers_register_with_retry ($1, NULL);", [GROUP]);
  // The history has as many finalized events as handled dead letters. Triggers are skipped, so the
  // seed writes the rows of the projections itself, as the seed of the backpressure steps does.
  await client.query("BEGIN;");
  await client.query("SET LOCAL session_replication_role = REPLICA;");
  await client.query("WITH seeded AS\n(\n  INSERT INTO log (aggregate, root, event, version, event_body)\n  SELECT\n    $1,\n    n::TEXT,\n    'created',\n    '1.0',\n    '{}'::JSONB\n  FROM\n    generate_series(1, 2 * $2::INTEGER) AS n\n  RETURNING\n    event_id,\n    aggregate,\n    root\n),\nprojected AS\n(\n  INSERT INTO aggregates (aggregate, root, event_id)\n  SELECT\n    aggregate,\n    root,\n    event_id\n  FROM\n    seeded\n)\n  INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event, consumer_dead_lettered_queued_event, consumer_handled_queued_event)\n  SELECT\n    $1,\n    seeded.event_id,\n    $1,\n    connections_current (),\n    pg_catalog.now() - INTERVAL '4 days',\n  pg_catalog.now() - INTERVAL '4 days',\n  CASE WHEN seeded.root::INTEGER <= $2 THEN\n    pg_catalog.now() - INTERVAL '3 days'\n  END,\n  CASE WHEN seeded.root::INTEGER > $2 THEN\n    pg_catalog.now() - INTERVAL '3 days' + seeded.root::INTEGER * INTERVAL '1 second'\n  END,\n  CASE WHEN seeded.root::INTEGER > $2 THEN\n    pg_catalog.now()\n  END\nFROM\n  seeded;", [GROUP, HISTORY]);
  await client.query("COMMIT;");
}

// The step. `client` is the owner session of the micro server. `throttledUsec` starts a read of the
// quota pause and gives a function that ends it, and `checkpoint` gets the report after each round.
export async function handledIndexCostStep({ client, warmup = 4, rounds = 40, operations = 400, balanced, throttledUsec, checkpoint })
{
  const begin = performance.now();
  const names = Object.keys(DESIGNS);
  await client.query("SET statement_timeout = 0;");
  await pauseWatcher(client);
  const jobs = (await client.query("SELECT\n  j.jobid\nFROM\n  cron.job AS j\nWHERE\n  j.active;")).rows.map(row => row.jobid);
  for (const jobid of jobs) await client.query("SELECT\n  cron.alter_job ($1, active => FALSE);", [jobid]);
  for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} SET (autovacuum_enabled = OFF);`);
  await seedHandled(client);
  await client.query("VACUUM ANALYZE;");
  // Commits wait for no WAL flush, so the flush time of the disk does not hide the work.
  await client.query("SET synchronous_commit = OFF;");
  await client.query(procedure);
  const empty = () => Object.fromEntries(ENDINGS.map(ending => [ending, Object.fromEntries(names.map(name => [name, []]))]));
  const raw = { ...Object.fromEntries([...PARTS, 'wal'].map(part => [part, empty()])), throttledUs: empty() };
  const report = { history: HISTORY, operations, rounds, warmup, limits: LIMITS, endings: {}, index_bytes: {} };
  for (let round = 0; round < warmup + rounds; round++)
  {
    for (const ending of balanced(ENDINGS, round))
    {
      for (const name of balanced(names, round))
      {
        const index = DESIGNS[name];
        await client.query(BENCH_INDEXES[index ?? INDEX_3]);
        if (!index) await client.query(`DROP INDEX ${INDEX_3};`);
        // Autovacuum is off, so each round starts with the dead entries of no other round.
        await client.query("VACUUM (INDEX_CLEANUP ON) consumer_queues;");
        const present = (await client.query("SELECT\n  c.relname AS name\nFROM\n  pg_catalog.pg_class AS c\nWHERE\n  c.relname = ANY ($1);", [[INDEX_2, INDEX_3]])).rows.map(row => row.name);
        if (present.join() !== (index ?? '')) throw new Error(`handled-index-cost: ${name} has the indexes [${present.join()}]`);
        await client.query("SELECT\n  pg_catalog.pg_sleep(0.3);");
        const throttled = await throttledUsec();
        const times = (await client.query("CALL qa_micro_handled ($1, $2, $3, NULL, NULL, NULL, NULL, NULL);", [ending, GROUP, operations])).rows[0];
        const paused = await throttled();
        if (index)
        {
          report.index_bytes[name] = (await client.query("SELECT\n  pg_catalog.pg_relation_size($1::REGCLASS)::INTEGER AS bytes;", [index])).rows[0].bytes;
          await client.query(`DROP INDEX ${index};`);
        }
        if (round < warmup) continue;
        for (const part of PARTS.slice(1)) raw[part][ending][name].push(times[`${part}_us`]);
        raw.item[ending][name].push(times.publish_us + times.confirm_us + times.end_us + times.handle_us);
        raw.wal[ending][name].push(times.wal_bytes);
        raw.throttledUs[ending][name].push(paused);
      }
    }
    checkpoint(report, raw);
  }
  // Each item has its end, so no design did less work.
  report.facts = (await client.query("SELECT\n  COUNT(*) FILTER (WHERE q.consumer_finalized_queued_event IS NOT NULL)::INTEGER AS finalized,\n  COUNT(*) FILTER (WHERE q.consumer_dead_lettered_queued_event IS NOT NULL\n    AND q.consumer_handled_queued_event IS NULL)::INTEGER AS dead_lettered,\n  COUNT(*) FILTER (WHERE q.consumer_handled_queued_event IS NOT NULL)::INTEGER AS handled,\n  COUNT(*)::INTEGER AS rows\nFROM\n  consumer_queues AS q\nWHERE\n  q.consumer_group_name = $1;", [GROUP])).rows[0];
  const items = (warmup + rounds) * names.length * operations;
  const expected = { finalized: HISTORY + items, dead_lettered: items, handled: HISTORY + items, rows: 2 * HISTORY + 3 * items };
  if (JSON.stringify(report.facts) !== JSON.stringify(expected)) throw new Error(`handled-index-cost: the queue has ${JSON.stringify(report.facts)}, expected ${JSON.stringify(expected)}`);
  for (const ending of ENDINGS)
  {
    report.endings[ending] = { ...judgeEnding(ending, { times: raw.item[ending], throttledUs: raw.throttledUs[ending] }),
      parts: Object.fromEntries(PARTS.slice(1).map(part => [part, Object.fromEntries(names.map(name => [name, median(raw[part][ending][name])]))])),
      wal_bytes: Object.fromEntries(names.map(name => [name, median(raw.wal[ending][name])])) };
    const { valid, problems, designs } = report.endings[ending];
    console.error(`handled-index-cost ${ending}: ${valid ? 'valid' : `NOT VALID (${problems.join('; ')})`}, ${JSON.stringify(Object.fromEntries(Object.entries(designs).map(([name, facts]) => [name, [Number(facts.median_us.toFixed(0)), Number(facts.over_without_median.toFixed(4)), facts.fit ?? '-']])))}`);
  }
  await client.query("DROP PROCEDURE qa_micro_handled;");
  for (const table of ['log', 'consumer_queues']) await client.query(`ALTER TABLE ${table} RESET (autovacuum_enabled);`);
  await client.query("RESET synchronous_commit;");
  for (const jobid of jobs) await client.query("SELECT\n  cron.alter_job ($1, active => TRUE);", [jobid]);
  await client.query("SELECT\n  cron.alter_job (j.jobid, active => TRUE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
  await client.query("RESET statement_timeout;");
  report.seconds = (performance.now() - begin) / 1000;
  return { report, raw };
}
