import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// RFC 0031: a scheduled concurrent index is built after the commit by the index builder, a
// pg_cron job whose run is a consumer. The test waits for the result event, as a reader
// would. The builder runs every 10 seconds, so each wait allows a minute.
async function result(client, scheduledEventId)
{
  const deadline = Date.now() + 120_000;
  for (;;)
  {
    const found = await client.query("SELECT\n  event,\n  event_body\nFROM\n  log\nWHERE\n  aggregate = 'system derived behavior'\n  AND event IN ('concurrent index succeeded', 'concurrent index failed')\n  AND event_body ->> 'scheduled_event_id' = $1;", [scheduledEventId]);
    if (found.rowCount) return found.rows[0];
    assert.ok(Date.now() < deadline, `no result for the scheduled index ${scheduledEventId}`);
    await delay(500);
  }
}

export async function validateConcurrentIndexes(client, connectionUri)
{
  console.log('Concurrent indexes: the builder builds after the commit, and records the result');
  // Scheduling is a capability of its own role (ADR C04). A writer cannot schedule.
  await client.query("CREATE ROLE qa_indexer LOGIN PASSWORD 'qa-only' IN ROLE indexer_log;");
  await client.query("CREATE ROLE qa_index_writer LOGIN PASSWORD 'qa-only' IN ROLE writer_log;");
  const login = user =>
  {
    const uri = new URL(connectionUri);
    uri.username = user;
    uri.password = 'qa-only';
    return new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000 });
  };
  const indexer = login('qa_indexer');
  const writer = login('qa_index_writer');
  await Promise.all([indexer.connect(), writer.connect()]);
  try
  {
    await assert.rejects(writer.query("CALL concurrent_indexes_schedule_with_retry ('qa_concurrent_w', 'create', 'CREATE INDEX CONCURRENTLY IF NOT EXISTS qa_concurrent_w ON qa_concurrent (n)', NULL);"), { code: '42501' }, 'a writer cannot schedule an index build');
    await scheduleAndBuild(client, indexer);
    await deadLetter(client, indexer, connectionUri);
  }
  finally
  {
    await Promise.allSettled([indexer.end(), writer.end()]);
  }
}

async function scheduleAndBuild(client, indexer)
{
  const schedule = async (name, action, definition) => (await indexer.query("CALL concurrent_indexes_schedule_with_retry ($1, $2, $3, NULL);", [name, action, definition])).rows[0].event_id;
  const registrations = async () => Number((await client.query("SELECT\n  COUNT(*) AS count\nFROM\n  log\nWHERE\n  event = 'consumer registered'\n  AND event_body ->> 'consumer_group_name' = 'index builder';")).rows[0].count);
  await client.query("CALL log_insert ('system derived behavior', 'qa_concurrent', 'table created', '1.0', jsonb_build_object('name', 'qa_concurrent', 'definition', 'CREATE TABLE qa_concurrent (n INTEGER NOT NULL)'));");
  await client.query("INSERT INTO qa_concurrent\nSELECT\n  n % 1000\nFROM\n  generate_series(1, 100000) AS n;");

  // The QA database loads the schema after the server starts. Its pg_cron launcher then runs
  // no job until a configuration reload. Until RFC 0041 removed the failure loopback, its TLS
  // probe reloaded the configuration before this probe, and hid this. Open: check it on RDS,
  // where the extension is also created in a running server.
  await client.query("SELECT\n  pg_catalog.pg_reload_conf();");
  // An idle builder appends nothing.
  const idleBefore = await registrations();
  await delay(12_000);
  assert.equal(await registrations(), idleBefore, 'an idle run appends no consumer events');

  await assert.rejects(schedule('qa_concurrent_n', 'create', 'CREATE INDEX CONCURRENTLY IF NOT EXISTS qa_concurrent_n ON qa_concurrent (n); DROP TABLE qa_concurrent'), /unexpected definition/, 'a second statement is rejected');
  await assert.rejects(client.query("CALL log_insert_with_retry ('system derived behavior', 'qa_concurrent_n', 'concurrent index succeeded', '1.0', jsonb_build_object('name', 'qa_concurrent_n', 'scheduled_event_id', gen_random_uuid ()), NULL);"), /only the system appends/, 'only the system appends a result');

  // A build that succeeds, while writes continue.
  const created = await schedule('qa_concurrent_n', 'create', 'CREATE INDEX CONCURRENTLY IF NOT EXISTS qa_concurrent_n ON qa_concurrent (n)');
  await client.query("INSERT INTO qa_concurrent\n  VALUES (1);");
  assert.equal((await result(client, created)).event, 'concurrent index succeeded');
  assert.equal((await client.query("SELECT\n  i.indisvalid\nFROM\n  pg_index AS i\n  JOIN pg_class AS c ON c.oid = i.indexrelid\nWHERE\n  c.relname = 'qa_concurrent_n';")).rows[0]?.indisvalid, true, 'the index is valid');

  // A unique index on duplicate values fails, and leaves an invalid index that a drop removes.
  const failing = await schedule('qa_concurrent_unique', 'create', 'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS qa_concurrent_unique ON qa_concurrent (n)');
  const failed = await result(client, failing);
  assert.equal(failed.event, 'concurrent index failed');
  assert.match(failed.event_body.message, /duplicate|unique/i, 'the failure names the cause');
  const dropped = await schedule('qa_concurrent_unique', 'drop', 'DROP INDEX CONCURRENTLY IF EXISTS qa_concurrent_unique');
  assert.equal((await result(client, dropped)).event, 'concurrent index succeeded');
  assert.equal((await client.query("SELECT\n  1\nFROM\n  pg_class\nWHERE\n  relname = 'qa_concurrent_unique';")).rowCount, 0, 'the drop removes the invalid index');

  // Each build is finalized, and no build job or run row is left.
  const open = await client.query("SELECT\n  1\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'index builder'\n  AND consumer_finalized_queued_event IS NULL;");
  assert.equal(open.rowCount, 0, 'each build is finalized');
  const deadline = Date.now() + 15_000;
  while ((await client.query("SELECT\n  1\nFROM\n  cron.job\nWHERE\n  jobname LIKE 'index build %';")).rowCount && Date.now() < deadline) await delay(500);
  assert.equal((await client.query("SELECT\n  1\nFROM\n  cron.job\nWHERE\n  jobname LIKE 'index build %';")).rowCount, 0, 'no build job is left');
  console.log('Concurrent indexes passed: a build, a failure, a drop, and idle runs that append nothing');
}

// A builder whose connection closes during a build leaves a dead letter. The build job then
// has no builder, and a later run removes it when its run has ended. A transaction that holds
// a lock on the table keeps the build waiting while the test ends the builder.
async function deadLetter(client, indexer, connectionUri)
{
  const until = async (check, message) =>
  {
    const deadline = Date.now() + 120_000;
    for (;;)
    {
      const value = await check();
      if (value) return value;
      assert.ok(Date.now() < deadline, message);
      await delay(500);
    }
  };
  await client.query("CALL log_insert ('system derived behavior', 'qa_dead', 'table created', '1.0', jsonb_build_object('name', 'qa_dead', 'definition', 'CREATE TABLE qa_dead (n INTEGER NOT NULL)'));");
  await client.query("INSERT INTO qa_dead\nSELECT\n  n\nFROM\n  generate_series(1, 100) AS n;");
  const holder = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 5000 });
  await holder.connect();
  try
  {
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE qa_dead IN SHARE UPDATE EXCLUSIVE MODE;');
    const scheduled = (await indexer.query("CALL concurrent_indexes_schedule_with_retry ('qa_dead_n', 'create', 'CREATE INDEX CONCURRENTLY IF NOT EXISTS qa_dead_n ON qa_dead (n)', NULL);")).rows[0].event_id;
    const queued = async column => (await client.query(`SELECT
  ${column} IS NOT NULL AS done
FROM
  consumer_queues
WHERE
  consumer_group_name = 'index builder'
  AND event_id = $1;`, [scheduled])).rows[0]?.done;
    const job = async () => (await client.query("SELECT\n  1\nFROM\n  cron.job\nWHERE\n  jobname = $1;", [`index build ${scheduled}`])).rowCount > 0;
    await until(() => queued('consumer_confirmed_queued_event'), 'the builder confirms the build');
    await until(job, 'the builder schedules the build job');
    const builder = await until(async () => (await client.query("SELECT\n  pid\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  query LIKE '%concurrent_indexes_build%'\n  AND pid <> pg_catalog.pg_backend_pid();")).rows[0]?.pid, 'the builder waits for the build');
    await client.query("SELECT\n  pg_catalog.pg_terminate_backend($1);", [builder]);
    await until(() => queued('consumer_dead_lettered_queued_event'), 'a later run makes the build a dead letter');
    // The run that makes the dead letter checks the build jobs before it, so the job stays
    // after it anyway. One more run must keep the job while the build run is active.
    const after = (await client.query("SELECT\n  pg_catalog.clock_timestamp() AS at;")).rows[0].at;
    await until(async () => (await client.query("SELECT\n  1\nFROM\n  cron.job_run_details AS details\n  JOIN cron.job AS job USING (jobid)\nWHERE\n  job.jobname = 'index builder'\n  AND details.start_time > $1\n  AND details.status = 'succeeded';", [after])).rowCount > 0, 'one more run of the index builder ends');
    assert.equal(await job(), true, 'a later run keeps the build job while its run is active');
    await holder.query('ROLLBACK');
    await until(async () => !(await job()), 'a later run removes the build job when its run has ended');
    const results = (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = 'system derived behavior'\n  AND event IN ('concurrent index succeeded', 'concurrent index failed')\n  AND event_body ->> 'scheduled_event_id' = $1;", [scheduled])).rows[0].count;
    assert.equal(results, 0, 'the run that removes the job appends no result');
    // The build job of the dead letter built the index, but the log has no result for it, so a
    // replay would not create it. A drop through an event keeps the replay probe valid.
    const dropped = (await indexer.query("CALL concurrent_indexes_schedule_with_retry ('qa_dead_n', 'drop', 'DROP INDEX CONCURRENTLY IF EXISTS qa_dead_n', NULL);")).rows[0].event_id;
    assert.equal((await result(client, dropped)).event, 'concurrent index succeeded', 'the drop of the index succeeds');
    console.log('Concurrent indexes passed: a builder that stops during a build leaves a dead letter');
  }
  finally
  {
    await holder.query('ROLLBACK').catch(() => undefined);
    await holder.end();
  }
}
