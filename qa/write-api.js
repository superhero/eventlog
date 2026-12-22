import assert from 'node:assert/strict';
import pg from 'pg';

// Exercise the public contract as an actual non-owner login, including transaction boundaries.
export async function validateWriteApi(owner, connectionUri)
{
  console.log('Write API: private helpers, raised failures, retries and caller transactions');
  // No client logs in as the owner, also after a structure event gave it a password: the owner
  // has a connection limit of 0 and an expired login (RFC 0049).
  await owner.query("ALTER ROLE owner_log PASSWORD 'qa-only';");
  try
  {
    const login = new URL(connectionUri);
    login.username = 'owner_log';
    login.password = 'qa-only';
    const client = new pg.Client({ connectionString: login.toString(), connectionTimeoutMillis: 5000 });
    await assert.rejects(client.connect(), error => ['28P01', '53300'].includes(error.code), 'no client logs in as the owner');
  }
  finally
  {
    await owner.query("ALTER ROLE owner_log PASSWORD NULL;");
  }
  const helpers = [
    "CALL log_insert('qa-private-api', '1', 'created', '1.0', '{}'::JSONB)",
    "CALL log_insert_and_queue('qa-private-api', '1', 'created', '1.0', '{}'::JSONB)",
  ];
  for (const role of ['writer_log', 'publisher_log'])
  {
    await owner.query(`SET ROLE ${role}`);
    try
    {
      for (const sql of helpers) await assert.rejects(owner.query(sql), { code: '42501' });
    }
    finally
    {
      await owner.query('RESET ROLE');
    }
  }
  await owner.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-private-api\",\"event\":\"created\",\"schema\":{\"type\":\"object\",\"required\":[\"order_id\"]}}'::JSONB);");
  await owner.query("INSERT INTO consumer_groups(consumer_group_name, aggregate_pattern, event_pattern, version_pattern) VALUES ('qa-private-api', 'qa-private-api', 'created', '1.0')");
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const writer = new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 });
  const operations = [
    ...['log_insert_with_retry', 'log_insert_and_queue_with_retry'].map(name => ({
      name, output: 'event_id',
      valid: `CALL ${name}(aggregate => 'qa-private-api', root => '1', event => 'created', version => '1.0', event_body => '{"order_id":1}'::JSONB, event_id => NULL)`,
      invalid: `CALL ${name}('qa-private-api', '1', 'created', '1.0', '{}'::JSONB, NULL)`,
      message: /invalid contract/,
      table: 'log', key: 'event_id', event: 'created',
    })),
  ];
  // A failure is raised to the caller as a normal error, and the server log records it
  // (ADR B03). Nothing in the error names a stored record.
  async function failedCall(operation, sql = operation.invalid)
  {
    const error = await writer.query(sql).then(() => null, raised => raised);
    assert.ok(error, 'a failed write raises');
    assert.match(error.code, /^[A-Z0-9]{5}$/);
    assert.doesNotMatch(error.hint ?? '', /Failure recorded/, 'the hint names no failure record');
    return { error };
  }
  try
  {
    await writer.connect();
    for (const sql of helpers) await assert.rejects(writer.query(sql), { code: '42501' });
    for (const operation of operations)
    {
      const autocommit = await failedCall(operation);
      assert.match(autocommit.error.message, operation.message);
      assert.equal(autocommit.error.code, 'XX000', 'a validation error keeps its SQLSTATE');
      // In an explicit transaction, the raise aborts the transaction and its earlier writes.
      await writer.query('BEGIN');
      const success = (await writer.query(operation.valid)).rows[0];
      assert.ok(success.event_id);
      await failedCall(operation);
      await writer.query('ROLLBACK');
      assert.equal((await owner.query('SELECT 1 FROM log WHERE event_id = $1', [success.event_id])).rowCount, 0, 'earlier writes roll back with the transaction');
      assert.ok((await writer.query(operation.valid)).rows[0].event_id, 'a successful write returns its event_id');
    }
    // Reject queue insertion after the event was written: both must roll back inside the wrapper.
    await owner.query("ALTER TABLE consumer_queues ADD CONSTRAINT qa_write_api_reject_queue CHECK (consumer_group_name <> 'qa-private-api') NOT VALID");
    try
    {
      const { error } = await failedCall(operations[1], operations[1].valid);
      assert.equal(error.code, '23514');
      assert.equal(error.constraint, 'qa_write_api_reject_queue');
      const events = await owner.query("SELECT COUNT(*)::INTEGER AS count FROM log WHERE aggregate = 'qa-private-api'");
      assert.equal(events.rows[0].count, 2, 'queue rejection rolls back the attempted event');
    }
    finally
    {
      await owner.query('ALTER TABLE consumer_queues DROP CONSTRAINT qa_write_api_reject_queue');
    }
    const invalid = await failedCall(operations[0], "CALL log_insert_with_retry('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-private-api\",\"event\":\"invalid\",\"schema\":{\"type\":\"not-a-type\"}}'::JSONB, NULL)");
    assert.match(invalid.error.message, /invalid schema/, 'an unusable contract is raised');
    await validateRetries(owner, writer, operations[0], failedCall);
    const invalidSchemas = await owner.query("SELECT 1 FROM contract WHERE aggregate = 'qa-private-api' AND event = 'invalid'");
    assert.equal(invalidSchemas.rowCount, 0);
    await validateRoleSeparation(owner, connectionUri);
    await validateRolledBackRegistration(owner);
    await validateSessionIsolation(owner, connectionUri);
    await validateRoutesUnderRepeatableRead(owner, connectionUri);
    await validateRegistrationIsolation(connectionUri);
    await validateIdempotentAppends(owner, connectionUri);
    console.log('Write API passed: helper denial, raised failures, retries, queue atomicity, role separation, session isolation, routes under REPEATABLE READ and idempotent appends');
  }
  finally
  {
    await writer.end();
  }
}

// Writers append, publishers publish, and only derivers append derived behavior. Both may append system events, and each event records its login.
async function validateRoleSeparation(owner, connectionUri)
{
  const login = name =>
  {
    const uri = new URL(connectionUri);
    uri.username = name;
    return new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 });
  };
  const writer = login('qa_writer_only');
  const publisher = login('qa_publisher_only');
  const reader = login('qa_reader_only');
  const deriver = login('qa_deriver_only');
  const behavior = "'{\"name\":\"qa_derived\",\"definition\":\"CREATE TABLE qa_derived (n INTEGER)\"}'::JSONB";
  const subscription = "'{\"consumer_group_name\":\"qa-roles\",\"aggregate\":\"qa-private-api\",\"event\":\"created\",\"version\":\"1.0\"}'::JSONB";
  try
  {
    await writer.connect();
    await publisher.connect();
    await assert.rejects(writer.query("CALL log_insert_and_queue_with_retry('qa-private-api', '1', 'created', '1.0', '{\"order_id\":1}'::JSONB, NULL)"), { code: '42501' }, 'writers cannot publish');
    const denied = await publisher.query("CALL log_insert_with_retry('qa-private-api', '1', 'created', '1.0', '{\"order_id\":1}'::JSONB, NULL)").then(() => null, error => error);
    assert.equal(denied?.code, '42501', 'publishers cannot append to domain aggregates');
    for (const [client, name] of [[writer, 'qa_writer_only'], [publisher, 'qa_publisher_only']])
    {
      const system = (await client.query(`CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group subscription registered', '1.0', ${subscription}, NULL);`)).rows[0];
      assert.ok(system.event_id, `${name} can append system events`);
      const author = (await owner.query('SELECT pg_session_user FROM log WHERE event_id = $1', [system.event_id])).rows[0];
      assert.equal(author.pg_session_user, name, 'events record the login that appended them');
      await client.query(`CALL log_insert_with_retry ('system consumer coordination', 'qa-roles', 'consumer group subscription removed', '1.0', ${subscription}, NULL);`);
      const schema = (await client.query(`CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{"aggregate":"qa-roles","event":"${name}","schema":{}}'::JSONB, NULL);`)).rows[0];
      assert.ok(schema.event_id, `${name} can register a contract`);
    }
    const published = (await publisher.query("CALL log_insert_and_queue_with_retry('qa-private-api', '1', 'created', '1.0', '{\"order_id\":2}'::JSONB, NULL)")).rows[0];
    assert.ok(published.event_id, 'publishers can publish');
    await reader.connect();
    const read = await reader.query('SELECT event, event_body FROM event_read($1)', [published.event_id]);
    assert.deepEqual(read.rows, [{ event: 'created', event_body: { order_id: 2 } }], 'readers read an event by its ID');
    await assert.rejects(reader.query("CALL log_insert_with_retry('qa-private-api', '1', 'created', '1.0', '{\"order_id\":3}'::JSONB, NULL)"), { code: '42501' }, 'readers cannot append');
    for (const client of [writer, publisher]) await assert.rejects(client.query("SELECT\n  *\nFROM\n  event_read ($1);", [published.event_id]), { code: '42501' }, 'only readers read');
    for (const client of [writer, publisher]) await assert.rejects(client.query(`CALL log_insert_with_retry ('system derived behavior', 'qa_derived', 'table created', '1.0', ${behavior}, NULL);`), { code: '42501' }, 'only derivers append derived behavior');
    await deriver.connect();
    await assert.rejects(deriver.query(`CALL log_insert_and_queue_with_retry ('system derived behavior', 'qa_derived', 'table created', '1.0', ${behavior}, NULL);`), { code: '42501' }, 'derived behavior is not published');
    await deriver.query(`CALL log_insert_with_retry ('system derived behavior', 'qa_derived', 'table created', '1.0', ${behavior}, NULL);`);
    // The owner of the system, not the administrator, owns what a structure event creates (RFC 0049).
    const owned = (await owner.query("SELECT pg_catalog.pg_get_userbyid(relowner) = 'owner_log' AS by_owner FROM pg_catalog.pg_class WHERE relname = 'qa_derived'")).rows;
    assert.deepEqual(owned, [{ by_owner: true }], 'derived behavior runs as the owner');
  }
  finally
  {
    await Promise.allSettled([writer.end(), publisher.end(), reader.end(), deriver.end()]);
  }
}

// A rolled-back registration releases its version, so the next registration reuses the
// validator name. A session that used the rolled-back contract must not keep it.
async function validateRolledBackRegistration(owner)
{
  const register = schema => owner.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', jsonb_build_object('aggregate', 'qa-rolled-back', 'event', 'created', 'change', 'major', 'schema', $1::JSONB));", [JSON.stringify(schema)]);
  await owner.query('BEGIN');
  await register({ type: 'integer' });
  await owner.query("CALL log_insert ('qa-rolled-back', '1', 'created', '1.0', '1'::JSONB);");
  await owner.query('ROLLBACK');
  await register({ type: 'string' });
  await assert.rejects(owner.query("CALL log_insert ('qa-rolled-back', '1', 'created', '1.0', '1'::JSONB);"), /invalid contract/, 'the rolled-back contract no longer validates events');
  await owner.query("CALL log_insert ('qa-rolled-back', '1', 'created', '1.0', '\"text\"'::JSONB);");
  await owner.query('BEGIN');
  await owner.query('SAVEPOINT registration');
  await register({ type: 'integer', minimum: 10 });
  await owner.query("CALL log_insert ('qa-rolled-back', '1', 'created', '2.0', '10'::JSONB);");
  await owner.query('ROLLBACK TO SAVEPOINT registration');
  await register({ type: 'boolean' });
  await assert.rejects(owner.query("CALL log_insert ('qa-rolled-back', '1', 'created', '2.0', '10'::JSONB);"), /invalid contract/, 'a contract rolled back to a savepoint no longer validates events');
  await owner.query('ROLLBACK');
}

// Under REPEATABLE READ, a registration cannot see a contract that committed after its
// snapshot. It must fail and be retried, not store a subscription without the route
// (RFC 0038, ADR C02).
async function validateRoutesUnderRepeatableRead(owner, connectionUri)
{
  const late = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 });
  try
  {
    await late.connect();
    await late.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await late.query('SELECT 1');
    await owner.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-repeatable-read\",\"event\":\"created\",\"schema\":{}}'::JSONB);");
    const subscribe = "CALL log_insert ('system consumer coordination', 'qa-repeatable-read', 'consumer group subscription registered', '1.0', '{\"consumer_group_name\":\"qa-repeatable-read\",\"aggregate\":\"qa-repeatable-read\",\"event\":\"*\",\"version\":\"1.0\"}'::JSONB);";
    const error = await late.query(subscribe).then(() => null, failure => failure);
    await late.query('ROLLBACK');
    assert.equal(error?.code, '40001', 'a registration with an old snapshot fails with a serialization failure');
    await late.query(subscribe);
    const routes = await owner.query("SELECT 1 FROM consumer_group_routes WHERE consumer_group_name = 'qa-repeatable-read' AND aggregate = 'qa-repeatable-read'");
    assert.equal(routes.rowCount, 1, 'the retry routes the contract');
  }
  finally
  {
    await late.end();
  }
}

// A registration allocates its version from the log. The advisory lock does not renew an
// older snapshot, so a registration needs READ COMMITTED (RFC 0044). pgTAP runs each file in
// one transaction, so it cannot change the isolation level: this probe tests it.
async function validateRegistrationIsolation(connectionUri)
{
  const client = new pg.Client({ connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 });
  const register = "CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-isolation\",\"event\":\"created\",\"schema\":{}}'::JSONB, NULL);";
  try
  {
    await client.connect();
    for (const level of ['REPEATABLE READ', 'SERIALIZABLE'])
    {
      await client.query(`BEGIN ISOLATION LEVEL ${level};`);
      const error = await client.query(register).then(() => null, failure => failure);
      await client.query("ROLLBACK;");
      assert.equal(error?.code, '25000', `a registration under ${level} is rejected`);
      assert.match(error.message, /needs READ COMMITTED/);
    }
    await client.query(register);
  }
  finally
  {
    await client.end();
  }
}

// An idempotent append checks the root under the lock of the aggregate (RFC 0057, question 4).
// Two concurrent appends of one event to one new root store one event, and both get its ID.
// The check needs READ COMMITTED, which pgTAP cannot change, so this probe tests it (ADR C02).
async function validateIdempotentAppends(owner, connectionUri)
{
  const options = { connectionString: connectionUri, connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 };
  const first = new pg.Client(options);
  const second = new pg.Client(options);
  const append = client => client.query("CALL log_insert_with_retry ('qa-idempotent', 'race', 'requested', '1.0', '{}'::JSONB, NULL);");
  try
  {
    await owner.query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa-idempotent\",\"event\":\"requested\",\"idempotent\":true,\"schema\":{}}'::JSONB);");
    await Promise.all([first.connect(), second.connect()]);
    // The first append holds the lock of the aggregate until it commits, so the second waits,
    // and then finds the committed event.
    await first.query('BEGIN');
    const { event_id: appended } = (await append(first)).rows[0];
    const waiting = append(second);
    waiting.catch(() => undefined);
    await waitsForLock(owner, second.processID);
    await first.query('COMMIT');
    const { event_id: returned } = (await waiting).rows[0];
    assert.equal(returned, appended, 'a concurrent append of the same idempotent event returns the ID of the committed one');
    const stored = (await owner.query("SELECT\n  COUNT(*)::INTEGER AS count\nFROM\n  log\nWHERE\n  aggregate = 'qa-idempotent'\n  AND root = 'race';")).rows[0].count;
    assert.equal(stored, 1, 'two concurrent idempotent appends store one event');
    for (const level of ['REPEATABLE READ', 'SERIALIZABLE'])
    {
      await first.query(`BEGIN ISOLATION LEVEL ${level};`);
      const error = await append(first).then(() => null, failure => failure);
      await first.query("ROLLBACK;");
      assert.equal(error?.code, '25000', `an idempotent append under ${level} is rejected`);
      assert.match(error.message, /needs READ COMMITTED/);
    }
  }
  finally
  {
    await Promise.allSettled([first.end(), second.end()]);
  }
}

// Temporary tables come first in a caller's search path. They must not change what an entry
// point reads or writes (ADR C02).
async function validateSessionIsolation(owner, connectionUri)
{
  const uri = new URL(connectionUri);
  uri.username = 'qa_write_api';
  const caller = new pg.Client({ connectionString: uri.toString(), connectionTimeoutMillis: 5000, statement_timeout: 30_000, lock_timeout: 5000 });
  try
  {
    await caller.connect();
    await caller.query("CREATE TEMPORARY TABLE consumer_groups (consumer_group_name TEXT, aggregate TEXT, event TEXT, version TEXT);");
    await caller.query("INSERT INTO consumer_groups VALUES ('qa-redirected', 'qa-private-api', 'created', '1.0');");
    await caller.query("CREATE TEMPORARY TABLE consumer_group_routes (aggregate TEXT, event TEXT, version TEXT, consumer_group_name TEXT, aggregate_pattern TEXT, event_pattern TEXT, version_pattern TEXT);");
    await caller.query("INSERT INTO consumer_group_routes VALUES ('qa-private-api', 'created', '1.0', 'qa-redirected', '*', '*', '*');");
    await caller.query("CREATE TEMPORARY TABLE log (event_id NUMERIC, aggregate TEXT, event TEXT, version TEXT, event_body JSONB, pg_session_user NAME DEFAULT SESSION_USER);");
    const published = (await caller.query("CALL log_insert_and_queue_with_retry('qa-private-api', '1', 'created', '1.0', '{\"order_id\":9}'::JSONB, NULL)")).rows[0];
    assert.ok(published.event_id);
    const stored = await owner.query('SELECT 1 FROM log WHERE event_id = $1', [published.event_id]);
    assert.equal(stored.rowCount, 1, 'a temporary log table does not capture the event');
    const redirected = await owner.query("SELECT 1 FROM consumer_queues WHERE consumer_group_name = 'qa-redirected'");
    assert.equal(redirected.rowCount, 0, 'temporary consumer_groups and consumer_group_routes tables do not route the event');
    assert.equal((await caller.query('SELECT COUNT(*)::INTEGER AS count FROM log')).rows[0].count, 0, 'the caller keeps its own temporary table');
  }
  finally
  {
    await caller.end();
  }
}

// Waits until the connection with this process ID waits for an advisory lock. pg_locks is live
// in an open transaction of the observer. pg_stat_activity is not: a session reads it once in
// each transaction (SOP 0021). The limit only stops a hang.
async function waitsForLock(observer, pid)
{
  const by = Date.now() + 5000;
  for (;;)
  {
    const { rowCount } = await observer.query("SELECT\n  1\nFROM\n  pg_catalog.pg_locks\nWHERE\n  pid = $1\n  AND locktype = 'advisory'\n  AND NOT granted;", [pid]);
    if (rowCount > 0) return;
    assert.ok(Date.now() < by, `the connection ${pid} did not wait for a lock within 5 seconds`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

// A lock timeout is retried inside the entry point before it is raised (ADR B03). pgTAP counts
// the attempts (tests/pgtap/write-retry.sql), because an elapsed time does not count them (SOP
// 0021, step 6).
async function validateRetries(owner, writer, operation, failedCall)
{
  const aggregateLock = "SELECT pg_advisory_xact_lock(hashtextextended('qa-private-api', 0));";
  await writer.query('SET lock_timeout = 100');
  try
  {
    await owner.query('BEGIN');
    await owner.query(aggregateLock);
    const { error } = await failedCall(operation, operation.valid);
    assert.equal(error.code, '55P03', 'a lock that is never released is raised as a lock timeout');
    await owner.query('ROLLBACK');
    // The lock timeout of the connection (5000 ms) applies here. With 100 ms, the commit would
    // have to come within about 350 ms, also when the probe waits for a state.
    await writer.query('RESET lock_timeout');
    await owner.query('BEGIN');
    await owner.query(aggregateLock);
    const pending = writer.query(operation.valid);
    pending.catch(() => undefined);
    await waitsForLock(owner, writer.processID);
    await owner.query('COMMIT');
    const retried = (await pending).rows[0];
    assert.ok(retried.event_id, 'a lock released while the writer waits lets the write succeed');
  }
  finally
  {
    await owner.query('ROLLBACK').catch(() => undefined);
    await writer.query('RESET lock_timeout');
  }
}

