import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { readLineage } from './lineage.js';
import { pendingBuildSettings } from './render.js';
import { connectionOptions, convertText, defaultsEnv, defaultValue, eventKinds, eventName, findConfigFile, loadSettings, reportParameters, settingBody, settingKeys, valueProblem, variableName } from './settings.js';
import { planUpgrade } from './upgrade.js';

// The commands of make config and make config-init (RFC 0058). The Makefile runs them through
// npm run config, and ./config runs the Makefile.
// - apply: appends one event for each setting of an event kind whose value differs from the
//   database, all in one transaction. Then it reports each build setting, and each server and
//   database parameter, that differs from the config.
// - upgrade: replaces each routine whose definition in the database is not the one that the build
//   gives, all in one transaction (make upgrade).
// - init: asks one question for each key, and writes config.<env>.json.
// - get <key>: prints one value, for a make target.
// - env: prints the PROCESS keys as shell variables, for the targets that run Docker Compose.

const root = process.cwd();

function parseArguments(argv)
{
  const [command = 'apply', ...rest] = argv;
  // The named environment: --env, else EVENTLOG_ENV. With no name, the commands use local, but
  // x-local-default does not apply (RFC 0058, review round 3).
  const options = { command, env: process.env.EVENTLOG_ENV || '', positional: [], terminal: false };
  for (let index = 0; index < rest.length; index++)
  {
    const argument = rest[index];
    if (argument === '--env') options.env = rest[++index] ?? '';
    else if (argument.startsWith('--env=')) options.env = argument.slice('--env='.length);
    // For the tests only: the wizard acts as on a terminal, also when stdin is a pipe.
    else if (argument === '--terminal') options.terminal = true;
    else options.positional.push(argument);
  }
  return options;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The setup password of the local container when pg.setup_password has no value: generated
// once, and kept in .local/, which git ignores. The container uses it only when it makes a new
// database, and make config uses it to connect in the local environment.
function localSetupPassword()
{
  const path = join(root, '.local', 'setup-password');
  if (existsSync(path)) return readFileSync(path, 'utf8').trim();
  mkdirSync(join(root, '.local'), { recursive: true, mode: 0o700 });
  const password = randomBytes(24).toString('base64url');
  writeFileSync(path, `${password}\n`, { mode: 0o600 });
  return password;
}

// The connection of make config and make upgrade. In the local environment without pg.login, it is
// the setup login of the local container. Elsewhere pg.login or pg.url must name a login with the
// permission roles of the command.
function configConnection(env, values, roles)
{
  const options = connectionOptions(values);
  if (values['pg.url'] || values['pg.login'] !== null) return options;
  if (env !== 'local') throw new Error(`set pg.login, or pg.url, to a login with ${roles}`);
  return { ...options, user: values['pg.setup_login'], password: values['pg.setup_password'] ?? localSetupPassword() };
}

async function apply(env, named)
{
  const { values, file } = loadSettings({ env: named });
  console.log(`config: environment ${env}, ${file ? `file ${file}` : 'no config file'}`);
  const client = new pg.Client({ ...configConnection(env, values, 'writer_setting'), application_name: 'eventlog-config' });
  await client.connect();
  try
  {
    await client.query("BEGIN;");
    const current = new Map((await client.query("SELECT\n  setting,\n  value\nFROM\n  system_settings_read ();")).rows.map(row => [row.setting, row.value]));
    const changed = [];
    try
    {
      for (const { key, spec } of settingKeys())
      {
        if (!eventKinds.includes(spec['x-kind']) || (current.has(key) && same(current.get(key), values[key]))) continue;
        await client.query("CALL system_settings_change_with_retry (event => $1, event_body => $2::JSONB, event_id => NULL);", [eventName(key), JSON.stringify(settingBody(key, spec, values[key]))]);
        changed.push(`${key} = ${JSON.stringify(values[key])}`);
      }
      await client.query("COMMIT;");
    }
    catch (error)
    {
      await client.query("ROLLBACK;");
      throw error;
    }
    console.log(changed.length ? `config: applied ${changed.length} runtime ${changed.length === 1 ? 'setting' : 'settings'}:\n  ${changed.join('\n  ')}` : 'config: the database has each runtime value already');
    // A build setting is a part of the definitions, so make config only reports a value that
    // waits for an upgrade. Each login can read the definitions.
    pendingBuildSettings(await routineBodies(client), values).forEach(line => console.log(`config: ${line}`));
    // The server and database parameters change only with the image, the RDS parameter group or
    // the setup administrator, so make config only reports them. The changes are committed, so
    // the report never fails the command. pg_settings has no row for a parameter that the login
    // cannot read, such as cron.database_name for a login that is not a superuser: then the
    // report says so, and the command still succeeds.
    try
    {
      reportParameters(await readParameters(client), values).forEach(line => console.log(`config: ${line}`));
    }
    catch (error)
    {
      console.log(`config: cannot read the server parameters: ${error.message}`);
    }
  }
  finally
  {
    await client.end();
  }
}

// The body of each routine of the database. Each login can read them.
async function routineBodies(client)
{
  const { rows } = await client.query("SELECT\n  p.proname,\n  p.prosrc\nFROM\n  pg_catalog.pg_proc AS p\nWHERE\n  p.pronamespace = 'public'::REGNAMESPACE;");
  return new Map(rows.map(row => [row.proname, row.prosrc]));
}

// The rows of one read of the structure events. The highest row limit is a build setting, and
// this value is never above it.
const pageRows = 1000;

// The structure events of the database, in the order of their IDs, through the read entry points
// of reader_aggregate. The root of a structure event is the name of its object (RFC 0044).
async function structureEvents(client)
{
  const events = [];
  for (let after = null, more = true; more;)
  {
    const roots = (await client.query("SELECT\n  r.root\nFROM\n  aggregate_read_roots (aggregate => 'system derived behavior', after_root => $1, row_limit => $2) AS r;", [after, pageRows])).rows;
    for (const { root: name } of roots)
    {
      const { rows } = await client.query("SELECT\n  e.event_id,\n  e.event,\n  e.event_body AS body\nFROM\n  aggregate_read_events (aggregate => 'system derived behavior', root => $1, row_limit => $2) AS e;", [name, pageRows]);
      if (rows.length === pageRows) throw new Error(`${name} has ${pageRows} structure events or more, so its last definition is not known`);
      events.push(...rows);
    }
    more = roots.length === pageRows;
    after = roots.at(-1)?.root ?? null;
  }
  return events.sort((a, b) => BigInt(a.event_id) < BigInt(b.event_id) ? -1 : 1);
}

// Replaces the routines that differ from the build, one "routine replaced" event for each, in one
// transaction. Each reason to stop comes before the first event, so a refused upgrade changes
// nothing (RFC 0058, "The upgrade step").
async function upgrade(env, named)
{
  const { values, sources, file } = loadSettings({ env: named });
  console.log(`upgrade: environment ${env}, ${file ? `file ${file}` : 'no config file'}`);
  const client = new pg.Client({ ...configConnection(env, values, 'deriver_log, reader_aggregate and writer_setting'), application_name: 'eventlog-upgrade' });
  await client.connect();
  try
  {
    await client.query("BEGIN;");
    try
    {
      // A second upgrade waits here, then reads the definitions that the first one wrote.
      await client.query("SELECT\n  pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('eventlog:upgrade'), 0);");
      const plan = planUpgrade({
        lineage: readLineage(fileURLToPath(new URL('../../lineage/', import.meta.url)), values),
        stored: await structureEvents(client),
        bodies: await routineBodies(client),
        runtimeValues: new Map((await client.query("SELECT\n  setting,\n  value\nFROM\n  system_settings_read ();")).rows.map(row => [row.setting, row.value])),
        settings: values,
        sources,
      });
      if (plan.problems.length) throw new Error(`the upgrade stops, and changes nothing:\n  ${plan.problems.join('\n  ')}`);
      for (const body of plan.routines)
      {
        await client.query("CALL log_insert_with_retry ('system derived behavior', $1, 'routine replaced', '1.0', $2::JSONB, NULL);", [body.name, JSON.stringify(body)]);
      }
      await client.query("COMMIT;");
      plan.notes.forEach(line => console.log(`upgrade: ${line}`));
      plan.changes.forEach(line => console.log(`upgrade: ${line}`));
      console.log(plan.routines.length ? `upgrade: replaced ${plan.routines.length} ${plan.routines.length === 1 ? 'routine' : 'routines'}:\n  ${plan.routines.map(({ name }) => name).join('\n  ')}` : 'upgrade: the database has each definition already');
    }
    catch (error)
    {
      await client.query("ROLLBACK;");
      throw error;
    }
  }
  finally
  {
    await client.end();
  }
}

// The parameters of the SERVER keys, the DATABASE keys and pg_cron, as the login sees them.
async function readParameters(client)
{
  const names = settingKeys().filter(({ spec }) => spec['x-kind'] === 'SERVER' || spec['x-kind'] === 'DATABASE').map(({ spec }) => spec['x-parameter']);
  const { rows } = await client.query("SELECT\n  s.name,\n  s.setting\nFROM\n  pg_catalog.pg_settings AS s\nWHERE\n  s.name = ANY ($1::TEXT[]);", [[...names, 'cron.database_name']]);
  const [{ database }] = (await client.query("SELECT\n  pg_catalog.current_database() AS database;")).rows;
  return { database, settings: new Map(rows.map(row => [row.name, row.setting])) };
}

function describeRange(spec)
{
  if (spec.enum) return `one of ${spec.enum.join(', ')}`;
  const types = [spec.type].flat().filter(type => type !== 'object' && type !== 'null');
  if (types.includes('integer')) return `an integer from ${spec.minimum} to ${spec.maximum}`;
  if (types.includes('boolean')) return 'true or false';
  return spec['x-secret'] ? 'a text, or file:<path> for a file that holds it' : 'a text';
}

async function init(env, named, terminal)
{
  const path = join(root, `config.${env}.json`);
  const existing = findConfigFile(env, root);
  if (existing && existing !== path) throw new Error(`${existing} exists. The wizard writes JSON, so remove that file first, or edit it.`);
  const environment = process.env;
  let muted = false;
  // A secret is never shown. On a terminal, readline writes each typed character to its output,
  // so the output drops all text while the wizard asks for a secret. A replaced _writeToOutput
  // has no effect on the interface of readline/promises (RFC 0058, review round 2).
  // The stream decides at the time of each write and reports it done at once, so a write that
  // readline makes before a secret question is never held until the mute ends (review round 3).
  const output = new Writable({
    write(chunk, encoding, done)
    {
      if (!muted) process.stdout.write(chunk, encoding);
      done();
    },
  });
  output.columns = process.stdout.columns;
  // historySize 0: readline keeps no answer, so no secret stays in its history (review round 3).
  const lines = createInterface({ input: process.stdin, output, terminal: terminal || Boolean(process.stdin.isTTY), historySize: 0 });
  const ask = async (question, hidden) =>
  {
    if (!hidden) return (await lines.question(question)).trim();
    process.stdout.write(question);
    muted = true;
    try
    {
      return (await lines.question('')).trim();
    }
    finally
    {
      muted = false;
      process.stdout.write('\n');
    }
  };
  try
  {
    if (existing && !/^y(es)?$/iu.test(await ask(`${path} exists. Replace it? [y/N] `, false))) return;
    const written = { $schema: './config.schema.json' };
    for (const { key, object, section, name, spec } of settingKeys())
    {
      const variable = variableName(key);
      const secret = Boolean(spec['x-secret']);
      let fallback, from, fallbackProblem = null;
      if (secret && environment[`${variable}_FILE`])
      {
        fallback = { file: environment[`${variable}_FILE`] };
        from = `${variable}_FILE`;
      }
      else if (environment[variable] !== undefined && environment[variable] !== '')
      {
        // A variable of the wrong type does not stop the wizard: an empty answer gets the
        // problem and the question again (review round 12).
        try
        {
          fallback = convertText(key, spec, environment[variable]);
        }
        catch (error)
        {
          fallback = environment[variable];
          fallbackProblem = error.message;
        }
        from = variable;
      }
      else
      {
        fallback = defaultValue({ object, section, name, spec }, named);
        from = 'the default';
      }
      const shown = fallback === null ? 'no value' : secret ? 'hidden' : JSON.stringify(fallback);
      const timing = object === 'build' ? ' A build setting: the setup of a new database or make upgrade applies it.' : '';
      console.log(`\n${key}: ${spec.description}${timing}\n  ${describeRange(spec)}. Empty input: ${shown}, from ${from}.`);
      let value;
      for (;;)
      {
        const answer = await ask(`  ${key} > `, secret);
        let problem;
        try
        {
          if (answer === '' && fallbackProblem) throw new Error(fallbackProblem);
          if (answer === '') value = fallback;
          else if (secret && answer.startsWith('file:')) value = { file: answer.slice('file:'.length) };
          else value = convertText(key, spec, answer);
          problem = value !== null && typeof value === 'object'
            ? existsSync(resolve(root, value.file)) ? null : `${key}: the file ${value.file} does not exist`
            : valueProblem(key, spec, value);
        }
        catch (error)
        {
          problem = error.message;
        }
        if (!problem) break;
        console.log(`  ${problem}. Try again.`);
      }
      if (!same(value, defaultValue({ object, section, name, spec }, named))) ((written[object] ??= {})[section] ??= {})[name] = value;
    }
    // The file can hold a secret, so only its owner can read it.
    // The mode of writeFileSync applies only to a new file, so an existing file becomes private
    // before the secret is written into it (review round 3).
    if (existsSync(path)) chmodSync(path, 0o600);
    writeFileSync(path, `${JSON.stringify(written, null, 2)}\n`, { mode: 0o600 });
    console.log(`\nconfig: wrote ${path}. Apply it with ./config --env=${env}.`);
  }
  finally
  {
    lines.close();
  }
}

// get never prints a secret: only env prints the PROCESS keys, for the shell of a make target
// (RFC 0058, review round 5).
function get(env, key)
{
  const entry = settingKeys().find(each => each.key === key);
  if (!entry) throw new Error(`${key} is not a key of config.schema.json`);
  if (entry.spec['x-secret']) throw new Error(`${key} is a secret, so get does not print it`);
  const { values } = loadSettings({ env, select: entry => entry.key === key });
  console.log(values[key] ?? '');
}

// The PROCESS keys as shell variables, for the targets that run Docker Compose. Without a
// setup password, the local container gets the generated one of localSetupPassword.
function printEnvironment(env)
{
  const { values } = loadSettings({ env, select: entry => entry.spec['x-kind'] === 'PROCESS' });
  values['pg.setup_password'] ??= localSetupPassword();
  for (const [key, value] of Object.entries(values))
  {
    if (value !== null) console.log(`export ${variableName(key)}='${String(value).replaceAll("'", "'\\''")}'`);
  }
}

try
{
  const { command, env: named, positional, terminal } = parseArguments(process.argv.slice(2));
  const env = named || 'local';
  // The QA build uses this name for the defaults only, so no config file of it can exist.
  if (['apply', 'init', 'upgrade'].includes(command) && env === defaultsEnv) throw new Error(`the environment ${defaultsEnv} holds only config.default.json. Use another name.`);
  if (command === 'apply') await apply(env, named);
  else if (command === 'upgrade') await upgrade(env, named);
  else if (command === 'init') await init(env, named, terminal);
  else if (command === 'get') get(named, positional[0] ?? '');
  else if (command === 'env') printEnvironment(named);
  else throw new Error(`unknown command ${command}. Use apply, upgrade, init, get <key> or env.`);
}
catch (error)
{
  console.error(`${process.argv[2] === 'upgrade' ? 'upgrade' : 'config'}: ${error.message}`);
  process.exitCode = 1;
}
