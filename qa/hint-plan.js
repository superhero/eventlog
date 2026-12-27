import assert from 'node:assert/strict';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { resolve } from 'node:path';
import { sqlFiles } from './format.js';
import { serverLog } from './server-log.js';
import { pauseWatcher } from './watcher.js';

// The open questions of RFC 0040, each with a run against the lineage in a disposable database that
// preloads pg_hint_plan (make check-hint-plan). It measures no time. An assertion holds each answer
// that the RFC records, so another version of the extension shows here what it changes. The plans
// come from auto_explain, as the server runs them, not from a copy of a query.
const [image, version] = process.argv.slice(2);
const ONGOING = 'consumer_queue_read_ongoing(text,text,numeric,integer)';
const FILTERS = 'consumer_queue_list_filters(boolean,boolean,boolean,text,text)';
const ROOTS = 'aggregate_read_roots(text,text,boolean,integer)';
const CRASHES = ['1.8.0'];

const start = command =>
{
  const container = new PostgreSqlContainer(image)
    .withResourcesQuota({ memory: 1, cpu: 2 })
    .withLabels({ 'eventlog.qa.run': process.env.QA_RUN_ID || 'ci' })
    .withDatabase('eventlog').withUsername('eventlog_admin').withPassword('qa-only')
    .withStartupTimeout(120_000)
    .withCopyDirectoriesToContainer([{ source: resolve('build/init'), target: '/qa/init' }]);
  return (command ? container.withCommand(command) : container).start();
};

// A session. auto_explain comes with the login, because only a superuser can load it. `plans()`
// gives the plans of the statements since the last call, also of the nested ones.
async function session(container, user = 'eventlog_admin')
{
  const uri = new URL(container.getConnectionUri());
  uri.username = user;
  const client = new pg.Client({ connectionString: uri.href, connectionTimeoutMillis: 10_000, statement_timeout: 60_000 });
  client.on('error', () => undefined);
  let notices = [];
  client.on('notice', notice => notices.push(notice));
  await client.connect();
  const take = () =>
  {
    const taken = notices;
    notices = [];
    return taken;
  };
  const plans = () => take().filter(notice => /^duration: .* plan:/u.test(notice.message)).map(notice => JSON.parse(notice.message.slice(notice.message.indexOf('{'))));
  return { client, take, plans, run: (text, values) => client.query(text, values) };
}

const nodes = plan => [plan, ...(plan.Plans ?? []).flatMap(nodes)];
// The scans of a relation alias, as "Seq Scan" or "Index Scan consumer_queues_pkey".
const scans = (plans, alias) => plans.flatMap(({ Plan }) => nodes(Plan)).filter(node => node.Alias === alias && / Scan$/u.test(node['Node Type'])).map(node => [node['Node Type'].replace('Index Only Scan', 'Index Scan'), node['Index Name']].filter(Boolean).join(' '));
const sorts = plans => plans.flatMap(({ Plan }) => nodes(Plan)).filter(node => /Sort$/u.test(node['Node Type'])).length;

// Changes the text of a routine of the lineage in place, as a new lineage event does.
async function edit(client, routine, changes)
{
  let { definition } = (await client.query("SELECT\n  pg_catalog.pg_get_functiondef($1::REGPROCEDURE) AS definition;", [routine])).rows[0];
  for (const [from, to] of changes)
  {
    if (definition.split(from).length !== 2) throw new Error(`${routine} changed: update qa/hint-plan.js (${from.trim()})`);
    definition = definition.replace(from, () => to);
  }
  await client.query(definition);
}

const answer = (question, text) => console.log(`${question}: ${text}`);

// The quiet aggregate has half of the history and 10 unfinished rows. The nine busy ones have the
// other rows. The planner then selects the time index for an equality on the quiet one (RFC 0033).
async function seed(client)
{
  await client.query("SET session_replication_role = REPLICA;");
  await client.query("INSERT INTO log (aggregate, root, event, version, event_body)\nSELECT\n  CASE WHEN n % 2 = 1 THEN\n    'busy-' || (n / 2 % 9)\n  ELSE\n    'quiet'\n  END,\n  'root ' || n % 5000,\n  'created',\n  '1.0',\n  '{}'::JSONB\nFROM\n  pg_catalog.generate_series(1, 100000) AS n;");
  await client.query(`INSERT INTO consumer_queues (consumer_group_name, event_id, aggregate, consumer_id, consumer_assigned_queued_event, consumer_confirmed_queued_event, consumer_finalized_queued_event)
SELECT
  'g-' || s.aggregate,
  s.event_id,
  s.aggregate,
  1,
  pg_catalog.now() - INTERVAL '1 day' + s.event_id * INTERVAL '1 ms',
  pg_catalog.now() - INTERVAL '1 day' + s.event_id * INTERVAL '1 ms',
  CASE WHEN s.n <= CASE WHEN s.aggregate = 'quiet' THEN
    49990
  ELSE
    4400
  END THEN
    pg_catalog.now()
  END
FROM
(
  SELECT
    l.event_id,
    l.aggregate,
    pg_catalog.row_number() OVER (PARTITION BY l.aggregate ORDER BY l.event_id) AS n
  FROM
    log AS l
  WHERE
    l.event = 'created'
) AS s
ORDER BY
  s.event_id;`);
  await client.query("RESET session_replication_role;");
  for (const event of ['created', 'once']) await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', pg_catalog.jsonb_build_object('aggregate', 'quiet', 'event', $1::TEXT, 'idempotent', $1::TEXT = 'once', 'schema', '{\"type\":\"object\"}'::JSONB));", [event]);
  await client.query("SET session_replication_role = REPLICA;");
  await client.query("INSERT INTO aggregates (aggregate, root, event_id)\nSELECT\n  l.aggregate,\n  l.root,\n  l.event_id\nFROM\n  log AS l\nWHERE\n  l.aggregate = 'quiet';");
  await client.query("RESET session_replication_role;");
  await client.query("CALL log_insert ('system consumer coordination', 'g-live', 'consumer group subscription registered', '1.0', '{\"consumer_group_name\":\"g-live\",\"aggregate\":\"quiet\",\"event\":\"created\",\"version\":\"1.0\"}'::JSONB);");
  for (const table of ['log', 'consumer_queues', 'aggregates']) await client.query(`VACUUM ANALYZE ${table};`);
}

const LIST = "SELECT\n  *\nFROM\n  consumer_queue_read_ongoing (aggregate_filter => 'quiet');";
const ROOT_PAGE = "SELECT\n  *\nFROM\n  aggregate_read_roots ('quiet');";
const APPEND = "CALL log_insert_with_retry ('quiet', 'root 0', 'once', '1.0', '{}'::JSONB, NULL);";
const PLAIN = [[' SET enable_sort TO \'off\'\n', ''], [' SET enable_incremental_sort TO \'off\'\n', '']];
const TIME = 'Index Scan consumer_queues_ongoing', FILTER = 'Index Scan consumer_queues_ongoing_aggregate';
const hint = text => [["'SELECT q.event_id", `'SELECT /*+ ${text} */ q.event_id`]];

async function questions(container)
{
  const admin = await session(container);
  const { client } = admin;
  for (const file of sqlFiles('build/init').map(path => path.slice('build/init/'.length)))
  {
    const result = await container.exec(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'eventlog_admin', '-d', 'eventlog', '-f', `/qa/init/${file}`]);
    if (result.exitCode) throw new Error(`build/init/${file}: the setup failed with pg_hint_plan\n${result.output}`);
  }
  await pauseWatcher(client);
  await client.query("UPDATE\n  cron.job\nSET\n  active = FALSE;");
  await seed(client);
  await client.query("CREATE EXTENSION pg_hint_plan;");
  const installed = (await client.query("SELECT\n  extversion\nFROM\n  pg_extension\nWHERE\n  extname = 'pg_hint_plan';")).rows[0].extversion;
  assert.equal(installed, version, 'the image has the version of HINT_PLAN_VERSION');
  await client.query("CREATE ROLE qa_reader LOGIN PASSWORD 'qa-only' IN ROLE reader_consumer_queue,\nreader_aggregate;");
  await client.query("CREATE ROLE qa_writer LOGIN PASSWORD 'qa-only' IN ROLE writer_log,\npublisher_log;");
  for (const role of ['eventlog_admin', 'qa_reader', 'qa_writer']) for (const [name, value] of Object.entries({ 'session_preload_libraries': 'auto_explain', 'auto_explain.log_min_duration': '0', 'auto_explain.log_nested_statements': 'on', 'auto_explain.log_level': 'notice', 'auto_explain.log_format': 'json', 'auto_explain.log_analyze': 'on', 'auto_explain.log_buffers': 'on', 'auto_explain.log_timing': 'off' })) await client.query(`ALTER ROLE ${role} SET ${name} = '${value}';`);
  await client.end();

  // Runs a step in a new session of the administrator, and rolls its changes back.
  const rolledBack = async step =>
  {
    const own = await session(container);
    try
    {
      await own.run('BEGIN;');
      return await step(own);
    }
    finally
    {
      await own.client.end();
    }
  };
  const listPlans = async own =>
  {
    own.take();
    await own.run(LIST);
    return own.plans();
  };

  await rolledBack(async own =>
  {
    await edit(own.client, ONGOING, hint('IndexScan(q consumer_queues_ongoing)'));
    assert.deepEqual(scans(await listPlans(own), 'q'), [TIME]);
    answer('1a', `a hint in the text of a dynamic EXECUTE applies: the list reads ${TIME}, not ${FILTER}`);
  });
  await rolledBack(async own =>
  {
    await own.run("CALL consumers_register_with_retry ('g-live', NULL);");
    const { event_id: queued } = (await own.run("CALL log_insert_and_queue_with_retry ('quiet', 'live', 'created', '1.0', '{}'::JSONB, NULL);")).rows[0];
    await edit(own.client, 'on_event_progressed()', [['SELECT\n    q.ctid,', 'SELECT /*+ SeqScan(q) */\n    q.ctid,']]);
    own.take();
    await own.run("CALL consumers_confirm_with_retry ('g-live', $1, NULL);", [queued]);
    const hinted = own.plans().filter(plan => plan['Query Text'].includes('SeqScan(q)'));
    assert.deepEqual(scans(hinted, 'q'), ['Seq Scan']);
    answer('1b', 'a hint in a static statement of a trigger function applies: on_event_progressed reads the queue with Seq Scan, against its own SET enable_seqscan = off');
  });
  await rolledBack(async own =>
  {
    const body = "q.event_id INTO found FROM consumer_queues AS q WHERE q.consumer_group_name = 'g-quiet' AND q.event_id = 300";
    for (const [name, text] of [['before', `/*+ SeqScan(q) */ SELECT ${body}`], ['after', `SELECT /*+ SeqScan(q) */ ${body}`]]) await own.run(`CREATE FUNCTION pg_temp.qa_${name} ()\n  RETURNS NUMERIC\n  LANGUAGE plpgsql\n  AS $$\nDECLARE\n  found NUMERIC;\nBEGIN\n  ${text};\n  RETURN found;\nEND;\n$$;`);
    own.take();
    await own.run('SELECT\n  pg_temp.qa_before ();');
    const before = scans(own.plans(), 'q');
    await own.run('SELECT\n  pg_temp.qa_after ();');
    assert.deepEqual([before, scans(own.plans(), 'q')], [['Index Scan consumer_queues_pkey'], ['Seq Scan']]);
    answer('1c', 'PL/pgSQL removes a comment before the first word of a static statement: the hint must come after SELECT');
  });

  const explain = async (own, text) => (await own.run(`EXPLAIN (COSTS OFF) ${text}`)).rows.map(row => row['QUERY PLAN']).join('\n');
  const equality = "SELECT /*+ IndexScan(q consumer_queues_ongoing_aggregate) */ q.event_id FROM consumer_queues AS q WHERE q.consumer_confirmed_queued_event IS NOT NULL AND q.consumer_finalized_queued_event IS NULL AND q.consumer_dead_lettered_queued_event IS NULL AND q.aggregate = 'quiet' ORDER BY q.consumer_assigned_queued_event, q.event_id LIMIT 100;";
  for (const [change, statement, index] of [['renamed', 'ALTER INDEX consumer_queues_ongoing_aggregate RENAME TO qa_renamed;', 'qa_renamed'], ['dropped', 'DROP INDEX consumer_queues_ongoing_aggregate;', 'consumer_queues_ongoing']]) await rolledBack(async own =>
  {
    await own.run(statement);
    await own.run('SET LOCAL client_min_messages = debug1;');
    own.take();
    const plan = await explain(own, equality);
    const silent = own.take().filter(notice => notice.message.includes('hint'));
    await own.run('SET LOCAL pg_hint_plan.debug_print = ON;');
    await explain(own, equality);
    const shown = own.take().map(notice => notice.message).join('\n');
    assert.ok(plan.includes(`using ${index} on`), plan);
    assert.deepEqual(silent, []);
    assert.match(shown, /not used hint:\nIndexScan\(q consumer_queues_ongoing_aggregate\)/u);
    answer('3', `a ${change} index: no message by default. The planner selects freely (${index}). pg_hint_plan.debug_print = on gives "not used hint"`);
  });

  await rolledBack(async own =>
  {
    await own.run("SET LOCAL auto_explain.log_min_duration = -1;");
    await own.run("SELECT\n  pg_stat_statements_reset ();");
    await own.run(LIST);
    const { queryid } = (await own.run("SELECT\n  s.queryid::TEXT AS queryid\nFROM\n  pg_stat_statements AS s\nWHERE\n  s.query LIKE 'SELECT q.event_id, q.aggregate, q.consumer_group_name%';")).rows[0];
    await own.run("INSERT INTO hint_plan.hints (query_id, application_name, hints)\nVALUES ($1, '', 'IndexScan(q consumer_queues_ongoing)');", [queryid]);
    await own.run("SET LOCAL auto_explain.log_min_duration = 0;");
    const off = scans(await listPlans(own), 'q');
    await own.run("SET LOCAL ROLE qa_reader;");
    await own.run("SET LOCAL pg_hint_plan.enable_hint_table = ON;");
    const on = scans(await listPlans(own), 'q');
    assert.deepEqual([off, on], [[FILTER], [TIME]]);
    await own.run("SAVEPOINT refused;");
    await assert.rejects(own.run("INSERT INTO hint_plan.hints (query_id, application_name, hints)\nVALUES (1, '', 'SeqScan(q)');"), { code: '42501' });
    await own.run("ROLLBACK TO refused;");
    await own.run("RESET ROLE;");
    // A structure event runs its definition as the role that appends it, and the lineage is owner_log.
    await own.run("SET LOCAL ROLE owner_log;");
    await assert.rejects(own.run("INSERT INTO log (aggregate, root, event, version, event_body)\n  VALUES ('system derived behavior', 'qa_hint', 'function created', '1.0', pg_catalog.jsonb_build_object('name', 'qa_hint', 'definition', $1::TEXT));", ["INSERT INTO hint_plan.hints (query_id, application_name, hints) VALUES (1, '', 'SeqScan(q)');"]), /permission denied for table hints/u);
    answer('4a', 'a row of the hint table changes a list with no event in the log. A reader turns the table on for its session. Only the extension owner writes it: a reader and owner_log get 42501, so a structure event cannot fill it');
  });
  await rolledBack(async own =>
  {
    const identifier = async () =>
    {
      await own.run("CREATE FUNCTION qa_same (name TEXT)\n  RETURNS TEXT\n  LANGUAGE sql\n  IMMUTABLE\n  AS $$\n  SELECT\n    pg_catalog.lower(name) || '';\n$$;");
      const plan = (await own.run("EXPLAIN (VERBOSE, COSTS OFF) SELECT q.event_id FROM consumer_queues AS q WHERE qa_same (q.aggregate) = 'x';")).rows.map(row => row['QUERY PLAN']).join('\n');
      await own.run("DROP FUNCTION qa_same (TEXT);");
      return plan.match(/Query Identifier: (\S+)/u)[1];
    };
    assert.notEqual(await identifier(), await identifier());
    answer('4b', 'the hint table finds a statement by its query ID, and the ID contains the OIDs of the functions: the same function made again gives another ID. So a row does not fit a replay in another database');
  });

  const cases = { aggregate: ["aggregate_filter => 'quiet'", 'consumer_queues_ongoing_aggregate'], group: ["group_filter => 'g-quiet'", 'consumer_queues_ongoing_group'], 'aggregate and group': ["aggregate_filter => 'quiet', group_filter => 'g-quiet'", 'consumer_queues_ongoing_aggregate_group'], 'group and consumer': ["group_filter => 'g-quiet', consumer_filter => 1", 'consumer_queues_ongoing_consumer'] };
  for (const [name, [filter, index]] of Object.entries(cases))
  {
    const read = change => rolledBack(async own =>
    {
      await change(own.client);
      await own.run(`SELECT\n  *\nFROM\n  consumer_queue_read_ongoing (${filter});`);
      own.take();
      await own.run(`SELECT\n  *\nFROM\n  consumer_queue_read_ongoing (${filter});`);
      const plans = own.plans().filter(plan => plan['Query Text'].startsWith('SELECT') && plan['Query Text'].includes('LIMIT $4'));
      assert.equal(plans.length, 1);
      const list = plans[0].Plan;
      return { index: scans(plans, 'q').join(), sorts: sorts(plans), buffers: list['Shared Hit Blocks'] + list['Shared Read Blocks'] };
    });
    // The plain query: equalities, the order of the list, and sorting on.
    const equalities = client => edit(client, FILTERS, [["' AND q.aggregate = $1 AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2'", "' AND q.aggregate = $1 AND q.consumer_group_name = $2'"], ["' AND q.consumer_group_name = $2 AND q.consumer_id >= $3 AND q.consumer_id <= $3'", "' AND q.consumer_group_name = $2 AND q.consumer_id = $3'"], ["' AND q.aggregate >= $1 AND q.aggregate <= $1'", "' AND q.aggregate = $1'"], ["filters := ' AND q.consumer_group_name >= $2 AND q.consumer_group_name <= $2'", "filters := ' AND q.consumer_group_name = $2'"], ["ordering := 'q.aggregate, ' || ordering;", ''], ["ordering := 'q.consumer_id, ' || ordering;", '']]);
    const shape = await read(async () => undefined);
    const plain = await read(async client =>
    {
      await equalities(client);
      await edit(client, ONGOING, PLAIN);
    });
    const hinted = await read(async client =>
    {
      await equalities(client);
      await edit(client, ONGOING, [...PLAIN, ...hint(`IndexScan(q ${index})`)]);
    });
    const both = await read(client => edit(client, ONGOING, hint(`IndexScan(q ${index})`)));
    assert.ok(shape.buffers > 0 && plain.buffers > shape.buffers, JSON.stringify({ shape, plain }));
    for (const design of [shape, hinted, both]) assert.deepEqual(design, { index: `Index Scan ${index}`, sorts: 0, buffers: shape.buffers });
    answer('5', `${name}: query shape ${shape.buffers} buffers, plain query ${plain.buffers} (${plain.index}, ${plain.sorts} sorts), plain query with a hint ${hinted.buffers}, both ${both.buffers}`);
  }

  // A client can change what a routine of the lineage runs, with a comment on its own statement.
  const reader = await session(container, 'qa_reader');
  const roots = async (own, before = '') =>
  {
    await own.run(before + ROOT_PAGE);
    return [...new Set(scans(own.plans(), 'a'))].map(scan => scan.replace(/ .*_pkey$/u, ' Scan pkey'));
  };
  await roots(reader);
  assert.deepEqual(await roots(reader), ['Index Scan pkey']);
  assert.deepEqual(await roots(reader, '/*+ SeqScan(a) */ '), ['Seq Scan']);
  await reader.client.end();
  const writer = await session(container, 'qa_writer');
  const append = async () =>
  {
    await writer.run(APPEND);
    return [...new Set(scans(writer.plans(), 'l').concat(scans(writer.plans(), 'a')))].map(scan => scan.replace(/ Scan .*/u, ' Scan'));
  };
  await append();
  assert.ok(!(await append()).includes('Seq Scan'));
  await writer.run('/*+ SeqScan(a) SeqScan(l) */ SELECT\n  1;');
  writer.take();
  assert.ok((await append()).includes('Seq Scan'));
  await writer.client.end();
  answer('6a', 'with the extension only loaded, a hint comment of a client changes the plans inside SECURITY DEFINER routines: /*+ SeqScan(a) */ before SELECT ... aggregate_read_roots, and a hinted SELECT before an idempotent append, give Seq Scan. The hint of the client stays for each statement that the routine plans again');

  const configured = async (setting, before) =>
  {
    const admins = await session(container);
    if (setting) await admins.run(`ALTER FUNCTION ${ROOTS} SET pg_hint_plan.enable_hint = ${setting};`);
    const own = await session(container, 'qa_reader');
    await roots(own);
    const seen = await roots(own, before);
    await own.client.end();
    if (setting) await admins.run(`ALTER FUNCTION ${ROOTS} RESET pg_hint_plan.enable_hint;`);
    await admins.client.end();
    return seen;
  };
  assert.deepEqual([await configured('OFF', '/*+ SeqScan(a) */ '), await configured('ON', '/*+ SeqScan(a) */ ')], [['Index Scan pkey'], ['Seq Scan']]);
  answer('6b', 'a routine with SET pg_hint_plan.enable_hint = off stops the hint of the client, and its own hints too. With = on, the hint of the client still applies');

  // A hint of the lineage, and a session that turns the hints off.
  const admins = await session(container);
  await edit(admins.client, ONGOING, hint('IndexScan(q consumer_queues_ongoing)'));
  const session6 = async (...settings) =>
  {
    const own = await session(container, 'qa_reader');
    try
    {
      for (const setting of settings) await own.run(setting);
      return await listPlans(own).then(plans => scans(plans, 'q').join(), error => error.message.split('\n')[0]);
    }
    finally
    {
      await own.client.end();
    }
  };
  const off = await session6('SET pg_hint_plan.enable_hint = OFF;');
  await admins.run(`ALTER FUNCTION ${ONGOING} SET pg_hint_plan.enable_hint = ON;`);
  const pinned = await session6('SET pg_hint_plan.enable_hint = OFF;');
  const failed = await session6('SET pg_hint_plan.debug_print = ON;', 'SET pg_hint_plan.message_level = error;');
  assert.deepEqual([off, pinned], [FILTER, TIME]);
  assert.match(failed, /IndexScan\(q\)|pg_hint_plan/u);
  answer('6c', `a session with enable_hint = off removes the hint of a SECURITY DEFINER list. SET pg_hint_plan.enable_hint = on on the function keeps it. But debug_print = on with message_level = error in the session makes the hinted list fail ("${failed}")`);
  await edit(admins.client, ONGOING, [['/*+ IndexScan(q consumer_queues_ongoing) */ ', '']]);
  await admins.run(`ALTER FUNCTION ${ONGOING} RESET pg_hint_plan.enable_hint;`);

  await rolledBack(async own =>
  {
    await own.run("CREATE FUNCTION pg_temp.qa_pair (group_name TEXT)\n  RETURNS VOID\n  LANGUAGE plpgsql\n  SET plan_cache_mode = force_custom_plan\n  AS $$\nDECLARE\n  found NUMERIC;\nBEGIN\n  SELECT /*+ SeqScan(q) */ q.event_id INTO found FROM consumer_queues AS q WHERE q.consumer_group_name = group_name AND q.event_id = 300;\n  SELECT q.event_id INTO found FROM consumer_queues AS q WHERE q.consumer_group_name = group_name AND q.event_id = 302;\nEND;\n$$;");
    await own.run("SELECT\n  pg_temp.qa_pair ('g-quiet');");
    const first = scans(own.plans(), 'q');
    await own.run("SELECT\n  pg_temp.qa_pair ('g-quiet');");
    assert.deepEqual([first, scans(own.plans(), 'q')], [['Seq Scan', 'Index Scan consumer_queues_pkey'], ['Seq Scan', 'Seq Scan']]);
    answer('6d', 'the hint of one statement of a routine applies to the next statement with the same alias, from the second call on. That statement has no hint');
  });

  await rolledBack(async own =>
  {
    await own.run("SET LOCAL auto_explain.log_min_duration = -1;");
    await own.run("DO $$\nBEGIN\n  FOR n IN 1..300 LOOP\n    EXECUTE pg_catalog.format('CREATE TABLE aggregate_partitions.%I PARTITION OF aggregates FOR VALUES IN (%L)', 'qa_hint_' || n, 'qa-hint-' || n);\n  END LOOP;\nEND;\n$$;");
    const statement = "a.event_id FROM aggregates AS a WHERE a.aggregate = $1 ORDER BY a.event_id LIMIT 1;";
    await own.run(`PREPARE qa_plain (TEXT) AS SELECT ${statement}`);
    await own.run(`PREPARE qa_hinted (TEXT) AS SELECT /*+ IndexOnlyScan(a) Set(plan_cache_mode force_custom_plan) */ ${statement}`);
    const held = {};
    for (const mode of ['force_custom_plan', 'auto', 'force_generic_plan']) for (const name of ['qa_plain', 'qa_hinted'])
    {
      // The creator of the partitions holds other lock modes on them, so only the read locks count.
      await own.run('SAVEPOINT counted;');
      await own.run(`SET LOCAL plan_cache_mode = ${mode};`);
      for (let n = 0; n < 6; n++) await own.run(`EXECUTE ${name} ('quiet');`);
      held[`${name} ${mode}`] = (await own.run("SELECT\n  pg_catalog.count(*)::INTEGER AS held\nFROM\n  pg_catalog.pg_locks AS k\n  JOIN pg_catalog.pg_class AS c ON c.oid = k.relation\nWHERE\n  k.pid = pg_catalog.pg_backend_pid()\n  AND k.mode = 'AccessShareLock'\n  AND c.relnamespace = 'aggregate_partitions'::REGNAMESPACE;")).rows[0].held;
      await own.run('ROLLBACK TO counted;');
    }
    for (const mode of ['auto', 'force_generic_plan']) assert.ok(held[`qa_hinted ${mode}`] >= 300, JSON.stringify(held));
    assert.ok(held['qa_hinted force_custom_plan'] <= 8);
    answer('7a', `a hint does not remove the partition locks of a generic plan, also with Set(plan_cache_mode force_custom_plan). Locks with 300 other aggregates: ${JSON.stringify(held)}`);
  });
  await rolledBack(async own =>
  {
    await own.run("SET LOCAL auto_explain.log_min_duration = -1;");
    await own.run("CREATE TEMPORARY TABLE qa_empty (LIKE consumer_queues INCLUDING INDEXES);");
    await own.run("ANALYZE qa_empty;");
    await own.run("SET LOCAL plan_cache_mode = force_generic_plan;");
    const text = "q.event_id FROM qa_empty AS q WHERE q.consumer_group_name = $1 AND q.event_id = $2;";
    await own.run(`PREPARE qa_plain (TEXT, NUMERIC) AS SELECT ${text}`);
    await own.run(`PREPARE qa_hinted (TEXT, NUMERIC) AS SELECT /*+ IndexScan(q qa_empty_pkey) */ ${text}`);
    const shown = [await explain(own, "EXECUTE qa_plain ('g', 1);"), await explain(own, "EXECUTE qa_hinted ('g', 1);")];
    assert.match(shown[0], /^Seq Scan/u);
    assert.match(shown[1], /^Index Scan using qa_empty_pkey/u);
    answer('7b', 'a hint fixes the shape of a generic plan: on a table that was analyzed while empty, the generic plan reads the key, not the whole table (RFC 0073)');
  });
  await admins.client.end();
}

// The last question, because it can stop the server.
async function crash(container)
{
  const own = await session(container, 'qa_reader');
  await own.run('SET pg_hint_plan.debug_print = ON;');
  await own.run('SET pg_hint_plan.message_level = error;');
  await assert.rejects(own.run('/*+ SeqScan(c) */ SELECT\n  pg_catalog.count(*)\nFROM\n  pg_catalog.pg_class AS c;'), /pg_hint_plan/u);
  // The next statements use the hint state of the failed one, which is free memory. When the
  // process stops depends on what the memory holds, so each statement is a chance.
  let lost = null;
  for (let n = 0; n < 50 && !lost; n++) await own.run('SELECT\n  pg_catalog.count(*)\nFROM\n  pg_catalog.pg_class AS c\n  JOIN pg_catalog.pg_index AS i ON i.indrelid = c.oid;').catch(error =>
  {
    lost = error;
  });
  await own.client.end().catch(() => undefined);
  const stopped = Boolean(lost && /signal 11/u.test(await serverLog(container, /signal/)));
  if (lost && !stopped) throw lost;
  assert.equal(stopped, CRASHES.includes(version), `version ${version}: the answer 6e of RFC 0040`);
  answer('6e', stopped ? `in ${version}, a login with no rights stops the server with two settings and one hinted SELECT (signal 11, then recovery). Upstream issue 240, fixed in 1.8.1` : `in ${version}, the two settings and a hinted SELECT do not stop the server`);
}

async function withoutPreload()
{
  const container = await start(['postgres', '-c', 'shared_preload_libraries=pg_stat_statements,pg_cron']);
  try
  {
    const own = await session(container);
    const statement = "EXPLAIN (COSTS OFF) SELECT /*+ SeqScan(c) */ c.relname FROM pg_catalog.pg_class AS c WHERE c.oid = 1;";
    const plan = async () => (await own.run(statement)).rows[0]['QUERY PLAN'];
    const before = await plan();
    await own.run("CREATE ROLE qa_main LOGIN CREATEROLE CREATEDB PASSWORD 'qa-only';");
    await own.run("GRANT pg_monitor TO qa_main;");
    const other = await session(container, 'qa_main');
    await assert.rejects(other.run("LOAD 'pg_hint_plan';"), { code: '42501' });
    await assert.rejects(other.run("ALTER ROLE qa_main SET session_preload_libraries = 'pg_hint_plan';"), { code: '42501' });
    await other.client.end();
    await own.run("LOAD 'pg_hint_plan';");
    const after = await plan();
    assert.match(before, /^Index/u);
    assert.match(after, /^Seq Scan/u);
    answer('2', 'LOAD is enough for the session of a superuser, and CREATE EXTENSION is not necessary for a hint comment. A login that is not a superuser gets 42501 for LOAD and for session_preload_libraries. So the clients, the jobs and the entry points need shared_preload_libraries');
    await own.client.end();
  }
  finally
  {
    await container.stop();
  }
}

console.log(`pg_hint_plan ${version} against the lineage (disposable containers, no time is measured)`);
await withoutPreload();
const container = await start();
try
{
  await questions(container);
  await crash(container);
  console.log('Hint plan check passed: each answer of RFC 0040 holds');
}
finally
{
  await container.stop();
}
