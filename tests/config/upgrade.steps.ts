import assert from 'node:assert/strict';
import { join } from 'node:path';
import pg from 'pg';
import { After, Given, Then, When } from 'quickpickle';
import { validateStructureReplay } from '../../qa/replay-structure.js';
import { startDatabase } from '../sdk/database.js';
import { client, definitions, fixture, runBuild } from './build.steps.js';
import type { ConfigWorld } from './config.steps.js';

// The logins of the fixture database, with the roles that the commands need and no other.
const roles = { upgrader: ['deriver_log', 'reader_aggregate', 'writer_setting'], configurator: ['writer_setting'] };

type FixtureLogin = keyof typeof roles;

// The state before the last upgrade, to prove that a refused or second upgrade changes nothing.
interface Before
{
  env: string;
  definitions: Map<string, string>;
  events: number;
}

const before = new WeakMap<ConfigWorld, Before>();
const created = new WeakMap<ConfigWorld, boolean>();
const others = new WeakMap<ConfigWorld, () => Promise<void>>();

After(async (world: ConfigWorld) => others.get(world)?.());

const eventCount = async (world: ConfigWorld) => Number((await client(world).query("SELECT\n  pg_catalog.count(*) AS count\nFROM\n  log\nWHERE\n  aggregate IN ('system derived behavior', 'system contract', 'system setting');")).rows[0].count);

// Runs a command of the CLI as a login of the fixture database.
async function run(world: ConfigWorld, command: string, login: FixtureLogin, env: string): Promise<void>
{
  if (!created.get(world)) for (const [name, granted] of Object.entries(roles)) await client(world).query(`CREATE ROLE qa_${name} LOGIN PASSWORD 'qa-only' IN ROLE ${granted.join(', ')};`);
  created.set(world, true);
  const uri = new URL(fixture(world).container!.getConnectionUri());
  uri.username = `qa_${login}`;
  uri.password = 'qa-only';
  world.runCli([command, '--env', env], { EVENTLOG_PG_URL: uri.toString(), EVENTLOG_PG_SSLMODE: 'disable' });
}

async function upgrade(world: ConfigWorld, login: FixtureLogin, env: string): Promise<void>
{
  before.set(world, { env, definitions: await definitions(client(world)), events: await eventCount(world) });
  await run(world, 'upgrade', login, env);
}

Given('the configurator applies the environment {string} to the fixture database', async (world: ConfigWorld, env: string) =>
{
  await run(world, 'apply', 'configurator', env);
  assert.equal(world.outcome?.status, 0, world.output);
});

When('the upgrader upgrades the fixture database to the environment {string}', async (world: ConfigWorld, env: string) => upgrade(world, 'upgrader', env));

When('the configurator upgrades the fixture database to the environment {string}', async (world: ConfigWorld, env: string) => upgrade(world, 'configurator', env));

When('the upgrader upgrades the fixture database again', async (world: ConfigWorld) => upgrade(world, 'upgrader', before.get(world)!.env));

Then('the second upgrade appended no event', async (world: ConfigWorld) =>
{
  assert.equal(world.outcome?.status, 0, world.output);
  assert.equal(await eventCount(world), before.get(world)!.events);
});

Then('the upgrade changed no definition and appended no event', async (world: ConfigWorld) =>
{
  assert.deepEqual(await definitions(client(world)), before.get(world)!.definitions);
  assert.equal(await eventCount(world), before.get(world)!.events);
});

const subscribe = (world: ConfigWorld, group: string, recovery: object) => client(world).query("CALL log_insert_with_retry ('system consumer coordination', $1, 'consumer group subscription registered', '1.0', $2::JSONB, NULL);", [group, JSON.stringify({ consumer_group_name: group, aggregate: 'qa build', event: 'created', version: '1.0', ...recovery })]);

Given('the group {string} subscribes with the mode {string} and the limit {int}', async (world: ConfigWorld, group: string, mode: string, limit: number) =>
{
  await subscribe(world, group, { recovery_mode: mode, recovery_limit: limit });
});

Given('the group {string} subscribes without a mode or a limit', async (world: ConfigWorld, group: string) =>
{
  await subscribe(world, group, {});
});

Then('the group {string} has the mode {string} and the limit {int}', async (world: ConfigWorld, group: string, mode: string, limit: number) =>
{
  const { rows } = await client(world).query('SELECT\n  recovery_mode AS mode,\n  recovery_limit AS limit\nFROM\n  consumer_groups\nWHERE\n  consumer_group_name = $1;', [group]);
  assert.deepEqual(rows, [{ mode, limit }]);
});

Then('work of a group with no matching subscription has the mode {string}', async (world: ConfigWorld, mode: string) =>
{
  const { rows } = await client(world).query("SELECT\n  r.recovery_mode AS mode\nFROM\n  consumer_group_recovery ('qa no match', '1'::NUMERIC) AS r;");
  assert.deepEqual(rows, [{ mode }]);
});

Then('the fixture database holds {int} for the setting {string}', async (world: ConfigWorld, value: number, setting: string) =>
{
  assert.deepEqual((await client(world).query('SELECT\n  value\nFROM\n  system_settings\nWHERE\n  setting = $1;', [setting])).rows, [{ value }]);
});

Then('the job {string} has the schedule {string}', async (world: ConfigWorld, job: string, schedule: string) =>
{
  assert.deepEqual((await client(world).query('SELECT\n  schedule\nFROM\n  cron.job\nWHERE\n  jobname = $1;', [job])).rows, [{ schedule }]);
});

// The text of connections_watch before 2026-12-25, when the two values were constants.
Given('its connection watcher is of an earlier release, with constants in place of its build settings', async (world: ConfigWorld) =>
{
  const source = (await client(world).query("SELECT\n  event_body ->> 'definition' AS definition\nFROM\n  log\nWHERE\n  aggregate = 'system derived behavior'\n  AND root = 'connections_watch';")).rows[0].definition as string;
  const definition = source.replace(/^CREATE PROCEDURE/mu, 'CREATE OR REPLACE PROCEDURE').replace("59 * INTERVAL '1 second'", "INTERVAL '59 seconds'").replace("600 * INTERVAL '1 second'", "INTERVAL '10 minutes'");
  assert.ok(definition.includes("INTERVAL '59 seconds'") && definition.includes("INTERVAL '10 minutes'"), 'the fixture routine has the constants');
  await client(world).query("CALL log_insert_with_retry ('system derived behavior', 'connections_watch', 'routine replaced', '1.0', $1::JSONB, NULL);", [JSON.stringify({ name: 'connections_watch', definition })]);
});

// A database from before 2026-12-25 has the contract, the event and the row of the setting, and
// consumer_group_recovery reads the row. The fixture gets them by the same private entry points.
Given('its closures read {string} at run time, and the operator set it to {string}', async (world: ConfigWorld, setting: string, value: string) =>
{
  const event = `${setting.replace(/[._]/gu, ' ')} changed`;
  await client(world).query("CALL log_insert ('system contract', NULL, 'contract registered', '1.0', $1::JSONB);", [JSON.stringify({ aggregate: 'system setting', event, schema: { type: 'object' } })]);
  await client(world).query("CALL log_insert ('system setting', $1, $2, '1.0', $3::JSONB);", [setting, event, JSON.stringify({ setting, value })]);
  const source = (await client(world).query("SELECT\n  event_body ->> 'definition' AS definition\nFROM\n  log\nWHERE\n  aggregate = 'system derived behavior'\n  AND root = 'consumer_group_recovery';")).rows[0].definition as string;
  const definition = source.replace(/^CREATE FUNCTION/mu, 'CREATE OR REPLACE FUNCTION').replace("END)], 'ACK_RECOVERY')", `END)], system_setting_value ('${setting}') #>> '{}')`);
  assert.ok(definition.includes('system_setting_value'), 'the fixture routine reads the setting');
  await client(world).query("CALL log_insert_with_retry ('system derived behavior', 'consumer_group_recovery', 'routine replaced', '1.0', $1::JSONB, NULL);", [JSON.stringify({ name: 'consumer_group_recovery', definition })]);
});

const routines = "SELECT\n  p.oid::REGPROCEDURE::TEXT AS routine,\n  pg_catalog.pg_get_functiondef(p.oid) AS definition,\n  p.proowner::REGROLE::TEXT AS owner,\n(\n    SELECT\n      pg_catalog.array_agg(a::TEXT ORDER BY a::TEXT)\n    FROM\n      pg_catalog.unnest(p.proacl) AS a\n) AS grants\nFROM\n  pg_catalog.pg_proc AS p\nWHERE\n  p.pronamespace = 'public'::REGNAMESPACE\n  AND p.prokind IN ('f', 'p')\nORDER BY\n  1;";

Then('each routine has the definition, the owner and the grants of a new database of the environment {string}', async (world: ConfigWorld, env: string) =>
{
  const { outcome } = world;
  runBuild(world, env);
  assert.equal(world.outcome?.status, 0, world.output);
  world.outcome = outcome;
  const container = await startDatabase(join(world.root, 'build/init'));
  others.set(world, async () =>
  {
    await container.stop();
  });
  const fresh = new pg.Client({ connectionString: container.getConnectionUri() });
  await fresh.connect();
  try
  {
    const expected = (await fresh.query(routines)).rows;
    assert.ok(expected.length > 100, `the new database has ${expected.length} routines`);
    assert.deepEqual((await client(world).query(routines)).rows, expected);
  }
  finally
  {
    await fresh.end();
  }
});

Then('a replay of the events gives the same structure, the same definitions and the same jobs', async (world: ConfigWorld) =>
{
  await validateStructureReplay(client(world));
});
