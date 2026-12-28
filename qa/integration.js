import { ltreeVersion, pgCronVersion, postgresVersion, plv8Version } from './config.js';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Network } from 'testcontainers';
import pg from 'pg';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { sqlFiles } from './format.js';
import { postgresImage } from './environment.js';
import { serverLog } from './server-log.js';
import { validateWriteApi } from './write-api.js';
import { validateQueueAssignment } from './queue-assignment.js';
import { validateQueueNotifications } from './queue-notifications.js';
import { validateConsumerUnregister } from './consumer-unregister.js';
import { validateConnections } from './connections.js';
import { validateConnectionsClosed } from './connections-closed.js';
import { validateLifecycleAttempts } from './lifecycle-attempts.js';
import { pauseWatcher } from './watcher.js';
import { validateJobsAfterSetup } from './jobs-after-setup.js';
import { validateGroupLockOrder } from './group-lock-order.js';
import { validateDeadLetterLock, validateDeadLetterSnapshot } from './dead-letter-lock.js';
import { validatePaceSnapshot } from './pace-snapshot.js';
import { validateBackpressureLimits } from './backpressure-limits.js';
import { validatePacer } from './pacer.js';
import { validateDueDrainLive } from './due-drain-live.js';
import { validatePacerBackOff } from './pacer-back-off.js';
import { validatePacerFailingSchedule } from './pacer-failing-schedule.js';
import { validateValidatorCacheKey } from './validator-cache-key.js';
import { validateFailedHost } from './failed-host.js';
import { validateReplayOrder } from './replay-order.js';
import { validateStructureReplay } from './replay-structure.js';
import { validateConcurrentIndexes } from './concurrent-indexes.js';
import { validateTransactions } from './transactions.js';
import { validateCoordination } from './coordination.js';
import { validateValidatorCache } from './validator-cache.js';
import { validateAggregateLocks } from './aggregate-locks.js';
import { validateRestart } from './restart.js';
import { validateRoleLogins } from './role-logins.js';

// The integration probes, in run order. Some read what earlier ones left, such as the replay
// probes.
const probes = [
  ['write-api', (client, network, uri) => validateWriteApi(client, uri)],
  ['queue-assignment', (client, network, uri) => validateQueueAssignment(client, uri)],
  ['queue-notifications', (client, network, uri) => validateQueueNotifications(client, uri)],
  ['consumer-unregister', (client, network, uri) => validateConsumerUnregister(client, uri)],
  ['connections', (client, network, uri) => validateConnections(client, uri)],
  ['connections-closed', (client, network, uri) => validateConnectionsClosed(client, uri)],
  ['lifecycle-attempts', (client, network, uri) => validateLifecycleAttempts(client, uri)],
  ['group-lock-order', (client, network, uri) => validateGroupLockOrder(client, uri)],
  ['dead-letter-lock', (client, network, uri) => validateDeadLetterLock(client, uri)],
  ['dead-letter-snapshot', (client, network, uri) => validateDeadLetterSnapshot(client, uri)],
  ['pace-snapshot', (client, network, uri) => validatePaceSnapshot(client, uri)],
  ['backpressure-limits', (client, network, uri) => validateBackpressureLimits(client, uri)],
  ['pacer', (client, network, uri) => validatePacer(client, uri)],
  ['due-drain-live', (client, network, uri) => validateDueDrainLive(client, uri)],
  ['pacer-back-off', (client, network, uri, container) => validatePacerBackOff(client, uri, container)],
  ['pacer-failing-schedule', (client, network, uri, container) => validatePacerFailingSchedule(client, uri, container)],
  ['validator-cache-key', (client, network, uri) => validateValidatorCacheKey(client, uri)],
  ['failed-host', (client, network, uri) => validateFailedHost(client, network, uri)],
  ['concurrent-indexes', (client, network, uri) => validateConcurrentIndexes(client, uri)],
  ['transactions', (client, network, uri) => validateTransactions(client, uri)],
  ['coordination', (client, network, uri) => validateCoordination(client, uri)],
  ['validator-cache', (client, network, uri) => validateValidatorCache(client, uri)],
  ['role-logins', (client, network, uri) => validateRoleLogins(client, uri)],
  ['replay-order', client => validateReplayOrder(client)],
  ['replay-structure', client => validateStructureReplay(client)],
  // It adds 1,000 partitions, so it runs after the replays.
  ['aggregate-locks', (client, network, uri) => validateAggregateLocks(client, uri)],
  // The restart ends every backend, so it runs last.
  ['restart', (client, network, uri, container) => validateRestart(client, container)],
];

// Only the named probes run when `only` lists any (make check-integration ONLY=pacer). The
// database is built and the pgTAP tests run as in a full run.
export async function integration(only = [])
{
  // A wrong name fails before the container starts.
  const unknown = only.filter(name => !probes.some(([probe]) => probe === name));
  if (unknown.length) throw new Error(`Unknown probe ${unknown.join(', ')}: expected ${probes.map(([probe]) => probe).join(', ')}`);
  console.log('PostgreSQL integration checks (disposable container)');
  let network, container, client;
  try
  {
    // The failed-host probe removes a client container from this network (RFC 0028).
    network = await new Network().start();
    container = await new PostgreSqlContainer(postgresImage())
      .withResourcesQuota({ memory: 1, cpu: 0.5 })
      .withLabels({ 'eventlog.qa.run': process.env.QA_RUN_ID || 'ci' })
      .withNetwork(network).withNetworkAliases('postgres')
      .withDatabase('eventlog').withUsername('eventlog_admin').withPassword('qa-only')
      .withStartupTimeout(120_000)
      .withCopyDirectoriesToContainer([
        { source: resolve('build/init'), target: '/qa/init' },
        { source: resolve('migrations'), target: '/qa/migrations' },
        { source: resolve('tests/pgtap'), target: '/qa/tests' },
      ]).start();
    console.log(`QA container: ${container.getId()}`);
    client = new pg.Client({ connectionString: container.getConnectionUri(), statement_timeout: 30_000, lock_timeout: 5000 });
    await client.connect();
    const expected = postgresVersion;
    const actual = (await client.query("SHOW server_version;")).rows[0].server_version.split(' ')[0];
    if (actual !== expected) throw new Error(`Dockerfile:1: PostgreSQL version mismatch: expected ${expected}, got ${actual}`);
    async function psql(file, user = 'eventlog_admin')
    {
      const result = await container.exec(['env', 'PGOPTIONS=-c statement_timeout=30000 -c lock_timeout=5000', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', 'eventlog', '-f', file]);
      if (result.output) console.log(result.output.replace(/\/qa\/init\/([^\s:]+)/g, (_, name) => existsSync(`sql/${name}`) ? `sql/${name}` : `build/init/${name}`).replaceAll('/qa/migrations/', 'migrations/'));
      if (result.exitCode) throw new Error(`${file}: SQL execution failed (${result.exitCode})`);
    }
    // A stand-in for the RDS main user runs the setup: no superuser, but CREATEROLE, CREATEDB,
    // pg_monitor, and the owner of the database. Only the extensions need
    // the superuser here, as they need rds_superuser on RDS (RFC 0049). So a grant that works
    // only for a superuser fails here.
    await client.query("CREATE ROLE qa_main LOGIN CREATEROLE CREATEDB;");
    await client.query("GRANT pg_monitor TO qa_main;");
    await client.query("ALTER DATABASE eventlog OWNER TO qa_main;");
    for (const file of sqlFiles('build/init').map(path => path.slice('build/init/'.length))) await psql(`/qa/init/${file}`, file === '1-extensions.sql' ? 'eventlog_admin' : 'qa_main');
    for (const file of sqlFiles('migrations')) await psql(`/qa/migrations/${file.slice('migrations/'.length)}`);
    const installedPlv8 = (await client.query("SELECT\n  extversion\nFROM\n  pg_extension\nWHERE\n  extname = 'plv8';")).rows[0]?.extversion;
    if (installedPlv8 !== plv8Version) throw new Error(`Dockerfile:1: expected PLV8 ${plv8Version}, got ${installedPlv8}`);
    const installedLtree = (await client.query("SELECT\n  extversion\nFROM\n  pg_extension\nWHERE\n  extname = 'ltree';")).rows[0]?.extversion;
    if (installedLtree !== ltreeVersion) throw new Error(`sql/1-extensions.sql: expected ltree ${ltreeVersion}, got ${installedLtree}`);
    // pg_cron runs jobs only in this database, with background workers, and records each run,
    // which the index builder reads (ADR A12, RFC 0031). A timeout would cancel a build. The
    // index builder, the pacer and the connection watcher run for a long time, so at most 5
    // jobs run (RFC 0035, RFC 0057).
    const cron = (await client.query("SELECT\n(\n    SELECT\n      extversion\n    FROM\n      pg_extension\n    WHERE\n      extname = 'pg_cron'\n) AS version,\n  current_setting('cron.database_name') = current_database() AS here,\n  current_setting('cron.use_background_workers') AS workers,\n  current_setting('cron.log_run') AS log_run,\n  current_setting('cron.max_running_jobs') AS max_running_jobs,\n  NOT EXISTS\n  (\n    SELECT\n    FROM\n      pg_catalog.pg_db_role_setting AS setting\n    WHERE\n      setting.setdatabase IN\n      (\n        0,\n        (\n          SELECT\n            oid\n          FROM pg_database\n          WHERE\n            datname = current_database()\n        )\n      )\n      AND pg_catalog.array_to_string(setting.setconfig, ',')\n      LIKE '%statement_timeout%'\n  ) AS no_timeout,\n  NOT pg_catalog.has_schema_privilege('public', 'cron', 'USAGE') AS private;")).rows[0];
    if (cron.version !== '1.6' || !cron.here || cron.workers !== 'on' || cron.log_run !== 'on' || cron.max_running_jobs !== '5' || !cron.no_timeout || !cron.private) throw new Error(`Dockerfile: expected pg_cron ${pgCronVersion} (extension 1.6) here, with background workers, run logs, at most 5 running jobs, no statement_timeout and no PUBLIC usage, got ${JSON.stringify(cron)}`);
    // pg_cron runs the jobs after the setup with no reload (RFC 0041). This runs before any change
    // of a job, so that a change cannot hide a lost one.
    await validateJobsAfterSetup(client);
    // The connection watcher runs all the time (RFC 0057). The tests and the probes decide when
    // a closure is found, so the job is paused, and a run that loops is stopped. Only the probe
    // of the watcher runs it, for a short time.
    await pauseWatcher(client);
    const statementTracking = (await client.query("SHOW pg_stat_statements.track;")).rows[0]['pg_stat_statements.track'];
    if (statementTracking !== 'all') throw new Error(`Dockerfile:1: expected pg_stat_statements.track = all, got ${statementTracking}`);
    await client.query("CREATE EXTENSION pgtap;");
    const supported = (await client.query("SELECT\n  1\nFROM\n  pg_available_extensions\nWHERE\n  name = 'plpgsql_check';")).rowCount;
    if (supported)
    {
      await client.query("CREATE EXTENSION plpgsql_check;");
      const findings = await client.query(`SELECT
  p.oid::REGPROCedure::TEXT AS routine,
  c.*
FROM
  pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_language l ON l.oid = p.prolang
  LEFT JOIN pg_trigger t ON t.tgfoid = p.oid
    AND NOT t.tgisinternal
  CROSS JOIN LATERAL plpgsql_check_function_tb (p.oid, COALESCE(t.tgrelid, 0)::REGCLASS, fatal_errors => FALSE) c
WHERE
  n.nspname = 'public'
  AND l.lanname = 'plpgsql'
  AND p.proname NOT IN
  (
    SELECT
      extp.proname
    FROM
      pg_proc extp
      JOIN pg_depend d ON d.objid = extp.oid
        AND d.classid = 'pg_proc'::REGCLASS
    WHERE
      d.deptype = 'e'
  );`);
      for (const finding of findings.rows)
      {
        const name = finding.routine.split('(')[0];
        let location = finding.routine;
        for (const file of [...sqlFiles('sql'), ...sqlFiles('lineage')])
        {
          const source = readFileSync(file, 'utf8');
          const start = source.search(new RegExp('CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:FUNCTION|PROCEDURE)\\s+' + name + '\\s*\\(', 'i'));
          if (start < 0) continue;
          const body = source.slice(start).match(/\bAS\s+(\$(?:[a-zA-Z_][\w]*)?\$)/i);
          // A routine replaced by a later lineage file runs the last definition, so keep looking.
          if (body) location = `${file}:${source.slice(0, start + body.index + body[0].length).split('\n').length + finding.lineno - 1}`;
        }
        console.log(`${location}: ${finding.level}: ${finding.message} (${finding.routine})`);
      }
      if (findings.rows.some(row => row.level === 'error')) throw new Error('plpgsql_check reported errors');
    }
    else console.log('SKIP plpgsql_check: extension unavailable in test image');
    console.log('Behavioral tests (pgTAP)');
    const tests = sqlFiles('tests/pgtap');
    if (!tests.length) throw new Error('No pgTAP tests found');
    const proof = await container.exec(['env', 'PGOPTIONS=-c statement_timeout=30000 -c lock_timeout=5000', 'pg_prove', '--host', '/var/run/postgresql', '--username', 'eventlog_admin', '--dbname', 'eventlog', '--verbose', ...tests.map(f => `/qa/tests/${f.slice('tests/pgtap/'.length)}`)]);
    console.log(proof.output.replaceAll('/qa/tests/', 'tests/pgtap/'));
    if (proof.exitCode)
    {
      for (const file of tests)
      {
        console.error(`Source for failed pgTAP run: ${file}`);
        readFileSync(file, 'utf8').split('\n').forEach((line, index) =>
        {
          if (line.trim()) console.error(`${file}:${index + 1}: ${line}`);
        });
      }
      throw new Error(`pgTAP failed (${proof.exitCode})`);
    }
    // A fresh writer must bootstrap the procedure-based loaders in its own PLV8 context.
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-loader-bootstrap'::TEXT, 'event', 'json'::TEXT, 'schema', '{\"type\":\"object\"}'::JSONB));");
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-loader-bootstrap'::TEXT, 'event', 'avro'::TEXT, 'schema', '\"int\"'::JSONB, 'format', 'avro'));");
    const coldWriter = new pg.Client({ connectionString: container.getConnectionUri(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 });
    try
    {
      await coldWriter.connect();
      await coldWriter.query("SET ROLE writer_log;");
      const jsonEvent = await coldWriter.query("CALL log_insert_with_retry ('qa-loader-bootstrap', '1', 'json', '1.0', '{}'::JSONB, NULL);");
      const avroEvent = await coldWriter.query("CALL log_insert_with_retry ('qa-loader-bootstrap', '1', 'avro', '1.0', '7'::JSONB, NULL);");
      if (!jsonEvent.rows[0]?.event_id || !avroEvent.rows[0]?.event_id) throw new Error('Cold writer could not validate events through the renamed loader procedures');
    }
    finally
    {
      await coldWriter.end();
    }
    // The login roles of the probes, so each probe can run alone.
    await client.query("CREATE ROLE qa_write_api LOGIN PASSWORD 'qa-only' IN ROLE writer_log,\npublisher_log;");
    await client.query("CREATE ROLE qa_writer_only LOGIN PASSWORD 'qa-only' IN ROLE writer_log;");
    await client.query("CREATE ROLE qa_publisher_only LOGIN PASSWORD 'qa-only' IN ROLE publisher_log;");
    await client.query("CREATE ROLE qa_reader_only LOGIN PASSWORD 'qa-only' IN ROLE reader_log;");
    await client.query("CREATE ROLE qa_deriver_only LOGIN PASSWORD 'qa-only' IN ROLE deriver_log;");
    const uri = container.getConnectionUri();
    for (const [name, probe] of probes) if (!only.length || only.includes(name)) await probe(client, network, uri, container);
  }
  catch (error)
  {
    // The server log has what the probes cannot read: the job runs that pg_cron started, and
    // the warnings and errors of its background workers.
    if (container) await serverLog(container, /cron|WARNING|ERROR|FATAL|LOG:  (?:background|worker)/).then(log => console.error(`Server log (pg_cron, warnings and errors):\n${log}`), () =>
    {});
    throw error;
  }
  finally
  {
    try
    {
      if (client) await client.end();
    }
    finally
    {
      if (container)
      {
        await container.stop(); console.log('QA container removed');
      }
      if (network) await network.stop();
    }
  }
}

