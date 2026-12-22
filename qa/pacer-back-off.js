import assert from "node:assert/strict";
import pg from "pg";
import { checkPacerTries, pacerTry } from "./pacer-tries.js";
import { serverLogBefore } from "./server-log.js";

// RFC 0035, issue #21: a group whose step fails each round is logged once in a run of the
// pacer, not each round, and waits before each next try. Another connection holds the group
// lock, and the pacer's session has a short lock timeout, so each step of the group fails. The
// pacer sends one DEBUG message for each failed try, with its number, its start, its failure and
// the earliest time of the next try, all from the server clock. So the probe counts each try
// directly, and no sampler can miss a short wait. From try 2, no try starts before the end of
// the pause before it, and each fails less than 0.5 s after it (issue #23, qa/pacer-tries.js).
// The server log must get the warning one time, before a barrier line of another session. The
// pause before the next try is 0.2 s, doubled after each failure, at most 10 s. The run lasts 36
// seconds, so the pause reaches the limit two times: try 9 comes about 33 s after try 1, and try
// 10 cannot come before 42.6 s. The job's own pacer waits for the lock during that time, because
// its session has no lock timeout.
export async function validatePacerBackOff(client, connectionUri, container)
{
  console.log(
    "Pacer back-off: a failing group waits a doubled pause before each try, and is logged once",
  );
  await client.query(
    "CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-pacer-backoff'::TEXT, 'event', 'created'::TEXT, 'schema', '{}'::JSONB));",
  );
  await client.query(
    "CALL log_insert ('system consumer coordination', 'qa-pacer-backoff', 'consumer group subscription registered', '1.0', jsonb_build_object('consumer_group_name', 'qa-pacer-backoff'::TEXT, 'aggregate', 'qa-pacer-backoff'::TEXT, 'event', 'created'::TEXT, 'version', '1.0'::TEXT));",
  );
  // The deadline lets the job expire the work after the probe.
  await client.query(
    "CALL log_insert_and_queue_due ('qa-pacer-backoff', '1', 'created', '1.0', '{}'::JSONB, now() - INTERVAL '1 minute', now() + INTERVAL '1 minute');",
  );
  const holder = new pg.Client({
    connectionString: connectionUri,
    connectionTimeoutMillis: 5000,
    statement_timeout: 60_000,
  });
  const runner = new pg.Client({
    connectionString: connectionUri,
    connectionTimeoutMillis: 5000,
    statement_timeout: 60_000,
  });
  const warnings = [];
  const tries = [];
  runner.on("notice", notice =>
  {
    // Sort by the level: at debug1 the session can also get messages of the level LOG.
    if (notice.severity === "DEBUG")
    {
      const found = pacerTry(notice.message, "step of group qa-pacer-backoff");
      if (found) tries.push(found);
    }
    else if (notice.severity === "WARNING" && notice.message.includes("qa-pacer-backoff"))
      warnings.push(notice.message);
  });
  try
  {
    await holder.connect();
    await runner.connect();
    await holder.query("BEGIN;");
    await holder.query("CALL consumer_group_lock ('qa-pacer-backoff');");
    await runner.query("SET lock_timeout = '20ms';");
    // Only this session gets the DEBUG messages.
    await runner.query("SET client_min_messages = debug1;");
    await runner.query("CALL consumer_queues_pace (INTERVAL '36 seconds');");
    const planned = [0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 10, 10, 10];
    const seen = JSON.stringify(
      tries.map(({ failed, number, until }) => [number, (failed - tries[0].failed) / 1e6, (until - failed) / 1e6]),
    );
    console.log(`Pacer back-off: [try, seconds after try 1, pause] ${seen}`);
    let delays;
    try
    {
      delays = checkPacerTries(tries, planned, { lateBelow: 0.5 });
    }
    catch (error)
    {
      assert.fail(`${error.message}: ${seen}`);
    }
    // How late each try is after the end of its pause, in seconds: at the start, and at the failure.
    const { dispatch, failure } = delays;
    console.log(
      `Pacer back-off: [try, dispatch delay, failure delay] ${
        JSON.stringify(dispatch.map((late, index) => [index + 2, late / 1e6, failure[index] / 1e6]))
      }`,
    );
    console.log(
      `Pacer back-off: largest delay after a pause ${(Math.max(...failure) / 1e6).toFixed(6)} s at the failure, ${
        (Math.max(...dispatch) / 1e6).toFixed(6)
      } s at the start (smallest ${(Math.min(...dispatch) / 1e6).toFixed(6)} s), try ${tries.length} at ${
        ((tries.at(-1).failed - tries[0].failed) / 1e6).toFixed(6)
      } s`,
    );
    assert.equal(
      warnings.length,
      1,
      `a group that fails each round is logged once in a run: ${JSON.stringify(warnings)}`,
    );
    assert.match(
      warnings[0],
      /the pacer step of group qa-pacer-backoff failed: .* \(SQLSTATE 55P03\)/u,
      "the warning names the group and the failure",
    );
    // The barrier comes from another session: the handler of the runner keeps each warning that
    // names the group.
    const barrier = `qa barrier of the pacer back-off ${Date.now()}`;
    await client.query(`DO $$ BEGIN RAISE WARNING '${barrier}'; END $$;`);
    const logged = await serverLogBefore(
      container,
      barrier,
      /WARNING:\s+the pacer step of group qa-pacer-backoff failed: .*\(SQLSTATE 55P03\)/u,
    );
    assert.equal(logged.length, 1, `the server log gets the warning one time: ${JSON.stringify(logged)}`);
    console.log(
      "Pacer back-off passed: the pacer tried the group 9 times, after each pause, and logged it once",
    );
  }
  finally
  {
    await holder.end();
    await runner.end();
  }
}
