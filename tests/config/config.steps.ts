import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { inject } from 'vitest';
import { eventName, settingKeys } from '../../src/config/settings.js';
import { After, Given, QuickPickleWorld, Then, When, setWorldConstructor, type DataTable, type DocString } from 'quickpickle';

const repository = resolve(import.meta.dirname, '../..');
const cli = resolve(repository, 'src/config/cli.js');

interface Outcome
{
  status: number | null;
  stdout: string;
  stderr: string;
}

// The objects, the sections and the keys of a config file.
type ConfigFile = Record<string, Record<string, Record<string, unknown>>>;

// The state of one scenario: a temporary root for its config files, its variables, and the
// outcome of its last command (RFC 0059).
export class ConfigWorld extends QuickPickleWorld
{
  root = mkdtempSync(join(tmpdir(), 'eventlog-config-'));
  variables: Record<string, string> = {};
  outcome?: Outcome;
  // The last apply and its key, so "applies again" repeats it.
  applied?: { login: string; env: string };
  appliedKey = '';
  eventsBefore = 0;

  // The variables of a process: those of the machine without each EVENTLOG_ variable, then those
  // of the scenario. Thus a config of the developer does not change a result. The variables of a
  // calling make go too: make check ENV=staging exports ENV, and its MAKEFLAGS carry ENV=staging
  // to each make below it. A plan adds MAKEFLAGS=n again.
  environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv
  {
    const fromMake = new Set(['ENV', 'MAKEFLAGS', 'MFLAGS', 'MAKELEVEL']);
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('EVENTLOG_') && !fromMake.has(name)));
    return { ...clean, ...this.variables, ...extra };
  }

  file(name: string): ConfigFile
  {
    const path = join(this.root, name);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  }

  writeFile(name: string, values: ConfigFile): void
  {
    writeFileSync(join(this.root, name), `${JSON.stringify(values, null, 2)}\n`);
  }

  // A command of the CLI, from the temporary root.
  runCli(args: string[], extra: Record<string, string> = {}): Outcome
  {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: this.root, env: this.environment(extra), encoding: 'utf8', timeout: 60_000 });
    return this.outcome = { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  // A command of the repository: ./config or make. As a plan, MAKEFLAGS=n makes make print the
  // commands and run none of them.
  runRepository(command: string, plan: boolean): Outcome
  {
    const [program, ...args] = command.split(/\s+/u);
    const result = spawnSync(program === './config' ? resolve(repository, 'config') : program!, args, { cwd: repository, env: this.environment(plan ? { MAKEFLAGS: 'n' } : {}), encoding: 'utf8', timeout: 60_000 });
    return this.outcome = { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  get output(): string
  {
    assert.ok(this.outcome, 'no command ran');
    return `${this.outcome.stdout}${this.outcome.stderr}`;
  }
}

setWorldConstructor(ConfigWorld);

// The login of an apply, with its password of the test database (tests/sdk/database.ts).
function loginUrl(login: string): string
{
  const uri = new URL(inject('databaseUri'));
  uri.username = `sdk_${login}`;
  uri.password = 'qa-only';
  return uri.toString();
}

async function owner<T>(query: (client: pg.Client) => Promise<T>): Promise<T>
{
  const client = new pg.Client({ connectionString: inject('databaseUri') });
  await client.connect();
  try
  {
    return await query(client);
  }
  finally
  {
    await client.end();
  }
}

const settingEvents = (setting: string) => owner(async client => Number((await client.query("SELECT\n  pg_catalog.count(*) AS count\nFROM\n  log\nWHERE\n  aggregate = 'system setting'\n  AND root = $1;", [setting])).rows[0].count));

function apply(world: ConfigWorld, login: string, env: string): Outcome
{
  world.applied = { login, env };
  return world.runCli(['apply', '--env', env], { EVENTLOG_PG_URL: loginUrl(login), EVENTLOG_PG_SSLMODE: 'disable' });
}

// An apply leaves the values of its file in the shared database, so the configurator applies the
// defaults again after the scenario.
After(async (world: ConfigWorld) =>
{
  if (world.applied)
  {
    const reset = spawnSync(process.execPath, [cli, 'apply', '--env', 'qa-reset'], { cwd: world.root, env: world.environment({ EVENTLOG_PG_URL: loginUrl('configurator'), EVENTLOG_PG_SSLMODE: 'disable' }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(reset.status, 0, `the reset to the defaults failed: ${reset.stdout}${reset.stderr}`);
  }
  rmSync(world.root, { recursive: true, force: true });
});

// The section of a key in a config file, in the object that the schema gives the key.
function sectionOf(values: ConfigFile, key: string): Record<string, unknown>
{
  const entry = settingKeys().find(each => each.key === key);
  assert.ok(entry, `${key} is not a key of config.schema.json`);
  return ((values[entry.object] ??= {})[entry.section] ??= {});
}

const nameOf = (key: string) => key.split('.')[1]!;

const setIn = (values: ConfigFile, key: string, value: unknown) =>
{
  sectionOf(values, key)[nameOf(key)] = value;
  return values;
};

Given('the file {string} sets {string} to {int}', (world: ConfigWorld, file: string, key: string, value: number) =>
{
  world.writeFile(file, setIn(world.file(file), key, value));
});

Given('the file {string} sets {string} to the text {string}', (world: ConfigWorld, file: string, key: string, value: string) =>
{
  world.writeFile(file, setIn(world.file(file), key, value));
});

Given('the file {string} holds the text {string}', (world: ConfigWorld, file: string, text: string) =>
{
  writeFileSync(join(world.root, file), `${text}\n`);
});

Given('the file {string} holds:', (world: ConfigWorld, file: string, text: DocString) =>
{
  writeFileSync(join(world.root, file), `${text.toString()}\n`);
});

Given('the variable {string} is {string}', (world: ConfigWorld, name: string, value: string) =>
{
  world.variables[name] = value;
});

When('the operator runs {string} as a plan', (world: ConfigWorld, command: string) =>
{
  world.runRepository(command, true);
});

When('the operator runs {string}', (world: ConfigWorld, command: string) =>
{
  if (command.startsWith('config ')) world.runCli(command.split(/\s+/u).slice(1));
  else world.runRepository(command, false);
});

Then('the plan runs {string}', (world: ConfigWorld, command: string) =>
{
  assert.equal(world.outcome?.status, 0, world.output);
  assert.ok(world.output.split('\n').some(line => line.includes(command)), `the plan does not run "${command}":\n${world.output}`);
});

Then('the plan does not run {string}', (world: ConfigWorld, command: string) =>
{
  assert.ok(!world.output.includes(command), `the plan runs "${command}":\n${world.output}`);
});

// The target of the client of make config, with no database: a separate process loads the
// settings of the scenario and makes the client as make config does, then prints where the
// client would connect. node-postgres reads PGPORT when it makes the client (review round 8).
When('make config resolves its connection for the environment {string}', (world: ConfigWorld, env: string) =>
{
  const script = [
    "import { createRequire } from 'node:module';",
    `import { connectionOptions, loadSettings } from ${JSON.stringify(pathToFileURL(resolve(repository, 'src/config/settings.js')).href)};`,
    `const pg = createRequire(${JSON.stringify(pathToFileURL(resolve(repository, 'package.json')).href)})('pg');`,
    `const { values } = loadSettings({ env: ${JSON.stringify(env)} });`,
    'const client = new pg.Client(connectionOptions(values));',
    'console.log(JSON.stringify({ host: client.host, port: client.port, database: client.database }));',
  ].join('\n');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: world.root, env: world.environment(), encoding: 'utf8', timeout: 60_000 });
  world.outcome = { status: result.status, stdout: result.stdout, stderr: result.stderr };
});

Then('the connection goes to the host {string}, port {int} and database {string}', (world: ConfigWorld, host: string, port: number, database: string) =>
{
  assert.equal(world.outcome?.status, 0, world.output);
  assert.deepEqual(JSON.parse(world.outcome!.stdout), { host, port, database });
});

Then('the command prints {string}', (world: ConfigWorld, text: string) =>
{
  assert.ok(world.output.includes(text), `the output does not contain "${text}":\n${world.output}`);
});

Then('the command does not print {string}', (world: ConfigWorld, text: string) =>
{
  assert.ok(!world.output.includes(text), `the output contains "${text}":\n${world.output}`);
});

Then('the command prints a line {string}', (world: ConfigWorld, line: string) =>
{
  assert.ok(world.outcome!.stdout.split('\n').includes(line), `no line "${line}":\n${world.output}`);
});

Then('the command succeeds', (world: ConfigWorld) =>
{
  assert.equal(world.outcome?.status, 0, world.output);
});

Then('the command fails with a message that contains {string}', (world: ConfigWorld, text: string) =>
{
  assert.notEqual(world.outcome?.status, 0, `the command succeeded:\n${world.output}`);
  assert.ok(world.output.includes(text), `the output does not contain "${text}":\n${world.output}`);
});

// The output of env, read by a shell as make reads it (the SETTINGS macro of the Makefile).
Then('the shell reads {string} from the output as {string}', (world: ConfigWorld, name: string, value: string) =>
{
  const shell = spawnSync('sh', ['-c', `eval "$1" && printf '%s' "$${name}"`, 'sh', world.outcome!.stdout], { encoding: 'utf8' });
  assert.equal(shell.status, 0, shell.stderr);
  assert.equal(shell.stdout, value);
});

// The wizard asks one question for each key, and waits for its answer. An answer is written only
// after its question, because readline drops a line that comes before its question. A key with
// no row gets an empty answer. A key with more than one row gets its answers in order, one for
// each time that the wizard asks it. The key "replace" answers the question to replace a file.
// On a terminal, readline writes cursor codes after a prompt, so the match ignores them.
async function answerWizard(world: ConfigWorld, env: string, table: DataTable, terminal: boolean): Promise<void>
{
  const answers = new Map<string, string[]>();
  for (const { key, answer } of table.hashes()) answers.set(key!, [...answers.get(key!) ?? [], answer ?? '']);
  const args = [cli, 'init', '--env', env, ...terminal ? ['--terminal'] : []];
  const wizard = spawn(process.execPath, args, { cwd: world.root, env: world.environment(), stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', pending = '';
  wizard.stderr.on('data', chunk => stderr += chunk);
  wizard.stdout.on('data', chunk =>
  {
    stdout += chunk;
    pending += chunk;
    // The wizard ends after it writes the file. The end of stdin lets its process end.
    if (stdout.includes('config: wrote')) wizard.stdin.end();
    const question = pending.replace(/\u001b\[[0-9;]*[A-Za-z]/gu, '').match(/(?: {2}([a-z_]+\.[a-z_]+) > |Replace it\? \[y\/N\] )$/u);
    if (!question) return;
    pending = '';
    wizard.stdin.write(`${answers.get(question[1] ?? 'replace')?.shift() ?? ''}\n`);
  });
  const status = await new Promise<number | null>((done, fail) =>
  {
    const timer = setTimeout(() =>
    {
      wizard.kill();
      fail(new Error(`the wizard did not end:\n${stdout}${stderr}`));
    }, 60_000);
    wizard.on('close', code =>
    {
      clearTimeout(timer);
      done(code);
    });
  });
  world.outcome = { status, stdout, stderr };
  assert.equal(status, 0, world.output);
}

When('the operator answers the wizard for the environment {string}:', (world: ConfigWorld, env: string, table: DataTable) => answerWizard(world, env, table, false));

// readline writes each typed character only on a terminal, so this form proves that a secret is
// not shown (RFC 0058, review round 2).
When('the operator answers the wizard on a terminal for the environment {string}:', (world: ConfigWorld, env: string, table: DataTable) => answerWizard(world, env, table, true));

Then('the wizard printed {string} {int} times', (world: ConfigWorld, text: string, count: number) =>
{
  assert.equal(world.output.split(text).length - 1, count, world.output);
});

Then('the wizard did not print {string}', (world: ConfigWorld, text: string) =>
{
  assert.ok(!world.output.includes(text), `the wizard printed "${text}"`);
});

Then('the file {string} now sets {string} to {int}', (world: ConfigWorld, file: string, key: string, value: number) =>
{
  assert.equal(sectionOf(world.file(file), key)[nameOf(key)], value);
});

Then('the file {string} now sets {string} to the text {string}', (world: ConfigWorld, file: string, key: string, value: string) =>
{
  assert.equal(sectionOf(world.file(file), key)[nameOf(key)], value);
});

Then('only the owner can read the file {string}', (world: ConfigWorld, file: string) =>
{
  assert.equal(statSync(join(world.root, file)).mode & 0o777, 0o600);
});

Then('the file {string} does not set {string}', (world: ConfigWorld, file: string, key: string) =>
{
  assert.ok(!Object.hasOwn(sectionOf(world.file(file), key), nameOf(key)), `${file} sets ${key}`);
});

Given('the {word} applies with the file {string} that sets {string} to {int}', async (world: ConfigWorld, login: string, file: string, key: string, value: number) =>
{
  const env = /^config\.([a-z0-9-]+)\.json$/u.exec(file)?.[1];
  assert.ok(env, `${file} is not the JSON file of an environment`);
  world.writeFile(file, setIn(world.file(file), key, value));
  world.appliedKey = key;
  world.eventsBefore = await settingEvents(key);
  apply(world, login, env);
});

When('the configurator applies again', async (world: ConfigWorld) =>
{
  assert.ok(world.applied, 'no apply ran before');
  world.eventsBefore = await settingEvents(world.appliedKey);
  apply(world, world.applied.login, world.applied.env);
});

When('the key {string} is removed from {string}', (world: ConfigWorld, key: string, file: string) =>
{
  const values = world.file(file);
  delete sectionOf(values, key)[nameOf(key)];
  world.writeFile(file, values);
});

Then('the database has {int} more event(s) for setting {string}', async (world: ConfigWorld, count: number, setting: string) =>
{
  assert.equal(await settingEvents(setting) - world.eventsBefore, count);
});

Then('the database holds {int} for setting {string}', async (world: ConfigWorld, value: number, setting: string) =>
{
  const [row] = await owner(async client => (await client.query('SELECT\n  value\nFROM\n  system_settings\nWHERE\n  setting = $1;', [setting])).rows);
  assert.equal(row?.value, value);
});

// Two changes of runtime settings through the entry point, as make config does, in one transaction.
When('the configurator changes {string} to {int} and {string} to {int} in one transaction', async (world: ConfigWorld, first: string, one: number, second: string, two: number) =>
{
  const client = new pg.Client({ connectionString: loginUrl('configurator') });
  await client.connect();
  const change = (key: string, value: number) => client.query('CALL system_settings_change_with_retry (event => $1, event_body => $2::JSONB, event_id => NULL);', [eventName(key), JSON.stringify({ setting: key, value })]);
  try
  {
    await client.query('BEGIN;');
    await change(first, one);
    await change(second, two);
    await client.query('COMMIT;');
    world.outcome = { status: 0, stdout: '', stderr: '' };
  }
  catch (error)
  {
    await client.query('ROLLBACK;');
    world.outcome = { status: 1, stdout: '', stderr: String(error) };
  }
  finally
  {
    await client.end();
  }
});

Then('the transaction fails, and the database holds {int} for {string} and {int} for {string}', async (world: ConfigWorld, one: number, first: string, two: number, second: string) =>
{
  assert.equal(world.outcome?.status, 1, 'the transaction succeeded');
  assert.match(world.output, /does not match|validation|valid|maximum|59/u);
  const { rows } = await owner(client => client.query('SELECT\n  setting,\n  value\nFROM\n  system_settings\nWHERE\n  setting = ANY ($1::TEXT[]);', [[first, second]]));
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.setting, row.value])), { [first]: one, [second]: two });
});
