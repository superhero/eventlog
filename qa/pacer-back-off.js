import assert from "node:assert/strict";
import pg from "pg";

// RFC 0035, issue #21: a group whose step fails each round is logged once in a run of the
// pacer, not each round, and waits before each next try. Another connection holds the group
// lock, and the pacer's session has a short lock timeout, so each step of the group fails. The
// pacer sends one DEBUG message for each failed try, with its number, its time and the earliest
// time of the next try, all from the server clock. So the probe counts each try directly, and
// no sampler can miss a short wait. The pause before the next try is 0.2 s, doubled after each
// failure, at most 10 s. The run lasts 36 seconds, so the pause reaches the limit two times: try 9
// comes about 33 s after try 1, and try 10 cannot come before 42.6 s. The job's own pacer waits
// for the lock during that time, because its session has no lock timeout.
export async function validatePacerBackOff(client, connectionUri)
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
  const tried =
    /^the pacer step of group qa-pacer-backoff failed at (\S+), try (\d+): the next try is not before (\S+)$/u;
  // Microseconds since the epoch: Date.parse keeps only the milliseconds.
  const micros = text => Date.parse(`${text.slice(0, 19)}Z`) * 1000 + Number(text.slice(20, 26));
  const warnings = [];
  const tries = [];
  runner.on("notice", notice =>
  {
    // Sort by the level: at debug1 the session can also get messages of the level LOG.
    if (notice.severity === "DEBUG")
    {
      const found = tried.exec(notice.message);
      if (found)
        tries.push({ at: micros(found[1]), number: Number(found[2]), until: micros(found[3]) });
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
      tries.map(({ at, number, until }) => [number, (at - tries[0].at) / 1e6, (until - at) / 1e6]),
    );
    // How late each try is after the end of its pause, in seconds.
    const late = tries.slice(1).map(({ at }, index) => (at - tries[index].until) / 1e6);
    console.log(`Pacer back-off: [try, seconds after try 1, pause] ${seen}`);
    console.log(
      `Pacer back-off: largest delay after a pause ${
        Math.max(...late).toFixed(6)
      } s, try ${tries.length} at ${
        tries.length ? ((tries.at(-1).at - tries[0].at) / 1e6).toFixed(6) : "-"
      } s`,
    );
    assert.deepEqual(
      tries.map(({ number }) => number),
      planned.map((pause, index) => index + 1),
      `the pacer tries the group ${planned.length} times in 36 seconds, and reports each try: ${seen}`,
    );
    tries.forEach(({ at, until }, index) =>
      assert.equal(
        until - at,
        Math.round(planned[index] * 1e6),
        `pause ${index + 1} is ${planned[index]} s, doubled from 0.2 s, at most 10 s: ${seen}`,
      )
    );
    // A pause is the earliest time of the next try. The next try comes after one round of 0.1 s
    // and the load of the machine, so 0.5 s is the margin.
    late.forEach((seconds, index) =>
      assert.ok(
        seconds >= 0 && seconds < 0.5,
        `try ${index + 2} is not before the pause of try ${
          index + 1
        } ends, and less than 0.5 s after it: ${seen}`,
      )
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
