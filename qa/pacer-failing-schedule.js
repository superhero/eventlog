import assert from 'node:assert/strict';
import pg from 'pg';
import { checkPacerTries, pacerTry } from './pacer-tries.js';
import { serverLogBefore } from './server-log.js';

// RFC 0035, RFC 0066: a schedule whose run fails each round is logged once in a run of the
// pacer, and waits before each next try. Another connection holds the schedule lock, and the
// pacer's session has a short lock timeout, so each run of the schedule fails. The pacer sends
// one DEBUG message for each failed try, with its number, its start, its failure and the earliest
// time of the next try, all from the server clock. So the probe counts each try directly, and
// checks that no try starts before the end of the pause before it (issue #23). When try 7 comes,
// the probe cancels the run: the pauses of tries 1 to 7 are 0.2, 0.4, 0.8, 1.6, 3.2 and 6.4 s,
// then the limit of 10 s. The probe asserts no upper bound and no count in a time, so it needs
// no proof under load (SOP 0021, step 9). The 45 s of the run and the statement timeout only
// stop a hang. The job's own pacer waits for the schedule lock during that time, because its
// session has no lock timeout. The schedule is removed before the lock is released, so the job
// then finds no schedule.
export async function validatePacerFailingSchedule(client, connectionUri, container)
{
  console.log('Pacer failing schedule: a failing schedule waits a doubled pause before each try, and is logged once');
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-pacer-failing'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));");
  const options = { connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 60_000 };
  const holder = new pg.Client(options);
  const runner = new pg.Client(options);
  const planned = [0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 10];
  const warnings = [];
  const tries = [];
  let cancelled;
  runner.on('notice', notice =>
  {
    // Sort by the level: at debug1 the session can also get messages of the level LOG.
    if (notice.severity === 'DEBUG')
    {
      const found = pacerTry(notice.message, 'run of schedule qa-pacer-failing');
      if (!found) return;
      tries.push(found);
      if (tries.length === planned.length && !cancelled)
        cancelled = client.query("SELECT\n  pg_catalog.pg_cancel_backend($1) AS cancelled;", [runner.processID]);
    }
    else if (notice.severity === 'WARNING' && notice.message.includes('qa-pacer-failing'))
      warnings.push(notice.message);
  });
  try
  {
    await holder.connect();
    await runner.connect();
    // The lock comes before the registration, so the job's pacer cannot run the schedule first.
    await holder.query('BEGIN;');
    await holder.query("CALL schedule_lock ('qa-pacer-failing');");
    // The private log_insert takes no schedule lock, so the registration does not wait.
    await client.query("CALL log_insert ('system consumer coordination', 'qa-pacer-failing', 'schedule registered', '1.0', jsonb_build_object('schedule_name', 'qa-pacer-failing'::TEXT, 'aggregate', 'qa-pacer-failing'::TEXT, 'root', '1', 'event', 'created'::TEXT, 'version', '1.0'::TEXT, 'body', '{}'::JSONB, 'due_at', to_char(timezone('UTC', now() - INTERVAL '1 minute'), 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), 'interval_seconds', 3600));");
    await runner.query("SET lock_timeout = '20ms';");
    // Only this session gets the DEBUG messages.
    await runner.query('SET client_min_messages = debug1;');
    const error = await runner.query("CALL consumer_queues_pace (INTERVAL '45 seconds');").then(() => null, failure => failure);
    const seen = JSON.stringify(tries.map(({ started, failed, number, until }) => [number, (started - tries[0].failed) / 1e6, (failed - tries[0].failed) / 1e6, (until - failed) / 1e6]));
    // Times in seconds after the failure of try 1, and the pause in seconds (RFC 0066).
    console.log(`Pacer failing schedule: [try, start (s after the failure of try 1), failure (s after the failure of try 1), pause (s)] ${seen}`);
    assert.ok(cancelled, `the run reached try ${planned.length} before its end: ${seen}`);
    assert.equal((await cancelled).rows[0].cancelled, true, 'the probe cancelled the run');
    assert.equal(error?.code, '57014', `the run ends with the cancel, not with an error of its own: ${error?.message}`);
    try
    {
      const { start } = checkPacerTries(tries.slice(0, planned.length), planned);
      console.log(`Pacer failing schedule: start delays ${JSON.stringify(start.map(late => late / 1e6))} s`);
    }
    catch (failure)
    {
      assert.fail(`${failure.message}: ${seen}`);
    }
    assert.equal(warnings.length, 1, `a schedule that fails each round is logged once in a run: ${JSON.stringify(warnings)}`);
    assert.match(warnings[0], /the pacer run of schedule qa-pacer-failing failed: .* \(SQLSTATE 55P03\)/u, 'the warning names the schedule and the failure');
    const runs = (await client.query("SELECT\n  pg_catalog.count(*)::INTEGER AS runs\nFROM\n  log\nWHERE\n  aggregate = 'system consumer coordination'\n  AND root = 'qa-pacer-failing'\n  AND event = 'schedule run';")).rows[0].runs;
    assert.equal(runs, 0, 'a failed run appends no "schedule run"');
    // The barrier comes from another session: the handler of the runner keeps each warning that
    // names the schedule.
    const barrier = `qa barrier of the pacer failing schedule ${Date.now()}`;
    await client.query(`DO $$ BEGIN RAISE WARNING '${barrier}'; END $$;`);
    const logged = await serverLogBefore(container, barrier, /WARNING:\s+the pacer run of schedule qa-pacer-failing failed: .*\(SQLSTATE 55P03\)/u);
    assert.equal(logged.length, 1, `the server log gets the warning one time: ${JSON.stringify(logged)}`);
    console.log(`Pacer failing schedule passed: the pacer tried the schedule ${planned.length} times, after each pause, and logged it once`);
  }
  finally
  {
    // The private log_insert takes no schedule lock, so the removal does not wait for the holder.
    await client.query("CALL log_insert ('system consumer coordination', 'qa-pacer-failing', 'schedule removed', '1.0', jsonb_build_object('schedule_name', 'qa-pacer-failing'::TEXT));").catch(error => console.error(`Pacer failing schedule: the removal failed: ${error.message}`));
    await holder.end();
    await runner.end();
  }
}
