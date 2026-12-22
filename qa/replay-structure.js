import assert from 'node:assert/strict';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { resolve } from 'node:path';
import { sqlFiles } from './format.js';
import { postgresImage } from './environment.js';

// The structure and the contracts are projected from events (ADR B04). A second database
// gets only the kernel, then the stored structure and contract events in event_id order
// (ADR B02). Both databases must then have the same structure and the same contracts.
// Roles and other cluster objects are created by the kernel, so the replay needs its own
// container.
// The structure events reference the connection that appended them, so its event is replayed too.
// The settings are replayed too: the projection of a setting of the kind SCHEDULE changes its
// pg_cron job, and the jobs of the replay must match the source (RFC 0058).
const replayed = ['system contract', 'system derived behavior', 'system connection', 'system setting'];
const bootstrap = ['9-init.sql', '9-lineage.sql'];

// Objects that extensions own are left out: QA adds pgtap and plpgsql_check to the source.
// The contract events create the partitions of the projection aggregates in their own schema
// (RFC 0055), so the replay must create the same partitions there.
const snapshot = `WITH owned AS
(
  SELECT
    objid
  FROM
    pg_catalog.pg_depend
  WHERE
    deptype = 'e'
),
spaces AS
(
  SELECT
    oid
  FROM
    pg_catalog.pg_namespace
  WHERE
    nspname IN ('public', 'contract_validator_functions', 'aggregate_partitions')
)
SELECT
  'relation ' || c.relname || ' ' || c.relkind::TEXT || ' ' || COALESCE(c.relacl::TEXT, '') AS item
FROM
  pg_catalog.pg_class AS c
WHERE
  c.relnamespace IN (SELECT oid FROM spaces)
  AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
  AND c.oid NOT IN (SELECT objid FROM owned)
UNION ALL
SELECT
  'column ' || c.relname || '.' || a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull || ' ' || COALESCE(pg_catalog.pg_get_expr(d.adbin, d.adrelid), '')
FROM
  pg_catalog.pg_attribute AS a
  JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
  LEFT JOIN pg_catalog.pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE
  c.relnamespace IN (SELECT oid FROM spaces)
  AND c.relkind IN ('r', 'p')
  AND c.oid NOT IN (SELECT objid FROM owned)
  AND a.attnum > 0
  AND NOT a.attisdropped
UNION ALL
SELECT
  'constraint ' || r.conrelid::REGCLASS::TEXT || ' ' || r.conname || ' ' || pg_catalog.pg_get_constraintdef(r.oid)
FROM
  pg_catalog.pg_constraint AS r
WHERE
  r.connamespace IN (SELECT oid FROM spaces)
  AND r.conrelid <> 0
UNION ALL
SELECT
  'index ' || pg_catalog.pg_get_indexdef(i.indexrelid)
FROM
  pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
WHERE
  c.relnamespace IN (SELECT oid FROM spaces)
  AND i.indrelid NOT IN (SELECT objid FROM owned)
UNION ALL
SELECT
  'trigger ' || pg_catalog.pg_get_triggerdef(t.oid)
FROM
  pg_catalog.pg_trigger AS t
  JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
WHERE
  c.relnamespace IN (SELECT oid FROM spaces)
  AND NOT t.tgisinternal
UNION ALL
SELECT
  'routine ' || p.oid::REGPROCEDURE::TEXT || ' ' || COALESCE(p.proacl::TEXT, '') || ' ' || COALESCE(p.proconfig::TEXT, '') || ' ' || pg_catalog.md5(pg_catalog.pg_get_functiondef(p.oid))
FROM
  pg_catalog.pg_proc AS p
WHERE
  p.pronamespace IN (SELECT oid FROM spaces)
  AND p.prokind IN ('f', 'p')
  AND p.oid NOT IN (SELECT objid FROM owned)
UNION ALL
SELECT
  'contract ' || s.aggregate || '/' || s.event || '/' || s.version || ' ' || s.format || ' ' || s.schema::TEXT
FROM
  contract AS s
ORDER BY
  1;`;

// Jobs are structure events (ADR A12). pg_cron keeps them in cron.job of the one database
// that cron.database_name names. Both containers use the image setting, 'eventlog', so each
// database holds its own jobs and the two tables can be compared directly. The database
// is compared as "this database", so the check stays correct if the names differ. The
// usernames match, because both databases append the lineage as owner_log (RFC 0049). The index builder makes
// 'index build ...' jobs while it works; they are runtime state, not structure. The
// integration run pauses the connection watcher (qa/integration.js), so its state is runtime
// state too, and it counts as active.
const jobs = `SELECT
  'job ' || j.jobname || ' ' || j.schedule || ' ' || j.command || ' ' || j.username || ' ' || (j.active OR j.jobname = 'connection watcher')::TEXT || ' ' || CASE WHEN j.database = pg_catalog.current_database() THEN 'this database' ELSE 'database ' || j.database END AS item
FROM
  cron.job AS j
WHERE
  j.jobname NOT LIKE 'index build %'
ORDER BY
  1;`;

export async function validateStructureReplay(source)
{
  console.log('Structure replay: a kernel-only database replays the structure and contract events');
  const events = (await source.query(`SELECT
  event_id,
  aggregate,
  root,
  event,
  version,
  event_body,
  pg_session_user,
  connection_id,
  recorded_at
FROM
  log
WHERE
  aggregate = ANY ($1)
ORDER BY
  event_id;`, [replayed])).rows;
  const container = await new PostgreSqlContainer(postgresImage())
    .withResourcesQuota({ memory: 1, cpu: 0.5 })
    .withLabels({ 'eventlog.qa.run': process.env.QA_RUN_ID || 'ci' })
    .withDatabase('eventlog').withUsername('eventlog_admin').withPassword('qa-only')
    .withStartupTimeout(120_000)
    .withCopyDirectoriesToContainer([{ source: resolve('build/init'), target: '/qa/init' }])
    .start();
  const target = new pg.Client({ connectionString: container.getConnectionUri(), statement_timeout: 30_000, lock_timeout: 5000 });
  let replayer;
  try
  {
    for (const file of sqlFiles('build/init').map(path => path.slice('build/init/'.length)).filter(name => !bootstrap.includes(name)))
    {
      const result = await container.exec(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'eventlog_admin', '-d', 'eventlog', '-f', `/qa/init/${file}`]);
      if (result.exitCode) throw new Error(`build/init/${file}: kernel initialization failed\n${result.output}`);
    }
    await target.connect();
    // The owner replays the events in a session of its own, so the objects and the jobs belong to
    // the owner (RFC 0049). After SET ROLE owner_log, a trigger or a policy of an earlier event
    // could run RESET ROLE and get the rights of the setup administrator. So this QA container
    // lets the owner log in, which no client can do in a deployment.
    await target.query("ALTER ROLE owner_log PASSWORD 'qa-only' CONNECTION LIMIT -1 VALID UNTIL 'infinity';");
    const login = new URL(container.getConnectionUri());
    login.username = 'owner_log';
    replayer = new pg.Client({ connectionString: login.href, statement_timeout: 30_000, lock_timeout: 5000 });
    await replayer.connect();
    assert.equal((await replayer.query('SELECT\n  SESSION_USER AS login;')).rows[0].login, 'owner_log', 'the owner replays in its own session');
    assert.equal((await target.query('SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log;')).rows[0].count, 0, 'the kernel holds no events');
    // The first contract event references the contract that its own projection creates.
    await replayer.query('BEGIN');
    await replayer.query('SET CONSTRAINTS ALL DEFERRED');
    // sql/9-init.sql creates the validation trigger after the system contracts, which
    // are the first events. The replay creates it at the same point, from the source.
    const validation = (await source.query("SELECT\n  pg_catalog.pg_get_triggerdef(t.oid) AS definition\nFROM\n  pg_catalog.pg_trigger AS t\nWHERE\n  t.tgname = 'contract_validate'\n  AND t.tgrelid = 'log'::REGCLASS;")).rows[0].definition;
    let validating = false;
    for (const event of events)
    {
      if (!validating && event.aggregate !== 'system contract')
      {
        await replayer.query(validation);
        validating = true;
      }
      await replayer.query(`INSERT INTO log (event_id, aggregate, root, event, version, event_body, pg_session_user, recorded_at${event.connection_id ? ', connection_id' : ''})
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8${event.connection_id ? ', $9' : ''});`, [event.event_id, event.aggregate, event.root, event.event, event.version, event.event_body, event.pg_session_user, event.recorded_at, ...(event.connection_id ? [event.connection_id] : [])]);
    }
    await replayer.query('COMMIT');
    // The triggers may set a root, as for contract and connection events (RFC 0044). A replay
    // must store the same root.
    const roots = "SELECT\n  event_id,\n  root\nFROM\n  log\nWHERE\n  aggregate = ANY ($1)\nORDER BY\n  event_id;";
    assert.deepEqual((await target.query(roots, [replayed])).rows, (await source.query(roots, [replayed])).rows, 'the replay stores the same root for each event');
    const expected = (await source.query(snapshot)).rows.map(row => row.item);
    const actual = (await target.query(snapshot)).rows.map(row => row.item);
    assert.deepEqual(actual.filter(item => !expected.includes(item)), [], 'the replay creates nothing that the source does not have');
    assert.deepEqual(expected.filter(item => !actual.includes(item)), [], 'the replay creates everything that the source has');
    const expectedJobs = (await source.query(jobs)).rows.map(row => row.item);
    const actualJobs = (await target.query(jobs)).rows.map(row => row.item);
    assert.ok(expectedJobs.length > 0, 'the source has pg_cron jobs from job scheduled events');
    assert.deepEqual(actualJobs, expectedJobs, 'the replay schedules the same pg_cron jobs as the source, in the same database');
    const first = events.find(event => event.aggregate === 'system contract');
    // The replay inserts stored IDs, so the sequence of the target is still at its start. The
    // next ID goes above the highest one, so the insert below fails on the version of the contract, not on the key.
    await replayer.query("SELECT\n  pg_catalog.setval('log_event_id', (SELECT pg_catalog.max(event_id) FROM log)::BIGINT);");
    await assert.rejects(replayer.query(`INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ($1, $2, $3, $4, $5);`, [first.aggregate, first.root, first.event, first.version, first.event_body]), { code: '23505', message: /is already allocated/u }, 'a replay onto a state that records the event fails on the contract version, not on the event key');
    console.log(`Structure replay passed: ${events.length} events, ${expected.length} catalog and contract items and ${expectedJobs.length} pg_cron jobs match`);
  }
  finally
  {
    try
    {
      await replayer?.end();
      await target.end();
    }
    finally
    {
      await container.stop();
    }
  }
}
