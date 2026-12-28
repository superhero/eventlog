import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// RFC 0035: the pacer is a pg_cron job that keeps one run active, which loops for about 55 seconds.
// Here it runs in the QA database, so committed due work is assigned without a test clock.
// The assignment is appended from the job's own connection, which its first append identified
// (ADR B05). A schedule that missed runs gets each of them, in order, from the job.
// The probe can start before the job's first run: in a full check it starts about 15 seconds
// after the server, and alone (ONLY=pacer) sooner. pg_cron starts no job before it is
// committed. So the probe first waits for a running pacer.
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
    assert.equal(running, 1, 'the pacer job runs within 135 seconds of the server start');
    const { event_id: eventId } = (await consumer.query("CALL log_insert_and_queue_due_with_retry ('qa-pacer-live', '1', 'created', '1.0', '{}'::JSONB, pg_catalog.now(), NULL, NULL);")).rows[0];
    const assigned = async () => (await client.query("SELECT\n  consumer_id\nFROM\n  consumer_queues\nWHERE\n  consumer_group_name = 'qa-pacer-live'\n  AND event_id = $1;", [eventId])).rows[0]?.consumer_id;
    // A run is active, or the next one starts immediately, so 75 seconds is a wide margin.
    const published = Date.now();
    const until = published + 75_000;
    while (!await assigned() && Date.now() < until) await delay(200);
    const assignedTo = await assigned();
    console.log(`Pacer: the due work waited ${((Date.now() - published) / 1000).toFixed(1)} s`);
    if (assignedTo !== consumerId) console.error(`Pacer diagnostics:\n${await diagnose(client, eventId)}`);
    assert.equal(assignedTo, consumerId, 'the pacer assigns the due work to the free consumer');
    const recorded = (await client.query("SELECT\n  e.connection_id <> $2\n  AND n.pg_backend_pid <> pg_catalog.pg_backend_pid() AS other,\n  n.pg_session_user = 'owner_log' AS owner\nFROM\n  log AS e\n  JOIN connections AS n ON n.connection_id = e.connection_id\nWHERE\n  e.aggregate = 'system consumer coordination'\n  AND e.event = 'event assigned'\n  AND e.event_body ->> 'event_id' = $1::TEXT;", [eventId, consumerId])).rows;
    assert.deepEqual(recorded, [{ other: true, owner: true }], 'one event assigned, from a connection of the owner that is not the probe\'s');
    // A run ends after about 55 seconds, and the next one starts immediately after it.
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
    const runs = async () => (await client.query("SELECT\n  e.event_body ->> 'due_at' AS due_at,\n  e.connection_id <> $2 AS other,\n  q.consumer_expired_queued_event IS NOT NULL AS expired\nFROM\n  log AS e\n  LEFT JOIN consumer_queues AS q ON q.event_id = (e.event_body ->> 'event_id')::NUMERIC\nWHERE\n  e.aggregate = 'system consumer coordination'\n  AND e.event = 'schedule run'\n  AND e.event_body ->> 'schedule_event_id' = $1::TEXT\nORDER BY\n  e.event_id;", [registered, consumerId])).rows;
    const runsBy = Date.now() + 75_000;
    while ((await runs()).filter(run => run.expired).length < 3 && Date.now() < runsBy) await delay(200);
    const ran = await runs();
    const first = Date.parse(ran[0]?.due_at);
    assert.deepEqual(ran.map(run => [Date.parse(run.due_at) - first, run.other, run.expired]), [[0, true, true], [3_600_000, true, true], [7_200_000, true, true]], 'the job runs the three missed runs in order, and each expires after its deadline');
    await consumer.query("CALL log_insert_with_retry ('system consumer coordination', 'qa-pacer-live', 'schedule removed', '1.0', jsonb_build_object('schedule_name', 'qa-pacer-live'::TEXT), NULL);");
    assert.equal((await client.query("SELECT\n  1\nFROM\n  schedules\nWHERE\n  schedule_name = 'qa-pacer-live';")).rowCount, 0, 'the removal deletes the schedule');
    assert.equal((await runs()).length, 3, 'the published runs stay');
    // After a round with progress, the next round follows with no sleep (design T1). 100 missed runs are
    // 100 rounds, so with a sleep of 100 ms after each round they take 9.9 s or more.
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-pacer-missed'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
    await consumer.query("CALL log_insert_with_retry ('system consumer coordination', 'qa-pacer-missed', 'schedule registered', '1.0', jsonb_build_object('schedule_name', 'qa-pacer-missed'::TEXT, 'aggregate', 'qa-pacer-missed'::TEXT, 'root', '1', 'event', 'created'::TEXT, 'version', '1.0'::TEXT, 'body', '{}'::JSONB, 'due_at', to_char(timezone('UTC', now() - INTERVAL '5970 minutes'), 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), 'interval_seconds', 3600), NULL);");
    const missed = async () => (await client.query("SELECT\n  COUNT(*)::INTEGER AS runs,\n  EXTRACT(EPOCH FROM MAX(e.recorded_at) - MIN(e.recorded_at))::FLOAT8 AS seconds\nFROM\n  log AS e\nWHERE\n  e.aggregate = 'system consumer coordination'\n  AND e.root = 'qa-pacer-missed'\n  AND e.event = 'schedule run';")).rows[0];
    const missedBy = Date.now() + 75_000;
    while ((await missed()).runs < 100 && Date.now() < missedBy) await delay(200);
    const caught = await missed();
    await consumer.query("CALL log_insert_with_retry ('system consumer coordination', 'qa-pacer-missed', 'schedule removed', '1.0', jsonb_build_object('schedule_name', 'qa-pacer-missed'::TEXT), NULL);");
    assert.ok(caught.runs === 100 && caught.seconds < 9.9, `the pacer makes 100 missed runs with no sleep between them: ${JSON.stringify(caught)}`);
    console.log(`Pacer: 100 missed runs of a schedule took ${caught.seconds.toFixed(1)} s`);
    // Due work that no consumer can get stays in the list of the pacer. A step of its paced group
    // writes the pace row but appends nothing, so the pacer must still sleep: about 10 rounds a second.
    await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-pacer-alone'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
    await client.query("CALL log_insert ('system consumer coordination', 'qa-pacer-alone', 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-pacer-alone'::TEXT, 'aggregate', 'qa-pacer-alone'::TEXT, 'event', 'created'::TEXT, 'version', '1.0'::TEXT));");
    await client.query("CALL log_insert ('system consumer coordination', 'qa-pacer-alone', 'consumer group paced', '1.0', jsonb_build_object('consumer_group_name', 'qa-pacer-alone'::TEXT, 'events', 1, 'seconds', 60));");
    await client.query("CALL log_insert_and_queue_due ('qa-pacer-alone', '1', 'created', '1.0', '{}'::JSONB, pg_catalog.clock_timestamp(), NULL);");
    assert.deepEqual((await client.query("SELECT\n  'qa-pacer-alone' = ANY (consumer_queues_step_groups (pg_catalog.clock_timestamp())) AS listed;")).rows, [{ listed: true }], 'the pacer steps the group with due work and no consumer');
    const rounds = async () => (await client.query("SELECT\n  COALESCE(SUM(s.calls), 0)::INTEGER AS calls\nFROM\n  pg_stat_statements AS s\nWHERE\n  s.query LIKE '%pg_sleep(consumer_queues_pace_sleep%'\n  AND s.query NOT LIKE '%pg_stat_statements%';")).rows[0].calls;
    await delay(500);
    const roundsBefore = await rounds();
    await delay(3000);
    const roundsAfter = await rounds();
    const inSeconds = roundsAfter - roundsBefore;
    assert.ok(inSeconds >= 1 && inSeconds <= 60, `the pacer sleeps after a round that assigns nothing: ${inSeconds} rounds with a sleep in 3 s`);
    console.log(`Pacer: ${inSeconds} rounds in 3 s, with due work that no consumer can get`);
    const failed = (await client.query("SELECT\n  d.return_message\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'pacer'\n  AND d.status = 'failed';")).rows;
    assert.deepEqual(failed, [], 'no pacer run failed');
    // A run that ends early is replaced, not only at the next minute (issue #32).
    const active = "SELECT\n  pid\nFROM\n  pg_catalog.pg_stat_activity\nWHERE\n  backend_type <> 'client backend'\n  AND query LIKE 'CALL consumer_queues_pace%'\n  AND state = 'active';";
    const findBy = Date.now() + 10_000;
    let stopped = (await client.query(active)).rows[0];
    while (!stopped && Date.now() < findBy)
    {
      await delay(100);
      stopped = (await client.query(active)).rows[0];
    }
    assert.ok(stopped, 'a run of the pacer is active');
    // The next runs are short, so the probe also sees the time between two normal runs.
    const runLength = seconds => client.query("CALL log_insert ('system setting', 'pacer.run_length_seconds', 'pacer run length changed', '1.0', jsonb_build_object('setting', 'pacer.run_length_seconds'::TEXT, 'value', $1::INTEGER));", [seconds]);
    await runLength(2);
    await client.query("SELECT\n  pg_catalog.pg_terminate_backend($1);", [stopped.pid]);
    const stoppedAt = Date.now();
    const replaced = async () => (await client.query(active)).rows.some(row => row.pid !== stopped.pid);
    while (!await replaced() && Date.now() < stoppedAt + 10_000) await delay(100);
    assert.ok(await replaced(), 'a new run of the pacer is active within 10 seconds of the end of the stopped one');
    console.log(`Pacer: the run after the stopped one was active after ${((Date.now() - stoppedAt) / 1000).toFixed(1)} s`);
    // Issue #32: with a schedule of each minute, no pacer ran between the end of a run and the next minute.
    const short = async () => (await client.query("SELECT\n  EXTRACT(EPOCH FROM d.start_time - pg_catalog.lag(d.end_time) OVER (ORDER BY d.runid))::FLOAT8 AS gap\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'pacer'\n  AND d.status = 'succeeded'\n  AND d.start_time >= pg_catalog.to_timestamp($1::FLOAT8 / 1000);", [stoppedAt])).rows.map(row => row.gap).filter(gap => gap !== null);
    const shortBy = Date.now() + 30_000;
    while ((await short()).length < 3 && Date.now() < shortBy) await delay(200);
    const gaps = await short();
    await runLength(55);
    assert.ok(gaps.length >= 3 && gaps.every(gap => gap < 2), `the next run of the pacer starts within 2 seconds of the end of a run: ${JSON.stringify(gaps)}`);
    console.log(`Pacer: the times between the runs were ${gaps.map(gap => gap.toFixed(2)).join(', ')} s`);
    console.log('Pacer passed: the job assigned the due work, ran the missed runs of a schedule in order, replaced a stopped run, and left no pause between runs');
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
