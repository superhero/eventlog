import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLineage } from '../src/config/lineage.js';
import { buildSettingReads, buildSettingsInDatabase, pendingBuildSettings, renderBuildSettings } from '../src/config/render.js';
import { convertText, defaults, eventName, findConfigFile, loadSettings, parseIni, settingBody, settingContract, settingKeys, variableName } from '../src/config/settings.js';
import { planUpgrade, significant, structureOf } from '../src/config/upgrade.js';
import { lockDiagnostics, settingsDiagnostics } from './settings.js';

// The loader of the settings (RFC 0058): the order of the sources, the formats, the error on two
// formats, the secrets in a file, and the conversion of a text. Each test has its own root.
const root = () => mkdtempSync(join(tmpdir(), 'eventlog-settings-'));
const spec = key => settingKeys().find(entry => entry.key === key).spec;
const lineage = readdirSync('lineage').filter(file => file.endsWith('.sql')).map(file => ({ file: `lineage/${file}`, source: readFileSync(`lineage/${file}`, 'utf8') }));

test('a value comes from the variable, then the config file, then the default', () =>
{
  const directory = root();
  assert.equal(loadSettings({ env: 'qa', environment: {}, root: directory }).values['pg.port'], 5432);
  writeFileSync(join(directory, 'config.qa.json'), JSON.stringify({ runtime: { pg: { port: 6432 } } }));
  const fromFile = loadSettings({ env: 'qa', environment: {}, root: directory });
  assert.equal(fromFile.values['pg.port'], 6432);
  assert.equal(fromFile.sources['pg.port'], join(directory, 'config.qa.json'));
  assert.equal(fromFile.values['pg.database'], 'eventlog', 'a key that the file does not have keeps its default');
  const fromVariable = loadSettings({ env: 'qa', environment: { EVENTLOG_PG_PORT: '7432' }, root: directory });
  assert.equal(fromVariable.values['pg.port'], 7432, 'the variable comes before the file, as an integer');
  assert.equal(fromVariable.sources['pg.port'], 'EVENTLOG_PG_PORT');
  assert.equal(loadSettings({ env: 'qa', environment: { EVENTLOG_PG_PORT: '' }, root: directory }).values['pg.port'], 6432, 'an empty variable is not set');
});

test('the YAML and INI formats give the same values, and two formats are an error', () =>
{
  const yaml = root();
  writeFileSync(join(yaml, 'config.qa.yaml'), '# yaml-language-server: $schema=./config.schema.json\nbuild:\n  limits:\n    batch_items: 500\nruntime:\n  pg:\n    port: 6432\n  portal:\n    insecure_cookie: true\n');
  const ini = root();
  writeFileSync(join(ini, 'config.qa.ini'), '; a comment\n[build.limits]\nbatch_items = 500\n\n[runtime.pg]\nport = 6432\n\n[runtime.portal]\ninsecure_cookie = true\n');
  for (const directory of [yaml, ini])
  {
    const { values } = loadSettings({ env: 'qa', environment: {}, root: directory });
    assert.equal(values['limits.batch_items'], 500);
    assert.equal(values['pg.port'], 6432);
    assert.equal(values['portal.insecure_cookie'], true);
  }
  writeFileSync(join(yaml, 'config.qa.json'), '{}');
  assert.throws(() => findConfigFile('qa', yaml), /more than one config file/u);
  assert.throws(() => loadSettings({ env: 'qa', environment: {}, root: yaml }), /more than one config file/u);
});

test('an environment name cannot name a path, and an unknown key is an error', () =>
{
  const directory = root();
  for (const env of ['../qa', 'QA', 'qa/x', '']) assert.throws(() => findConfigFile(env, directory), /must match/u);
  writeFileSync(join(directory, 'config.qa.json'), JSON.stringify({ runtime: { pg: { hots: 'x' } } }));
  assert.throws(() => loadSettings({ env: 'qa', environment: {}, root: directory }), /pg\.hots is not a key/u);
});

test('a value outside the range of its key is refused, with its source', () =>
{
  const directory = root();
  assert.throws(() => loadSettings({ env: 'qa', environment: { EVENTLOG_CONNECTION_WATCHER_INTERVAL_MS: '50' }, root: directory }), /less than 100 \(from EVENTLOG_CONNECTION_WATCHER_INTERVAL_MS\)/u);
  assert.throws(() => loadSettings({ env: 'qa', environment: { EVENTLOG_RECOVERY_DEFAULT_MODE: 'SOME_RECOVERY' }, root: directory }), /not one of/u);
  assert.throws(() => loadSettings({ env: 'qa', environment: { EVENTLOG_PG_PORT: 'many' }, root: directory }), /is not an integer/u);
  writeFileSync(join(directory, 'config.qa.json'), JSON.stringify({ runtime: { index_builder: { interval_seconds: 60 } } }));
  assert.throws(() => loadSettings({ env: 'qa', environment: {}, root: directory }), /more than 59/u);
});

test('a secret comes from its value, a file reference, an INI _file key or the _FILE variable', () =>
{
  const directory = root();
  writeFileSync(join(directory, 'password'), 'from-file\n');
  writeFileSync(join(directory, 'config.qa.json'), JSON.stringify({ runtime: { pg: { password: { file: 'password' } } } }));
  assert.equal(loadSettings({ env: 'qa', environment: {}, root: directory }).values['pg.password'], 'from-file', 'the line end of the file is not part of the secret');
  assert.equal(loadSettings({ env: 'qa', environment: { EVENTLOG_PG_PASSWORD: 'from-variable' }, root: directory }).values['pg.password'], 'from-variable');
  writeFileSync(join(directory, 'other'), 'from-variable-file');
  assert.equal(loadSettings({ env: 'qa', environment: { EVENTLOG_PG_PASSWORD_FILE: 'other', EVENTLOG_PG_PASSWORD: 'x' }, root: directory }).values['pg.password'], 'from-variable-file', 'the _FILE variable comes first');
  const ini = root();
  writeFileSync(join(ini, 'password'), 'from-ini-file');
  writeFileSync(join(ini, 'config.qa.ini'), '[runtime.pg]\npassword_file = password\n');
  assert.equal(loadSettings({ env: 'qa', environment: {}, root: ini }).values['pg.password'], 'from-ini-file');
  writeFileSync(join(ini, 'config.qa.ini'), '[runtime.pg]\nport_file = password\n');
  assert.throws(() => loadSettings({ env: 'qa', environment: {}, root: ini }), /port_file is not a key/u, 'only a secret key has a _file form');
});

test('select limits the keys, so the secret file of another key is not read', () =>
{
  const directory = root();
  writeFileSync(join(directory, 'config.qa.json'), JSON.stringify({ runtime: { pg: { password: { file: 'missing' } } } }));
  assert.throws(() => loadSettings({ env: 'qa', environment: {}, root: directory }), /ENOENT/u);
  const { values } = loadSettings({ env: 'qa', environment: {}, root: directory, select: ({ key }) => key === 'pg.database' });
  assert.deepEqual(values, { 'pg.database': 'eventlog' });
});

test('an INI text is converted by the type of its key', () =>
{
  assert.deepEqual(parseIni('[runtime.pg]\nhost = " db.example "\nport=5432\n'), { runtime: { pg: { host: ' db.example ', port: '5432' } } });
  assert.throws(() => parseIni('port = 5432\n'), /not in an \[object\.section\]/u);
  assert.throws(() => parseIni('[runtime.pg]\nnot a pair\n'), /expected \[object\.section\]/u);
  assert.equal(convertText('pg.port', spec('pg.port'), '5432'), 5432);
  assert.equal(convertText('portal.insecure_cookie', spec('portal.insecure_cookie'), 'false'), false);
  assert.equal(convertText('pg.login', spec('pg.login'), ''), null);
  assert.throws(() => convertText('portal.insecure_cookie', spec('portal.insecure_cookie'), 'yes'), /not a boolean/u);
});

test('the names, the contract and the body of a setting', () =>
{
  assert.equal(variableName('connection_watcher.interval_ms'), 'EVENTLOG_CONNECTION_WATCHER_INTERVAL_MS');
  assert.equal(variableName('pg.setup_login'), 'EVENTLOG_PG_SETUP_LOGIN');
  assert.equal(eventName('connection_watcher.interval_ms'), 'connection watcher interval changed');
  assert.equal(eventName('index_builder.interval_seconds'), 'index builder interval changed');
  const contract = settingContract('index_builder.interval_seconds', spec('index_builder.interval_seconds'));
  assert.deepEqual(contract.properties, { setting: { const: 'index_builder.interval_seconds' }, value: { type: 'integer', minimum: 1, maximum: 59 }, job: { const: 'index builder' } });
  assert.deepEqual(contract.required, ['setting', 'value', 'job']);
  assert.equal(contract.additionalProperties, false);
  assert.deepEqual(settingBody('connection_watcher.interval_ms', spec('connection_watcher.interval_ms'), 300), { setting: 'connection_watcher.interval_ms', value: 300 });
});

test('the lint check finds a key without a default, a default without a key, and an unknown read', () =>
{
  assert.deepEqual(settingsDiagnostics({ keys: settingKeys(), defaultValues: defaults, sources: lineage }), []);
  const keys = settingKeys();
  const withoutPort = { ...defaults, runtime: { ...defaults.runtime, pg: Object.fromEntries(Object.entries(defaults.runtime.pg).filter(([name]) => name !== 'port')) } };
  assert.ok(settingsDiagnostics({ keys, defaultValues: withoutPort, sources: [] }).some(text => text.includes('pg.port has no default')));
  assert.ok(settingsDiagnostics({ keys, defaultValues: { ...defaults, runtime: { ...defaults.runtime, extra: { key: 1 } } }, sources: [] }).some(text => text.includes('runtime.extra.key is not a key')));
  assert.ok(settingsDiagnostics({ keys, defaultValues: { ...defaults, pg: {} }, sources: [] }).some(text => text.includes('pg is not build or runtime')));
  const sources = [{ file: 'lineage/x.sql', source: "SELECT system_setting_value ('pacer.missing'), system_setting_value ('pg.port');" }];
  const found = settingsDiagnostics({ keys, defaultValues: defaults, sources });
  assert.ok(found.some(text => text.includes('pacer.missing, which is not a key')));
  assert.ok(found.some(text => text.includes('pg.port, but the database does not hold')));
});

test('x-local-default applies only to the environment local that a caller or EVENTLOG_ENV names', () =>
{
  const directory = root();
  assert.equal(loadSettings({ environment: {}, root: directory }).values['pg.sslmode'], 'prefer', 'with no name, as in the portal image, the default stays');
  assert.equal(loadSettings({ env: 'local', environment: {}, root: directory }).values['pg.sslmode'], 'disable');
  assert.equal(loadSettings({ environment: { EVENTLOG_ENV: 'local' }, root: directory }).values['pg.sslmode'], 'disable');
  assert.equal(loadSettings({ env: 'qa', environment: {}, root: directory }).values['pg.sslmode'], 'prefer');
});

test('the lint check refuses a kind that is not in upper case (SOP 0017)', () =>
{
  const keys = settingKeys().map(entry => entry.key === 'connection_watcher.interval_ms' ? { ...entry, spec: { ...entry.spec, 'x-kind': 'call' } } : entry);
  assert.ok(settingsDiagnostics({ keys, defaultValues: defaults, sources: [] }).some(text => text.includes('connection_watcher.interval_ms has the kind call, not one of')));
});

test('the lint check fails when pg resolves another pg-connection-string than the pin', () =>
{
  const manifest = { devDependencies: { 'pg-connection-string': '2.14.1' } };
  const same = { packages: { 'node_modules/pg-connection-string': { version: '2.14.1' } } };
  assert.deepEqual(lockDiagnostics(same, manifest), []);
  const nested = { packages: { ...same.packages, 'node_modules/pg/node_modules/pg-connection-string': { version: '2.15.0' } } };
  assert.ok(lockDiagnostics(nested, manifest).some(text => text.includes('pg resolves pg-connection-string 2.15.0')));
  assert.deepEqual(lockDiagnostics(same, { dependencies: { 'pg-connection-string': '2.14.1' } }), [], 'a pin in dependencies counts too');
  assert.ok(lockDiagnostics(same, {}).some(text => text.includes('has no pin')));
  assert.ok(lockDiagnostics(same, { devDependencies: { 'pg-connection-string': '^2.14.1' } }).some(text => text.includes('not an exact version')));
});

test('the loader refuses the old layout and a key in the wrong object, and names the new place', () =>
{
  const directory = root();
  const load = values =>
  {
    writeFileSync(join(directory, 'config.qa.json'), JSON.stringify(values));
    return loadSettings({ env: 'qa', environment: {}, root: directory }).values;
  };
  assert.throws(() => load({ pg: { port: 6432 }, connection_watcher: { interval_ms: 500 } }), /Move pg\.port to runtime\.pg\.port, connection_watcher\.interval_ms to runtime\.connection_watcher\.interval_ms$/u);
  assert.throws(() => load({ runtime: { limits: { batch_items: 5 } } }), /Move runtime\.limits\.batch_items to build\.limits\.batch_items$/u);
  assert.throws(() => load({ build: { limits: { batch_items: 5 } }, limits: { batch_items: 5 } }), /Move limits\.batch_items to build\.limits\.batch_items$/u, 'a key in two places is an error');
  assert.throws(() => load({ builds: { limits: {} } }), /builds is not build or runtime/u);
  assert.throws(() => load({ build: 5 }), /build must be an object of sections/u);
  assert.throws(() => load({ build: { limits: 5 } }), /build\.limits must be a section of keys/u);
  assert.equal(load({ build: { limits: { batch_items: 5 } } })['limits.batch_items'], 5);
  const ini = root();
  writeFileSync(join(ini, 'config.qa.ini'), '[pg]\nport = 6432\npassword_file = password\n');
  assert.throws(() => loadSettings({ env: 'qa', environment: {}, root: ini }), /Move pg\.port to runtime\.pg\.port, pg\.password_file to runtime\.pg\.password_file$/u);
});

// The values come from a fixture in a root of its own, so no config file and no variable of the
// developer has an effect.
const fixture = (build = {}) =>
{
  const directory = root();
  writeFileSync(join(directory, 'config.qa.json'), JSON.stringify({ build }));
  return loadSettings({ env: 'qa', environment: {}, root: directory }).values;
};

test('the render step writes each build setting as a literal, and only its own', () =>
{
  assert.equal(renderBuildSettings("a := build_setting ('limits.batch_items');", fixture()), 'a := 1000;');
  assert.equal(renderBuildSettings("PERFORM pg_sleep(build_setting_seconds ('writes.retry_pause_ms') * 2);", fixture()), 'PERFORM pg_sleep(0.01 * 2);');
  const render = values => new Map(lineage.map(({ file, source }) => [file, renderBuildSettings(source, values, file)]));
  const defaultsRendered = render(fixture());
  const readers = key => lineage.filter(({ source }) => buildSettingReads(source).some(read => read.key === key)).map(({ file }) => file);
  const expected = { 'limits.event_body_bytes': 1, 'limits.batch_items': 3, 'limits.read_rows': 8, 'writes.retry_attempts': 15, 'writes.retry_pause_ms': 15,
    'recovery.default_mode': 4, 'recovery.default_limit': 4, 'connection_watcher.end_second': 1, 'connection_watcher.run_log_seconds': 1,
    'pacer.failure_pause_ms': 1, 'pacer.failure_pause_max_ms': 1, 'pacer.failure_log_seconds': 1, 'pacer.sleep_min_ms': 1, 'pacer.sleep_max_ms': 1, 'pacer.round_schedules': 1, 'pacer.run_log_seconds': 1,
    'index_builder.build_interval_seconds': 1, 'index_builder.wait_poll_ms': 1, 'index_builder.run_log_seconds': 1 };
  assert.deepEqual(Object.keys(expected).sort(), settingKeys().filter(({ object }) => object === 'build').map(({ key }) => key).sort(), 'each build setting has its count of files');
  for (const [key, count] of Object.entries(expected))
  {
    const [section, name] = key.split('.');
    const files = readers(key);
    assert.equal(files.length, count, `${key} is in ${files.join(', ')}`);
    const { minimum, maximum, enum: list } = spec(key);
    const other = list ? list.find(value => value !== defaults.build[section][name]) : defaults.build[section][name] === maximum ? minimum : maximum;
    const changed = render(fixture({ [section]: { [name]: other } }));
    assert.deepEqual(lineage.map(({ file }) => file).filter(file => changed.get(file) !== defaultsRendered.get(file)), files, `${key} changes only the files that read it`);
  }
  for (const [file, source] of defaultsRendered)
  {
    assert.ok(!source.includes('build_setting'), `${file} has no placeholder after the render step`);
  }
  // A constant that is not a build setting would keep its value in each build.
  const constants = /attempt >= \d|pg_sleep\([\d.]+ \* attempt|item_count > \d|row_limit > \d|end_time < pg_catalog\.now\(\) - INTERVAL|INTERVAL '59 seconds'|LEAST \(\d|cron\.schedule \(job_name, '|pg_sleep\([\d.]+\)|LIMIT 100\b|'recovery_(?:mode|limit)', (?!build_setting)|recovery_mode', '/u;
  for (const { file, source } of lineage) assert.doesNotMatch(source, constants, `${file} has a constant in place of a build setting`);
});

test('the build writes the keys that the database holds into the entry point of the settings', () =>
{
  const source = lineage.find(({ file }) => file.includes('system-settings-change.sql')).source;
  assert.match(renderBuildSettings(source, fixture()), /<> ALL \(ARRAY\['connection_watcher\.interval_ms', 'index_builder\.interval_seconds'\]\)/u);
  assert.throws(() => renderBuildSettings('SELECT runtime_setting_keys (1);', fixture()), /"runtime_setting_keys" in a form/u);
});

// Each list read must accept its own default, and each request of the portal, with each value of
// limits.read_rows. A lower limit would make the portal fail after the deployment (RFC 0058).
test('the lowest value of limits.read_rows is enough for the defaults of the reads and for the portal', () =>
{
  const { minimum } = spec('limits.read_rows');
  const reads = lineage.flatMap(({ source }) => [...source.matchAll(/row_limit INTEGER DEFAULT (\d+)/gu)].map(match => Number(match[1])));
  assert.equal(reads.length, 8);
  assert.ok(Math.max(...reads) <= minimum, `a read has the default ${Math.max(...reads)}`);
  const portal = readFileSync('src/portal/server/api.ts', 'utf8');
  const constant = name => Number(new RegExp(`^const ${name} = (\\d+);$`, 'mu').exec(portal)?.[1]);
  const limits = [...portal.matchAll(/rowLimit: ([^,}]+?) *[,}]/gu)].map(match => match[1]);
  assert.deepEqual([...new Set(limits)].sort(), ['consumerLimit + 1', 'limit + 1', 'listLimit + 1'], 'each request has one of the known limits');
  assert.ok(constant('listLimit') + 1 <= minimum && constant('consumerLimit') + 1 <= minimum, 'the portal asks for more rows than each build permits');
  assert.throws(() => fixture({ limits: { read_rows: minimum - 1 } }), /limits\.read_rows: 9999 is less than 10000/u);
});

test('the render step stops at a placeholder that it cannot replace', () =>
{
  const values = fixture();
  assert.throws(() => renderBuildSettings("SELECT build_setting ('limits.missing');", values, 'lineage/x.sql'), /lineage\/x\.sql reads the build setting limits\.missing, which is not a key/u);
  assert.throws(() => renderBuildSettings("SELECT build_setting ('pg.port');", values), /pg\.port, which is not a key of the object build/u);
  assert.throws(() => renderBuildSettings("SELECT build_setting_seconds ('limits.batch_items');", values), /does not end in _ms/u);
  assert.throws(() => renderBuildSettings('SELECT build_setting (key);', values), /in a form that the render step does not replace/u);
  assert.throws(() => renderBuildSettings("SELECT build_setting ('limits.batch_items');", { 'limits.batch_items': '1; DROP TABLE log' }), /must be an integer/u, 'a text never becomes SQL');
});

test('the lint check keeps the build settings, the lineage and the kernel in agreement', () =>
{
  const lint = (sources, keys = settingKeys()) => settingsDiagnostics({ keys, defaultValues: defaults, sources });
  const has = (findings, text) => assert.ok(findings.some(finding => finding.includes(text)), `no "${text}" in:\n${findings.join('\n')}`);
  has(lint(lineage.filter(({ file }) => !file.includes('0003'))), 'limits.event_body_bytes is a build setting, but no lineage file reads it');
  has(lint([...lineage, { file: 'lineage/x.sql', source: "SELECT build_setting ('limits.missing');" }]), 'lineage/x.sql: reads the build setting limits.missing');
  has(lint([...lineage, { file: 'sql/x.sql', source: "SELECT build_setting ('limits.batch_items');" }]), 'sql/x.sql: has a build setting');
  has(lint([...lineage, { file: 'lineage/x.sql', source: "SELECT system_setting_value ('limits.batch_items');" }]), 'does not hold a build setting');
  const change = (key, fields) => settingKeys().map(entry => entry.key === key ? { ...entry, spec: { ...entry.spec, ...fields } } : entry);
  has(lint(lineage, change('limits.batch_items', { 'x-secret': true })), 'a secret never enters a definition');
  has(lint(lineage, change('limits.batch_items', { type: 'string' })), 'must be an integer, a boolean or an enum');
  has(lint(lineage, [...settingKeys(), { ...settingKeys().find(entry => entry.key === 'connection_watcher.interval_ms'), object: 'build' }]), 'connection_watcher.interval_ms is in build and in runtime');
});

test('the build settings of a database come from its definitions, and a difference is pending', () =>
{
  // A trigger can have the name of its function, and has no body.
  const definitions = values => new Map(lineage.filter(({ source }) => source.includes('$$')).map(({ source }) =>
  {
    const rendered = renderBuildSettings(source, values);
    return [/^-- name: (.+)$/mu.exec(rendered)[1], rendered.slice(rendered.indexOf('$$') + 2, rendered.lastIndexOf('$$'))];
  }));
  const changed = fixture({ limits: { batch_items: 5 }, writes: { retry_pause_ms: 29 } });
  assert.deepEqual([...buildSettingsInDatabase(definitions(changed))].map(([key, values]) => [key, [...values]]),
    settingKeys().filter(({ object }) => object === 'build').map(({ key }) => [key, [changed[key]]]));
  assert.deepEqual([changed['limits.batch_items'], changed['writes.retry_pause_ms'], changed['recovery.default_mode']], [5, 29, 'ACK_RECOVERY']);
  assert.deepEqual(pendingBuildSettings(definitions(changed), changed), []);
  const pending = pendingBuildSettings(definitions(fixture()), changed);
  assert.equal(pending.length, 2, pending.join('\n'));
  assert.match(pending[0], /^limits\.batch_items: the config has 5, the database has 1000\. The change is pending until make upgrade/u);
  assert.match(pending[1], /^writes\.retry_pause_ms: the config has 29, the database has 10\./u);
  const other = definitions(fixture());
  other.set('event_body_limit', '\n  SELECT\n    1\n  + 1\n');
  assert.deepEqual(pendingBuildSettings(other, fixture()), ['limits.event_body_bytes: cannot find the value in the database, because a routine is not the one of this lineage']);
});

// The plan of make upgrade on synthetic structure events. tests/config/upgrade.feature proves the
// step on a database.
const directory = new URL('../lineage/', import.meta.url).pathname;
const runtimeValues = () => new Map(settingKeys().filter(({ spec }) => ['CALL', 'RUN', 'SCHEDULE'].includes(spec['x-kind'])).map(({ key, object, section, name }) => [key, defaults[object][section][name]]));
const bodiesOf = events => new Map([...structureOf(events).values()].filter(({ routine }) => routine).map(({ name, definition }) => [name, definition.slice(definition.indexOf('$$') + 2, definition.lastIndexOf('$$'))]));

// A plan for a database with the events `stored`, and a config that sets the values of `build`.
function plan(stored, build = {}, values = runtimeValues())
{
  const settings = fixture(build);
  const sources = Object.fromEntries(Object.keys(settings).map(key => [key, 'config.default.json']));
  for (const [section, block] of Object.entries(build)) for (const name of Object.keys(block)) sources[`${section}.${name}`] = 'config.qa.json';
  return planUpgrade({ lineage: readLineage(directory, settings), stored, bodies: bodiesOf(stored), runtimeValues: values, settings, sources });
}

const setup = (build = {}) => readLineage(directory, fixture(build));
const edit = (events, name, change) => events.map(entry => entry.body.name === name ? { ...entry, body: change(entry.body) } : entry);

test('an upgrade replaces only the routines that a build setting changes, and none a second time', () =>
{
  assert.deepEqual(plan(setup()), { problems: [], routines: [], changes: [], notes: [] });
  const changed = plan(setup(), { limits: { batch_items: 5 } });
  assert.deepEqual([changed.problems, changed.changes], [[], ['limits.batch_items: from 1000 to 5']]);
  assert.deepEqual(changed.routines.map(({ name }) => name), ['log_insert_batch_with_retry', 'log_insert_and_queue_batch_with_retry', 'log_insert_and_queue_due_batch_with_retry']);
  for (const { definition } of changed.routines) assert.match(definition, /^CREATE OR REPLACE PROCEDURE /mu);
  const after = [...setup(), ...changed.routines.map(body => ({ event: 'routine replaced', body }))];
  assert.deepEqual(plan(after, { limits: { batch_items: 5 } }), { problems: [], routines: [], changes: [], notes: [] });
});

test('an upgrade stops before it replaces a value that the config does not set', () =>
{
  const { problems } = plan(setup({ limits: { batch_items: 500 } }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^limits\.batch_items: the database has 500, and the config sets no value, so the build has the default 1000\. .*EVENTLOG_LIMITS_BATCH_ITEMS$/u);
  assert.deepEqual(plan(setup({ limits: { batch_items: 500 } }), { limits: { batch_items: 1000 } }).problems, [], 'a config that sets the default is a decision');
});

test('an upgrade finds a value of the operator also in a routine of an earlier release', () =>
{
  // The change of another line of the only routine that reads the key.
  const old = edit(setup({ limits: { event_body_bytes: 2048 } }), 'event_body_limit', body => ({ ...body, definition: body.definition.replace('  SELECT\n', '  -- An earlier release.\n  SELECT\n') }));
  assert.match(old.find(({ body }) => body.name === 'event_body_limit').body.definition, /earlier release/u);
  assert.match(plan(old).problems[0], /^limits\.event_body_bytes: the database has 2048, and the config sets no value/u);
  const lost = edit(setup(), 'event_body_limit', body => ({ ...body, definition: body.definition.replace('1048576', '1048576 + 0') }));
  assert.match(plan(lost).problems[0], /^limits\.event_body_bytes: the value of the database is not known/u);
});

test('an upgrade stops for each value that it does not know, until the config confirms it', () =>
{
  const old = edit(setup(), 'connections_watch', body => ({ ...body, definition: body.definition.replace("59 * INTERVAL '1 second'", "INTERVAL '59 seconds'").replace("600 * INTERVAL '1 second'", "INTERVAL '10 minutes'") }));
  const { problems, notes } = plan(old);
  assert.deepEqual([problems, notes], [[
    'connection_watcher.end_second: the value of the database is not known, because its routines are of another release, and the config sets no value. The default is 59. To confirm it, set the value in the config, or in EVENTLOG_CONNECTION_WATCHER_END_SECOND',
    'connection_watcher.run_log_seconds: the value of the database is not known, because its routines are of another release, and the config sets no value. The default is 600. To confirm it, set the value in the config, or in EVENTLOG_CONNECTION_WATCHER_RUN_LOG_SECONDS',
  ], []]);
  assert.equal(plan(old, { connection_watcher: { end_second: 59 } }).problems.length, 1, 'each key needs its own value');
  const confirmed = plan(old, { connection_watcher: { end_second: 59, run_log_seconds: 600 } });
  assert.deepEqual([confirmed.problems, confirmed.routines.map(({ name }) => name), confirmed.notes.length], [[], ['connections_watch'], 2]);
});

test('an upgrade stops when a value of a moved key would be lost, until the routines no longer read it', () =>
{
  const old = edit(setup(), 'consumer_group_recovery', body => ({ ...body, definition: body.definition.replace("'ACK_RECOVERY')", "system_setting_value ('recovery.default_mode') #>> '{}')") }));
  const values = mode => new Map([...runtimeValues(), ['recovery.default_mode', mode]]);
  const { problems } = plan(old, {}, values('DLQ_RECOVERY'));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^recovery\.default_mode: the database has DLQ_RECOVERY, .* the build has ACK_RECOVERY\. /u);
  assert.match(plan(old, { recovery: { default_mode: 'NO_RECOVERY' } }, values('DLQ_RECOVERY')).problems[0], /has DLQ_RECOVERY, .* the build has NO_RECOVERY/u, 'also when the config sets another value');
  assert.deepEqual(plan(old, { recovery: { default_mode: 'DLQ_RECOVERY' } }, values('DLQ_RECOVERY')).problems, []);
  assert.deepEqual(plan(old, {}, values('ACK_RECOVERY')).routines.map(({ name }) => name), ['consumer_group_recovery']);
  assert.deepEqual(plan(setup(), { recovery: { default_mode: 'NO_RECOVERY' } }, values('DLQ_RECOVERY')).problems, [], 'after the move, the old value has no effect');
});

test('an upgrade stops at a change that is not a routine', () =>
{
  const without = name => setup().filter(({ body }) => body.name !== name);
  assert.match(plan(without('consumer_queue_read_expired')).problems[0], /^the routine consumer_queue_read_expired is not in the database/u);
  assert.match(plan(without('system_settings')).problems[0], /^the table system_settings is not in the database/u);
  assert.match(plan(edit(setup(), 'pacer', body => ({ ...body, definition: body.definition.replace("'1 second'", "'2 seconds'") }))).problems[0], /^the job pacer has another definition/u);
  assert.match(plan(edit(setup(), 'event_read', ({ granted_to, ...body }) => body)).problems[0], /^the routine event_read is not granted to reader_log/u);
  const values = runtimeValues();
  values.delete('connection_watcher.interval_ms');
  assert.match(plan(setup(), {}, values).problems[0], /^connection_watcher\.interval_ms: the database does not hold this runtime setting/u);
  const extra = plan([...setup(), { event: 'table created', body: { name: 'orders', definition: 'CREATE TABLE orders ();' } }]);
  assert.deepEqual([extra.problems, extra.routines, extra.notes], [[], [], ['the table orders is not in the lineage, and stays']]);
});

test('only a difference that PostgreSQL keeps is a change of a routine', () =>
{
  const text = (definition, routine = true) => significant({ routine, definition });
  const base = 'CREATE FUNCTION a ()\nAS $$\n  -- one\n  SELECT 1\n$$;';
  assert.equal(text(`-- a comment\n${base}`), text(base));
  assert.equal(text(base.replace('CREATE', 'CREATE OR REPLACE').replace('\nAS', '\n  AS')), text(base));
  assert.notEqual(text(base.replace('-- one', '-- two')), text(base), 'the body keeps its comments');
  assert.notEqual(text(base.replace('a ()', 'a (b INTEGER)')), text(base));
  assert.equal(text('CREATE TABLE t\n(\n  -- a comment\n  a TEXT\n);', false), text('CREATE TABLE t ( a TEXT );', false));
});
