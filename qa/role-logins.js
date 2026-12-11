import assert from 'node:assert/strict';
import pg from 'pg';

// The permission roles with separate real logins (access-control.feature). The entry points
// check the roles of the session user, so a login, not SET ROLE, proves the denials that come
// from those checks. The observer is the superuser client.
export async function validateRoleLogins(client, connectionUri)
{
  console.log('Role logins: a writer, a publisher, a login with three roles, and a revocation');
  await client.query("CREATE ROLE qa_acl_combined LOGIN PASSWORD 'qa-only' IN ROLE writer_log,\npublisher_log,\nreader_log;");
  await client.query("CREATE ROLE qa_acl_revoked LOGIN PASSWORD 'qa-only' IN ROLE writer_log,\npublisher_log,\nreader_log;");
  await client.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-acl-login\",\"event\":\"created\",\"schema\":{\"type\":\"integer\"}}'::JSONB);");
  const logins = [];
  const login = async user =>
  {
    const uri = new URL(connectionUri);
    uri.username = user;
    const connection = new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 });
    logins.push(connection);
    await connection.connect();
    return connection;
  };
  const register = (connection, event, schema) => connection.query("CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', $1::JSONB, NULL);", [JSON.stringify({ aggregate: 'qa-acl-login', event, schema })]).then(result => result.rows[0].event_id);
  const append = (connection, root, body) => connection.query("CALL log_insert_with_retry ('qa-acl-login', $1, 'created', '1.0', $2::JSONB, NULL);", [root, JSON.stringify(body)]).then(result => result.rows[0].event_id);
  const publish = (connection, root, body) => connection.query("CALL log_insert_and_queue_with_retry ('qa-acl-login', $1, 'created', '1.0', $2::JSONB, NULL);", [root, JSON.stringify(body)]).then(result => result.rows[0].event_id);
  const read = (connection, id) => connection.query('SELECT\n  *\nFROM\n  event_read ($1);', [id]);
  const denied = (call, message) => assert.rejects(call, error => error.code === '42501', message);
  const version7 = async id => (await client.query("SELECT\n  pg_catalog.uuid_extract_version ($1::UUID) = 7 AS seven;", [id])).rows[0].seven;
  const events = async root => (await client.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = 'qa-acl-login'\n  AND root = $1;", [root])).rows[0].count;
  const counts = async () => (await client.query("SELECT\n(\n    SELECT\n      COUNT(*)::INTEGER\n    FROM\n      contract\n) AS contracts,\n(\n    SELECT\n      COUNT(*)::INTEGER\n    FROM\n      log\n) AS events;")).rows[0];
  try
  {
    // A writer
    {
      const writer = await login('qa_writer_only');
      const registered = await register(writer, 'amended', { type: 'integer' });
      assert.ok(await version7(registered), 'the writer registers a contract, and gets a UUIDv7 identifier');
      assert.equal((await client.query("SELECT\n  version\nFROM\n  contract\nWHERE\n  aggregate = 'qa-acl-login'\n  AND event = 'amended';")).rows[0]?.version, '1.0', 'the observer finds the contract, version 1.0');
      const appended = await writer.query("CALL log_insert_with_retry ('qa-acl-login', 'writer', 'amended', '1.0', '123'::JSONB, NULL);").then(result => result.rows[0].event_id);
      assert.ok(await version7(appended), 'the writer appends, and gets a UUIDv7 identifier');
      await denied(writer.query("CALL log_insert_and_queue_with_retry ('qa-acl-login', 'writer', 'amended', '1.0', '123'::JSONB, NULL);"), 'the writer cannot publish');
      await denied(read(writer, appended), 'the writer cannot read');
    }
    // A publisher
    {
      const publisher = await login('qa_publisher_only');
      assert.ok(await version7(await register(publisher, 'published', { type: 'integer' })), 'the publisher registers a contract, and gets a UUIDv7 identifier');
      await denied(append(publisher, 'publisher', 123), 'the publisher cannot append a domain event');
      assert.equal(await events('publisher'), 0, 'no event row is added');
      const published = await publish(publisher, 'publisher', 123);
      assert.ok(await version7(published), 'the publisher publishes, and gets a UUIDv7 identifier');
      await denied(read(publisher, published), 'the publisher cannot read');
    }
    // Authorized entry points raise the original error
    {
      const [writer, publisher, combined] = [await login('qa_writer_only'), await login('qa_publisher_only'), await login('qa_acl_combined')];
      for (const [call, pattern, name] of [
        [() => register(writer, 'broken', { type: 'not-a-type' }), /invalid schema/u, 'a writer registers an invalid schema'],
        [() => append(writer, 'errors', 'invalid'), /invalid contract/u, 'a writer appends an invalid event'],
        [() => register(publisher, 'broken', { type: 'not-a-type' }), /invalid schema/u, 'a publisher registers an invalid schema'],
        [() => publish(publisher, 'errors', 'invalid'), /invalid contract/u, 'a publisher publishes an invalid event'],
        [() => append(combined, 'errors', 'invalid'), /invalid contract/u, 'a login with three roles appends an invalid event']
      ])
      {
        const before = await counts();
        await assert.rejects(call(), error => pattern.test(error.message) && error.code !== '42501', `${name}, and gets the validation error`);
        assert.deepEqual(await counts(), before, `${name}, and no contract or event row is inserted`);
      }
    }
    // A revocation takes effect in the next transaction of an open connection.
    {
      const user = await login('qa_acl_revoked');
      const appended = await append(user, 'revoked', 1);
      await publish(user, 'revoked', 2);
      assert.equal((await read(user, appended)).rowCount, 1, 'the login appends, publishes and reads');
      await client.query("REVOKE publisher_log FROM qa_acl_revoked;");
      await denied(publish(user, 'revoked', 3), 'after the revocation of publisher_log, the login cannot publish');
      await append(user, 'revoked', 4);
      assert.equal((await read(user, appended)).rowCount, 1, 'the login can still append and read');
      await client.query("REVOKE writer_log FROM qa_acl_revoked;");
      await client.query("REVOKE reader_log FROM qa_acl_revoked;");
      await denied(append(user, 'revoked', 5), 'after the revocation of all roles, the login cannot append');
      await denied(publish(user, 'revoked', 6), 'nor publish');
      await denied(read(user, appended), 'nor read');
      await denied(user.query('SELECT\n  COUNT(*)\nFROM\n  log;'), 'nor read a table directly');
      const executable = (await client.query("SELECT\n  pg_catalog.array_agg(routine.oid::REGPROCEDURE::TEXT ORDER BY routine.oid::REGPROCEDURE::TEXT) AS names\nFROM\n  pg_catalog.pg_proc AS routine\nWHERE\n  routine.pronamespace = 'public'::REGNAMESPACE\n  AND pg_catalog.has_function_privilege('qa_acl_revoked', routine.oid, 'EXECUTE')\n  AND NOT pg_catalog.has_function_privilege('public', routine.oid, 'EXECUTE');")).rows[0].names;
      assert.equal(executable, null, `nor execute any other public entry point: ${executable}`);
    }
    console.log('Role logins passed: each login has the capabilities of its roles, until a revocation');
  }
  finally
  {
    await Promise.allSettled(logins.map(connection => connection.end()));
  }
}
