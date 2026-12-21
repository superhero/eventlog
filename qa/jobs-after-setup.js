import { setTimeout as delay } from 'node:timers/promises';

// Proves that pg_cron runs a system job after the setup, with no configuration reload (RFC
// 0041). The QA server starts before the setup creates the extension and schedules the jobs,
// as on RDS. The index builder runs every 10 seconds, so its first run row comes about 10
// seconds after the commit of the lineage. The probe waits for that row. The limit only stops a
// hang (SOP 0021, step 4). The probe runs before the watcher is paused, so it changes no job
// before the row comes: a change of a job sends an invalidation that would hide a lost one.
export async function validateJobsAfterSetup(client, limit = 60_000)
{
  const firstRun = async () => (await client.query("SELECT\n  pg_catalog.min(d.start_time) AS first\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'index builder';")).rows[0].first;
  const until = Date.now() + limit;
  let first = await firstRun();
  while (!first && Date.now() < until)
  {
    await delay(250);
    first = await firstRun();
  }
  if (!first)
  {
    const runs = (await client.query("SELECT\n  d.status,\n  d.return_message\nFROM\n  cron.job_run_details AS d\n  JOIN cron.job AS j ON j.jobid = d.jobid\nWHERE\n  j.jobname = 'index builder';")).rows;
    const job = (await client.query("SELECT\n  j.jobid,\n  j.schedule,\n  j.active\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'index builder';")).rows[0];
    throw new Error(`qa/jobs-after-setup.js: pg_cron started no run of "index builder" within ${limit / 1000} s of the setup, with no configuration reload (RFC 0041). Job: ${JSON.stringify(job ?? null)}. Run rows: ${JSON.stringify(runs)}`);
  }
  // The configuration was loaded only at the start of the server, before its start time. A later
  // reload would make the proof void.
  const { loaded, started } = (await client.query("SELECT\n  pg_catalog.pg_conf_load_time() AS loaded,\n  pg_catalog.pg_postmaster_start_time() AS started;")).rows[0];
  if (loaded.getTime() > started.getTime()) throw new Error(`qa/jobs-after-setup.js: the configuration was loaded again at ${loaded.toISOString()}, after the start at ${started.toISOString()}, so the run does not prove that no reload is necessary`);
  console.log(`Jobs after the setup passed: the first run of "index builder" started at ${first.toISOString()}, with no configuration reload`);
}
