import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { inject } from 'vitest';
import { After, Then, When, type DataTable } from 'quickpickle';
import { startDatabase } from '../sdk/database.js';
import type { ConfigWorld } from './config.steps.js';

const repository = resolve(import.meta.dirname, '../..');

// The builds and the fixture database of a scenario.
interface Fixture
{
  builds: Map<string, string>[];
  container?: StartedPostgreSqlContainer;
  client?: pg.Client;
}

const fixtures = new WeakMap<ConfigWorld, Fixture>();

export function fixture(world: ConfigWorld): Fixture
{
  const known = fixtures.get(world) ?? { builds: [] };
  fixtures.set(world, known);
  return known;
}

// The build of make all, in the temporary root of the scenario. It reads sql/, lineage/ and the
// config files there, and writes build/ there, so build/ of the repository does not change.
export function runBuild(world: ConfigWorld, env: string): void
{
  for (const directory of ['sql', 'lineage']) cpSync(join(repository, directory), join(world.root, directory), { recursive: true });
  if (!existsSync(join(world.root, 'src'))) symlinkSync(join(repository, 'src'), join(world.root, 'src'));
  const result = spawnSync(process.execPath, [join(repository, 'build.js')], { cwd: world.root, env: world.environment({ EVENTLOG_ENV: env }), encoding: 'utf8', timeout: 60_000 });
  world.outcome = { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function buildFiles(world: ConfigWorld): Map<string, string>
{
  assert.equal(world.outcome?.status, 0, world.output);
  const init = join(world.root, 'build/init');
  const files = new Map(readdirSync(init).sort().map(file => [`init/${file}`, readFileSync(join(init, file), 'utf8')]));
  for (const file of ['config.build.json', 'postgresql.conf']) files.set(file, readFileSync(join(world.root, 'build', file), 'utf8'));
  return files;
}

export function client(world: ConfigWorld): pg.Client
{
  const { client } = fixture(world);
  assert.ok(client, 'the scenario has no fixture database');
  return client;
}

After(async (world: ConfigWorld) =>
{
  const { client, container } = fixture(world);
  await client?.end();
  await container?.stop();
});

When('the build runs (again )in the fixture root', (world: ConfigWorld) =>
{
  runBuild(world, 'qa');
  fixture(world).builds.push(buildFiles(world));
});

When('the build of the environment {string} runs in the fixture root', (world: ConfigWorld, env: string) => runBuild(world, env));

Then('the second build has the same files with the same text as the first', (world: ConfigWorld) =>
{
  const [first, second] = fixture(world).builds;
  assert.ok(first && second, 'the scenario needs two builds');
  assert.ok(first.has('init/9-lineage.sql'), 'the build has the lineage');
  assert.deepEqual([...second.keys()], [...first.keys()]);
  assert.deepEqual([...second.keys()].filter(file => second.get(file) !== first.get(file)), []);
});

When('a fixture database starts from the build of the environment {string}', async (world: ConfigWorld, env: string) =>
{
  runBuild(world, env);
  assert.equal(world.outcome?.status, 0, world.output);
  const known = fixture(world);
  known.container = await startDatabase(join(world.root, 'build/init'));
  known.client = new pg.Client({ connectionString: known.container.getConnectionUri() });
  await known.client.connect();
  await known.client.query("CALL log_insert_with_retry ('system contract', NULL, 'contract registered', '1.0', '{\"aggregate\":\"qa build\",\"event\":\"created\",\"schema\":{}}'::JSONB, NULL);");
});

// The definitions of the routines, without those of an extension.
export async function definitions(database: pg.Client): Promise<Map<string, string>>
{
  const { rows } = await database.query("SELECT\n  p.proname AS name,\n  pg_catalog.pg_get_functiondef(p.oid) AS definition\nFROM\n  pg_catalog.pg_proc AS p\n  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace\nWHERE\n  n.nspname = 'public'\n  AND p.prokind IN ('f', 'p')\n  AND NOT EXISTS\n  (\n    SELECT\n    FROM\n      pg_catalog.pg_depend AS d\n    WHERE\n      d.objid = p.oid\n      AND d.classid = 'pg_catalog.pg_proc'::REGCLASS\n      AND d.deptype = 'e'\n  );");
  return new Map(rows.map(row => [row.name, row.definition]));
}

Then('only these definitions are different from the default database:', async (world: ConfigWorld, table: DataTable) =>
{
  const defaults = new pg.Client({ connectionString: inject('databaseUri') });
  await defaults.connect();
  try
  {
    const expected = await definitions(defaults);
    const actual = await definitions(client(world));
    assert.ok(expected.size > 100, `the default database has ${expected.size} routines`);
    assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
    assert.deepEqual([...actual.keys()].filter(name => actual.get(name) !== expected.get(name)).sort(), table.hashes().map(row => row.routine));
  }
  finally
  {
    await defaults.end();
  }
});

// The pause of the pacer is a pure function, so its values need no clock (SOP 0021).
Then('the pauses of the pacer after failures 1 to {int} are {string} seconds', async (world: ConfigWorld, failures: number, seconds: string) =>
{
  const { rows } = await client(world).query("SELECT\n  EXTRACT(EPOCH FROM consumer_queues_pace_pause (n))::DOUBLE PRECISION AS seconds\nFROM\n  pg_catalog.generate_series(1, $1::INTEGER) AS n\nORDER BY\n  n;", [failures]);
  assert.deepEqual(rows.map(row => row.seconds), seconds.split(',').map(Number));
});

const reads = {
  consumer_queue_read_ongoing: 'SELECT FROM consumer_queue_read_ongoing (row_limit => $1);',
  consumer_queue_read_unconfirmed: 'SELECT FROM consumer_queue_read_unconfirmed (row_limit => $1);',
  consumer_queue_read_unassigned: 'SELECT FROM consumer_queue_read_unassigned (row_limit => $1);',
  consumer_queue_read_dead_letters: 'SELECT FROM consumer_queue_read_dead_letters (row_limit => $1);',
  consumer_queue_read_expired: 'SELECT FROM consumer_queue_read_expired (row_limit => $1);',
  consumer_queue_read_consumers: 'SELECT FROM consumer_queue_read_consumers (row_limit => $1);',
  aggregate_read_roots: "SELECT FROM aggregate_read_roots (aggregate => 'qa build', row_limit => $1);",
  aggregate_read_events: "SELECT FROM aggregate_read_events (aggregate => 'qa build', root => '1', row_limit => $1);",
};

Then('each list read accepts a row limit of {int}, and refuses {int} with the message {string}', async (world: ConfigWorld, accepted: number, refused: number, message: string) =>
{
  for (const [name, read] of Object.entries(reads))
  {
    await client(world).query(read, [accepted]);
    await assert.rejects(client(world).query(read, [refused]), { code: '22023', message }, name);
  }
});

const batches = {
  log_insert_batch_with_retry: "CALL log_insert_batch_with_retry ('qa build', $1::TEXT[], 'created', '1.0', $2::JSONB[], NULL);",
  log_insert_and_queue_batch_with_retry: "CALL log_insert_and_queue_batch_with_retry ('qa build', $1::TEXT[], 'created', '1.0', $2::JSONB[], NULL);",
  log_insert_and_queue_due_batch_with_retry: "CALL log_insert_and_queue_due_batch_with_retry ('qa build', $1::TEXT[], 'created', '1.0', $2::JSONB[], pg_catalog.array_fill(pg_catalog.now(), ARRAY[pg_catalog.cardinality($1::TEXT[])]), NULL, NULL);",
};

const batch = (count: number) => [Array.from({ length: count }, (_, index) => String(index)), Array.from({ length: count }, () => '{}')];

const eventCount = async (world: ConfigWorld) => Number((await client(world).query("SELECT\n  pg_catalog.count(*) AS count\nFROM\n  log\nWHERE\n  aggregate = 'qa build';")).rows[0].count);

Then('each batch entry point appends a batch of {int} events', async (world: ConfigWorld, count: number) =>
{
  for (const [name, call] of Object.entries(batches))
  {
    const before = await eventCount(world);
    await client(world).query(call, batch(count));
    assert.equal(await eventCount(world) - before, count, name);
  }
});

Then('each batch entry point refuses a batch of {int} events with the message {string}, and appends nothing', async (world: ConfigWorld, count: number, message: string) =>
{
  const before = await eventCount(world);
  for (const [name, call] of Object.entries(batches)) await assert.rejects(client(world).query(call, batch(count)), { code: '54000', message }, name);
  assert.equal(await eventCount(world), before);
});

// A body with a text of the length that gives the size of the JSONB form. The text is not
// compressed, because the client sends it.
async function appendBody(world: ConfigWorld, bytes: number): Promise<void>
{
  const size = async (length: number) => Number((await client(world).query("SELECT\n  event_body_size ($1::JSONB) AS size;", [JSON.stringify('x'.repeat(length))])).rows[0].size);
  const text = 'x'.repeat(1000 + bytes - await size(1000));
  assert.equal(await size(text.length), bytes, 'the fixture body has the size of the step');
  await client(world).query("CALL log_insert_with_retry ('qa build', '1', 'created', '1.0', $1::JSONB, NULL);", [JSON.stringify(text)]);
}

Then('an append of a body of {int} bytes succeeds', async (world: ConfigWorld, bytes: number) => appendBody(world, bytes));

Then('an append of a body of {int} bytes fails with the message {string}', async (world: ConfigWorld, bytes: number, message: string) =>
{
  const before = await eventCount(world);
  await assert.rejects(appendBody(world, bytes), { code: '54000', message });
  assert.equal(await eventCount(world), before);
});

// The trigger counts each attempt in a sequence, which a rollback does not undo (SOP 0021, step
// 3). The pause is a lower bound on the server clock (step 6): the defaults pause 50 ms in all.
Then('an append that gets a lock timeout each time makes {int} attempts, with a pause of {int} ms or more', async (world: ConfigWorld, attempts: number, pause: number) =>
{
  await client(world).query('CREATE SEQUENCE qa_attempts;');
  await client(world).query("CREATE FUNCTION qa_raise ()\n  RETURNS TRIGGER\n  LANGUAGE plpgsql\n  SECURITY DEFINER\n  AS $$\nBEGIN\n  PERFORM\n    pg_catalog.nextval('public.qa_attempts');\n  RAISE EXCEPTION 'qa forced failure'\n    USING ERRCODE = '55P03';\nEND;\n$$;");
  await client(world).query("CREATE TRIGGER qa_raise\n  BEFORE INSERT ON log\n  FOR EACH ROW\n  WHEN (NEW.aggregate = 'qa build')\n  EXECUTE FUNCTION qa_raise ();");
  const clock = async () => Number((await client(world).query("SELECT\n  EXTRACT(EPOCH FROM pg_catalog.clock_timestamp()) * 1000 AS ms;")).rows[0].ms);
  const started = await clock();
  await assert.rejects(client(world).query("CALL log_insert_with_retry ('qa build', '1', 'created', '1.0', '{}'::JSONB, NULL);"), { code: '55P03', message: 'qa forced failure' });
  const elapsed = await clock() - started;
  const made = Number((await client(world).query('SELECT\n  last_value\nFROM\n  qa_attempts;')).rows[0].last_value);
  assert.equal(made, attempts);
  assert.ok(elapsed >= pause, `the append took ${elapsed} ms`);
});
