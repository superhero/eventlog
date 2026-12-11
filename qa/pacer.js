import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// RFC 0035: the pacer is a pg_cron job that runs each minute and loops for about 55 seconds.
// Here it runs in the QA database, so committed due work is assigned without a test clock.
// The assignment is appended from the job's own connection, which its first append identified
// (ADR B05). A schedule that missed runs gets each of them, in order, from the job.
// The probe can start before the job's first run: in a full check it starts about 15 seconds
// after the server, and alone (ONLY=pacer) sooner. pg_cron starts a job at a minute boundary,
// not in the minute the scheduler starts, and not before the job is committed. So the probe first waits for a running pacer, for up to two minute
// boundaries. Due work published before the first run waited up to 50 seconds of its 75-second
// window for it, so a first run that started late or failed failed the probe.
export async function validatePacer(client, connectionUri)
{
  console.log('Pacer: the system job assigns committed due work, and runs schedules');
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-pacer-live'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
  await client.query("CALL log_insert ('system consumer coordination', 'qa-pacer-live', 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-pacer-live'::TEXT, 'aggregate', 'qa-pacer-live'::TEXT, 'event', 'created'::TEXT, 'version', '1.0'::TEXT));");
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const consumer = new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000 });
  try
  {
    await consumer.connect();
    await consumer.query("CALL consumers_register_with_retry ('qa-pacer-live', NULL);");
    const { connection_id: consumerId } = (await consumer.query("CALL connections_identify (NULL);")).rows[0];
    // The capacity harness finds a running pacer this way, and how long its run has left.
    const started = async () => (await client.query("SELECT\n  EXTRACT(EPOCH FROM pg_catalog.clock_timestamp() - query_start)::FLOAT8 AS seconds\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  datname = current_database()\n  AND backend_type <> 'client backend'\n  AND query LIKE 'CALL consumer_queues_pace%'\n  AND state = 'active';")).rows;
    const runningBy = Date.now() + 135_000;
    // The loop keeps what it read last: a run that ends after it is still a run that started.
    let running = (await started()).length;
    while (!running && Date.now() < runningBy)
    {
      await delay(200);
      running = (await started()).length;
    }
    if (running !== 1) console.error(`Pacer diagnostics:\n${await diagnose(client, null)}`);
    assert.equal(running, 1, 'the pacer job runs within two minute boundaries of the server start');
    const { event_id: eventId } = (await consumer.query("CALL log_insert_and_queue_due_with_retry ('qa-pacer-live', '1', 'created', '1.0', '{}'::JSONB, pg_catalog.now(), NULL, NULL);")).rows[0];
    const assigned = async () => (await client.query("SELECT\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-pacer-live'\n  AND event_id = $1;", [eventId])).rows[0]?.consumer_id;
    // A run is active, or the next starts within about 5 seconds, so 75 seconds is a wide margin.
    const published = Date.now();
    const until = published + 75_000;
    while (!await assigned() && Date.now() < until) await delay(200);
    const assignedTo = await assigned();
    console.log(`Pacer: the due work waited ${((Date.now() - published) / 1000).toFixed(1)} s`);
    if (assignedTo !== consumerId) console.error(`Pacer diagnostics:\n${await diagnose(client, eventId)}`);
    assert.equal(assignedTo, consumerId, 'the pacer assigns the due work to the free consumer');
    const recorded = (await client.query("SELECT\n  e.connection_id <> $2\n  AND n.pg_backend_pid <> pg_catalog.pg_backend_pid() AS other,\n  n.pg_session_user = 'owner_log' AS owner\nFROM\n  log AS e\n  JOIN connections AS n ON n.connection_id = e.connection_id\nWHERE\n  e.aggregate = 'system consumer coordination'\n  AND e.event = 'event assigned'\n  AND e.event_body ->> 'event_id' = $1::TEXT;", [eventId, consumerId])).rows;
    assert.deepEqual(recorded, [{ other: true, owner: true }], 'one event assigned, from a connection of the owner that is not the probe\'s');
    // A run ends after about 55 seconds, and the next starts at the next minute boundary.
    const visibleBy = Date.now() + 75_000;
    let visible = await started();
    while (!visible.length && Date.now() < visibleBy)
    {
      await delay(200);
      visible = await started();
    }
    assert.ok(visible.length === 1 && visible[0].seconds >= 0 && visible[0].seconds < 60, `the running job shows its command and start in pg_stat_activity: ${JSON.stringify(visible)}`);
    // The consumer still holds the due work, so each run waits, and expires at its deadline.
    // A schedule needs scheduler_log as well as publisher_log (ADR C04).
    await client.query("GRANT scheduler_log TO qa_write_api;");
    const registered = (await consumer.query("CALL log_insert_with_retry ('system consumer coordination', 'qa-pacer-live', 'schedule registered', '1.0', jsonb_build_object('schedule_name', 'qa-pacer-live'::TEXT, 'aggregate', 'qa-pacer-live'::TEXT, 'root', '1', 'event', 'created'::TEXT, 'version', '1.0'::TEXT, 'body', '{}'::JSONB, 'due_at', to_char(timezone('UTC', now() - INTERVAL '150 minutes'), 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), 'interval_seconds', 3600, 'deadline_seconds', 60), NULL);")).rows[0].event_id;
    const runs = async () => (await client.query("SELECT\n  e.event_body ->> 'due_at' AS due_at,\n  e.connection_id <> $2 AS other,\n  q.consumer_expired_queued_event IS NOT NULL AS expired\nFROM\n  log AS e\n  LEFT JOIN consumer_queues AS q ON q.event_id = (e.event_body ->> 'event_id')::UUID\nWHERE\n  e.aggregate = 'system consumer coordination'\n  AND e.event = 'schedule run'\n  AND e.event_body ->> 'schedule_event_id' = $1::TEXT\nORDER BY\n  e.event_id;", [registered, consumerId])).rows;
    const runsBy = Date.now() + 75_000;
    while ((await runs()).filter(run => run.expired).length < 3 && Date.now() < runsBy) await delay(200);
    const ran = await runs();
    const first = Date.parse(ran[0]?.due_at);
    assert.deepEqual(ran.map(run => [Date.parse(run.due_at) - first, run.other, run.expired]), [[0, true, true], [3_600_000, true, true], [7_200_000, true, true]], 'the job runs the three missed runs in order, and each expires after its deadline');
    await consumer.query("CALL log_insert_with_retry ('system consumer coordination', 'qa-pacer-live', 'schedule removed', '1.0', jsonb_build_object('schedule_name', 'qa-pacer-live'::TEXT), NULL);");
    assert.equal((await client.query("SELECT\n  1\nFROM\n  schedules\nWHERE\n  schedule_name = 'qa-pacer-live';")).rowCount, 0, 'the removal deletes the schedule');
    assert.equal((await runs()).length, 3, 'the published runs stay');
    const failed = (await client.query("SELECT\n  d.return_message\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'pacer'\n  AND d.status = 'failed';")).rows;
    assert.deepEqual(failed, [], 'no pacer run failed');
    await validateBackOff(client, connectionUri);
    console.log('Pacer passed: the job assigned the due work, ran the missed runs of a schedule in order, and logged a failing group once');
  }
  finally
  {
    await consumer.end();
  }
}

// What the pacer saw, so a failure explains itself: the pacer runs and any failed run, the
// background workers, the waiting locks, the queue rows, the consumer, and the groups that
// the pacer would step now. The server log follows from the integration runner.
async function diagnose(client, eventId)
{
  const queries = {
    clock: "SELECT\n  pg_catalog.now() AS now,\n  pg_catalog.clock_timestamp() AS clock;",
    jobs: "SELECT\n  jobid,\n  jobname,\n  schedule,\n  active\nFROM\n  cron.job\nORDER BY\n  jobid;",
    runs: "SELECT\n  j.jobname,\n  d.runid,\n  d.job_pid,\n  d.status,\n  d.return_message,\n  d.start_time,\n  d.end_time\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'pacer'\n  OR d.status <> 'succeeded'\nORDER BY\n  d.runid DESC\nLIMIT 20;",
    workers: "SELECT\n  pid,\n  backend_type,\n  state,\n  wait_event_type,\n  wait_event,\n  query_start,\n  xact_start,\n  pg_catalog.left(query, 80) AS query\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  backend_type <> 'client backend'\n  OR state <> 'idle';",
    waiting: "SELECT\n  l.pid,\n  l.locktype,\n  l.mode,\n  l.objid,\n  pg_catalog.pg_blocking_pids(l.pid) AS blocked_by\nFROM\n  pg_catalog.pg_locks AS l\nWHERE\n  NOT l.granted;",
    queue: "SELECT\n  *\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-pacer-live';",
    consumers: "SELECT\n  r.*,\n  c.pg_backend_pid,\n  c.pg_backend_start,\n  EXISTS\n  (\n    SELECT\n    FROM\n      pg_catalog.pg_stat_activity AS a\n    WHERE\n      a.pid = c.pg_backend_pid\n      AND a.backend_start = c.pg_backend_start\n  ) AS online\nFROM\n  consumers AS r\n  LEFT JOIN connections AS c ON c.connection_id = r.consumer_id\nWHERE\n  r.consumer_group_name = 'qa-pacer-live';",
    listed: "SELECT\n  consumer_queues_step_groups (pg_catalog.clock_timestamp()) AS groups;",
  };
  const lines = [`event ${eventId ?? 'not published'}`];
  for (const [name, sql] of Object.entries(queries))
  {
    const rows = await client.query(sql).then(result => result.rows, error => [{ error: error.message }]);
    lines.push(`${name}:`, ...rows.map(row => `  ${JSON.stringify(row)}`));
  }
  return lines.join('\n');
}

// A group whose step fails each round is logged once in a run of the pacer, not each round.
// Another connection holds the group lock, and the pacer's session has a short lock timeout,
// so each step of the group fails. The observer samples the lock waits of the pacer's backend,
// so each try is one wait. The pause before the next try is 0.2 s, doubled after each failure,
// at most 10 s. The run lasts 36 seconds, so the pause reaches the limit twice. The job's own
// pacer waits for the lock meanwhile, because its session has no lock timeout.
async function validateBackOff(client, connectionUri)
{
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-pacer-backoff'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
  await client.query("CALL log_insert ('system consumer coordination', 'qa-pacer-backoff', 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-pacer-backoff'::TEXT, 'aggregate', 'qa-pacer-backoff'::TEXT, 'event', 'created'::TEXT, 'version', '1.0'::TEXT));");
  // The deadline lets the job expire the work after the probe.
  await client.query("CALL log_insert_and_queue_due ('qa-pacer-backoff', '1', 'created', '1.0', '{}'::JSONB, now() - INTERVAL '1 minute', now() + INTERVAL '1 minute');");
  const holder = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 60_000 });
  const runner = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 60_000 });
  const warnings = [];
  runner.on('notice', notice =>
  {
    if (notice.message.includes('qa-pacer-backoff')) warnings.push(notice.message);
  });
  let running = true;
  let sampling = Promise.resolve();
  try
  {
    await holder.connect();
    await runner.connect();
    await holder.query('BEGIN;');
    await holder.query("CALL consumer_group_lock ('qa-pacer-backoff');");
    await runner.query("SET lock_timeout = '20ms';");
    const pid = (await runner.query('SELECT pg_backend_pid() AS pid;')).rows[0].pid;
    const tries = [];
    sampling = (async () =>
    {
      let waiting = false;
      while (running)
      {
        const { rows } = await client.query("SELECT\n  wait_event_type = 'Lock'\n  AND wait_event = 'advisory' AS waiting\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  pid = $1;", [pid]);
        const now = rows[0]?.waiting === true;
        if (now && !waiting) tries.push(performance.now());
        waiting = now;
        await delay(5);
      }
    })();
    await runner.query("CALL consumer_queues_pace (INTERVAL '36 seconds');");
    running = false;
    await sampling;
    // Each pause is the planned pause, plus one round of 0.1 s, the lock timeout and the load of the machine.
    const pauses = tries.slice(1).map((at, index) => (at - tries[index]) / 1000);
    const planned = [0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 10, 10];
    assert.equal(pauses.length, planned.length, `the pacer tries the group ${planned.length + 1} times in 36 seconds: ${JSON.stringify(pauses)}`);
    planned.forEach((pause, index) => assert.ok(pauses[index] >= pause && pauses[index] < pause + 0.5, `pause ${index + 1} is ${pause} s, doubled from 0.2 s, at most 10 s: ${JSON.stringify(pauses)}`));
    assert.equal(warnings.length, 1, `a group that fails each round is logged once in a run: ${JSON.stringify(warnings)}`);
    assert.match(warnings[0], /the pacer step of group qa-pacer-backoff failed: .* \(SQLSTATE 55P03\)/, 'the warning names the group and the failure');
  }
  finally
  {
    // A failed pacer call leaves the sampler on the observer client, so it stops here.
    running = false;
    await sampling.catch(() => undefined);
    await holder.end();
    await runner.end();
  }
}
