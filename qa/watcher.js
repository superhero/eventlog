import { setTimeout as delay } from 'node:timers/promises';

// Pauses the job of the connection watcher, and stops a run that loops (lineage 0180, 0181). A
// paused job starts no new run. But a run that started goes on until the end of its minute, and
// a run that pg_cron already started can still be in the status `starting`. The run takes a
// transaction lock again after each COMMIT, and returns when it cannot. So the client takes a
// session lock on the same key, which waits for the next COMMIT of the run. It holds the lock
// until two polls, about 1 second apart, find no run that is active or starting. Then it
// releases the lock. The lock wait has its own timeout, and the wait for the runs has a limit,
// so the client cannot hang. The client must be able to read the queries of other sessions and
// the run rows of pg_cron.
export async function pauseWatcher(client)
{
  await client.query("SELECT\n  cron.alter_job (j.jobid, active => FALSE)\nFROM\n  cron.job AS j\nWHERE\n  j.jobname = 'connection watcher';");
  await client.query("BEGIN;");
  try
  {
    await client.query("SET LOCAL lock_timeout = '5s';");
    await client.query("SELECT\n  pg_catalog.pg_advisory_lock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);");
    await client.query("COMMIT;");
  }
  catch (failure)
  {
    await client.query("ROLLBACK;");
    throw failure;
  }
  try
  {
    let empty = 0;
    for (let attempt = 0; attempt < 100; attempt++)
    {
      // A run row that started more than 2 minutes ago is stale: a run ends in its minute. A run
      // row of the job with a later row is also stale: pg_cron gives run IDs from a sequence, in
      // the order in which it starts the runs.
      const { running, starting } = (await client.query("SELECT\n(\n    SELECT\n      pg_catalog.count(*)::INTEGER\n    FROM\n      pg_catalog.pg_stat_activity AS a\n    WHERE\n      a.pid <> pg_catalog.pg_backend_pid()\n      AND a.state = 'active'\n      AND a.query LIKE 'CALL connections_watch%'\n) AS running,\n(\n    SELECT\n      pg_catalog.count(*)::INTEGER\n    FROM\n      cron.job_run_details AS d\n      JOIN cron.job AS j ON j.jobid = d.jobid\n    WHERE\n      j.jobname = 'connection watcher'\n      AND d.status IN ('starting', 'running')\n      AND (d.start_time IS NULL\n        OR d.start_time > pg_catalog.now() - INTERVAL '2 minutes')\n      AND NOT EXISTS\n      (\n        SELECT\n        FROM\n          cron.job_run_details AS n\n        WHERE\n          n.jobid = d.jobid\n          AND n.runid > d.runid\n      )\n) AS starting;")).rows[0];
      if (running || starting)
      {
        empty = 0;
        await delay(100);
        continue;
      }
      // Two empty polls about 1 second apart: a run that pg_cron starts between them shows.
      if (++empty === 2) return;
      await delay(1000);
    }
    throw new Error('the connection watcher did not stop after its job was paused');
  }
  finally
  {
    await client.query("SELECT\n  pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('eventlog:connection-watcher'), 0);");
  }
}
