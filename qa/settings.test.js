import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSettingReads, buildSettingsInDatabase, pendingBuildSettings, renderBuildSettings } from '../src/config/render.js';
import { convertText, defaults, eventName, findConfigFile, loadSettings, parseIni, settingBody, settingContract, settingKeys, variableName } from '../src/config/settings.js';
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
  writeFileSync(join(directory, 'config.qa.json'), JSON.stringify({ runtime: { pacer: { run_length_seconds: 60 } } }));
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
  assert.equal(eventName('recovery.default_mode'), 'recovery default mode changed');
  const contract = settingContract('index_builder.interval_seconds', spec('index_builder.interval_seconds'));
  assert.deepEqual(contract.properties, { setting: { const: 'index_builder.interval_seconds' }, value: { type: 'integer', minimum: 1, maximum: 59 }, job: { const: 'index builder' } });
  assert.deepEqual(contract.required, ['setting', 'value', 'job']);
  assert.equal(contract.additionalProperties, false);
  assert.deepEqual(settingBody('pacer.run_length_seconds', spec('pacer.run_length_seconds'), 30), { setting: 'pacer.run_length_seconds', value: 30 });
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
  const keys = settingKeys().map(entry => entry.key === 'pacer.run_length_seconds' ? { ...entry, spec: { ...entry.spec, 'x-kind': 'call' } } : entry);
  assert.ok(settingsDiagnostics({ keys, defaultValues: defaults, sources: [] }).some(text => text.includes('pacer.run_length_seconds has the kind call, not one of')));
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
  assert.throws(() => load({ pg: { port: 6432 }, pacer: { run_length_seconds: 50 } }), /Move pg\.port to runtime\.pg\.port, pacer\.run_length_seconds to runtime\.pacer\.run_length_seconds$/u);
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
  const expected = { 'limits.event_body_bytes': 1, 'limits.batch_items': 3, 'writes.retry_attempts': 14, 'writes.retry_pause_ms': 14 };
  for (const [key, count] of Object.entries(expected))
  {
    const [section, name] = key.split('.');
    const files = readers(key);
    assert.equal(files.length, count, `${key} is in ${files.join(', ')}`);
    const changed = render(fixture({ [section]: { [name]: 7777 % (spec(key).maximum - 1) + spec(key).minimum } }));
    assert.deepEqual(lineage.map(({ file }) => file).filter(file => changed.get(file) !== defaultsRendered.get(file)), files, `${key} changes only the files that read it`);
  }
  for (const [file, source] of defaultsRendered)
  {
    assert.ok(!source.includes('build_setting'), `${file} has no placeholder after the render step`);
  }
  // A constant of the write retry that is not a build setting would keep its value in each build.
  for (const { file, source } of lineage) assert.ok(!/attempt >= \d|pg_sleep\([\d.]+ \* attempt|item_count > \d/u.test(source), `${file} has a constant in place of a build setting`);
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
  has(lint(lineage, [...settingKeys(), { ...settingKeys().find(entry => entry.key === 'pacer.run_length_seconds'), object: 'build' }]), 'pacer.run_length_seconds is in build and in runtime');
});

test('the build settings of a database come from its definitions, and a difference is pending', () =>
{
  const definitions = values => new Map(lineage.map(({ source }) =>
  {
    const rendered = renderBuildSettings(source, values);
    return [/^-- name: (.+)$/mu.exec(rendered)[1], rendered.slice(rendered.indexOf('$$') + 2, rendered.lastIndexOf('$$'))];
  }));
  const changed = fixture({ limits: { batch_items: 5 }, writes: { retry_pause_ms: 29 } });
  assert.deepEqual([...buildSettingsInDatabase(definitions(changed))].map(([key, values]) => [key, [...values]]),
    [['limits.event_body_bytes', [1048576]], ['limits.batch_items', [5]], ['writes.retry_attempts', [3]], ['writes.retry_pause_ms', [29]]]);
  assert.deepEqual(pendingBuildSettings(definitions(changed), changed), []);
  const pending = pendingBuildSettings(definitions(fixture()), changed);
  assert.equal(pending.length, 2, pending.join('\n'));
  assert.match(pending[0], /^limits\.batch_items: the config has 5, the database has 1000\. The change is pending until a new build/u);
  assert.match(pending[1], /^writes\.retry_pause_ms: the config has 29, the database has 10\./u);
  const other = definitions(fixture());
  other.set('event_body_limit', '\n  SELECT\n    1\n  + 1\n');
  assert.deepEqual(pendingBuildSettings(other, fixture()), ['limits.event_body_bytes: cannot find the value in the database, because a routine is not the one of this lineage']);
});
