import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseConnectionString } from 'pg-connection-string';
import { parse as parseYaml } from 'yaml';
import schema from '../../config.schema.json' with { type: 'json' };
import defaults from '../../config.default.json' with { type: 'json' };

// The settings of eventlog (RFC 0058). config.schema.json is the only list of the keys, and
// config.default.json holds the defaults. The object of a key tells when its value is resolved:
// "build" (the build writes it into the definitions) or "runtime". Each key is "section.name",
// unique in both objects. The object is only a group in the files, so it is not a part of the key,
// its variable, its event or its root. A value comes from the first source that has it:
// 1. the variable EVENTLOG_<SECTION>_<NAME> (for a secret, also <variable>_FILE);
// 2. the file config.<env>.json, config.<env>.yaml or config.<env>.ini in the root;
// 3. config.default.json.
// make config, the build, the admin portal and the QA tools use this one loader.

export { schema, defaults };

// The two objects of the schema, the defaults and each config file.
export const settingObjects = ['build', 'runtime'];

// The kinds of a runtime key: how its value applies (RFC 0058, "Framework for a new setting"). A
// build key has no kind.
export const kinds = ['CALL', 'RUN', 'SCHEDULE', 'SERVER', 'DATABASE', 'PROCESS'];

// The database holds the value of these kinds as events of the aggregate "system setting".
export const eventKinds = ['CALL', 'RUN', 'SCHEDULE'];

export const envPattern = /^[a-z0-9-]+$/u;

// The environment of the QA build: config.default.json only, with no config file and no
// variable. Thus a config of the developer never changes what the tests load (RFC 0058).
export const defaultsEnv = 'defaults';

const formats = ['json', 'yaml', 'ini'];

// Each key of the schema, in the order of the schema.
export function settingKeys(source = schema)
{
  const keys = [];
  for (const object of settingObjects)
  {
    for (const [section, block] of Object.entries(source.properties[object].properties))
    {
      for (const [name, spec] of Object.entries(block.properties)) keys.push({ key: `${section}.${name}`, object, section, name, spec });
    }
  }
  return keys;
}

export function variableName(key)
{
  return `EVENTLOG_${key.replace('.', '_').toUpperCase()}`;
}

// The event of a key of an event kind, for example "connection watcher interval changed". A
// unit at the end of the name is not part of the event name.
export function eventName(key)
{
  const [section, name] = key.split('.');
  return `${section} ${name.replace(/_(ms|seconds)$/u, '')} changed`.replaceAll('_', ' ');
}

// The JSON types that a key accepts, without the object of a secret file.
export function valueTypes(spec)
{
  if (spec.enum) return [...new Set(spec.enum.map(value => value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value))];
  return [spec.type].flat().filter(type => type !== 'object');
}

const named = types => types.filter(type => type !== 'null').map(type => `${/^[aeiou]/u.test(type) ? 'an' : 'a'} ${type}`).join(' or ');

// A text from a variable or an INI file, as the type of the key. An empty text is null for a key
// that accepts null.
export function convertText(key, spec, text)
{
  const types = valueTypes(spec);
  if (text === '' && types.includes('null')) return null;
  if (types.includes('integer') && /^-?[0-9]+$/u.test(text)) return Number(text);
  if (types.includes('boolean') && (text === 'true' || text === 'false')) return text === 'true';
  if (types.includes('string')) return text;
  throw new Error(`${key}: ${spec['x-secret'] ? 'the secret value' : `"${text}"`} is not ${named(types)}`);
}

// The problem of a value, or null when the schema accepts it. The problem of a secret does not
// show the value, because the message goes to logs.
export function settingProblem(key, spec, value)
{
  if (spec['x-secret'])
  {
    const problem = settingProblem(key, { ...spec, 'x-secret': false }, value);
    return problem && `${key}: the secret value is not ${named(valueTypes(spec))} of the schema`;
  }
  const types = valueTypes(spec);
  if (value === null) return types.includes('null') ? null : `${key} must have a value`;
  if (spec.enum) return spec.enum.includes(value) ? null : `${key}: ${JSON.stringify(value)} is not one of ${spec.enum.join(', ')}`;
  if (Number.isInteger(value))
  {
    if (!types.includes('integer')) return `${key}: ${value} is not ${named(types)}`;
    if (spec.minimum !== undefined && value < spec.minimum) return `${key}: ${value} is less than ${spec.minimum}`;
    if (spec.maximum !== undefined && value > spec.maximum) return `${key}: ${value} is more than ${spec.maximum}`;
    return null;
  }
  if (typeof value === 'boolean') return types.includes('boolean') ? null : `${key}: ${value} is not ${named(types)}`;
  if (typeof value === 'string')
  {
    if (!types.includes('string')) return `${key}: "${value}" is not ${named(types)}`;
    if (spec.minLength !== undefined && value.length < spec.minLength) return `${key} must not be empty`;
    if (spec.pattern !== undefined && !new RegExp(spec.pattern, 'u').test(value)) return `${key}: "${value}" does not match ${spec.pattern}`;
    return null;
  }
  return `${key}: ${JSON.stringify(value)} is not ${named(types)}`;
}

// An INI file: [object.section] lines, such as [runtime.pg], then "name = value" lines. A header
// with one name gives a block at the top level, as an old file has it; checkFileKeys refuses it
// with the new place of its keys. A line that starts with ; or # is a comment. A value in double quotes keeps its spaces. Each value is a text, which the type of its
// key converts.
export function parseIni(text, file = 'INI')
{
  const values = {};
  let block = null;
  for (const [index, raw] of text.split(/\r?\n/u).entries())
  {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const header = line.match(/^\[([a-z][a-z0-9_]*)(?:\.([a-z][a-z0-9_]*))?\]$/u);
    if (header)
    {
      block = values;
      for (const part of header.slice(1).filter(Boolean))
      {
        if (!Object.hasOwn(block, part)) block[part] = {};
        block = block[part];
      }
      continue;
    }
    const pair = line.match(/^([a-z0-9_]+)\s*=\s*(.*)$/u);
    if (!pair) throw new Error(`${file}: line ${index + 1} is not valid INI: expected [object.section] or name = value`);
    if (!block) throw new Error(`${file}: line ${index + 1} is not valid INI: ${pair[1]} is not in an [object.section]`);
    const quoted = pair[2].match(/^"(.*)"$/u);
    block[pair[1]] = quoted ? quoted[1] : pair[2];
  }
  return values;
}

// The config file of the environment, or null. More than one format is an error, so it is
// always clear which file applies.
export function findConfigFile(env, root = process.cwd())
{
  if (!envPattern.test(env)) throw new Error(`the environment "${env}" must match ${envPattern.source}`);
  const found = formats.map(format => join(root, `config.${env}.${format}`)).filter(path => existsSync(path));
  if (found.length > 1) throw new Error(`more than one config file for the environment ${env}: ${found.join(', ')}. Keep one.`);
  return found[0] ?? null;
}

// The line of a parse error. The messages of JSON.parse and of the yaml package quote the text
// near the error, which can be a secret, so the error gives only the line (RFC 0058, review
// round 2).
function lineOfError(text, error)
{
  if (error.linePos?.[0]?.line) return error.linePos[0].line;
  const line = /\(line (\d+) column \d+\)/u.exec(error.message);
  if (line) return Number(line[1]);
  const position = /\bat position (\d+)/u.exec(error.message);
  return position ? text.slice(0, Number(position[1])).split('\n').length : null;
}

function readConfigFile(path)
{
  const text = readFileSync(path, 'utf8');
  if (path.endsWith('.ini')) return { values: parseIni(text, path), text: true };
  const format = path.endsWith('.yaml') ? 'YAML' : 'JSON';
  let values;
  try
  {
    // logLevel error: the yaml package prints no warning, because a warning quotes the source
    // line, which can hold a secret (review round 3).
    values = format === 'YAML' ? parseYaml(text, { logLevel: 'error' }) : JSON.parse(text);
  }
  catch (error)
  {
    const line = lineOfError(text, error);
    throw new Error(`${path}: ${line ? `line ${line}` : 'the file'} is not valid ${format}`);
  }
  if (values === null || typeof values !== 'object' || Array.isArray(values)) throw new Error(`${path}: expected an object with build and runtime`);
  return { values, text: false };
}

function readSecret(path, root)
{
  return readFileSync(resolve(root, path), 'utf8').replace(/\r?\n$/u, '');
}

const isBlock = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Each key of the file must be in the schema, in its object. In an INI file, a secret key can be
// given as <name>_file with the path of the file that holds it. The loader does not read the old
// layout, with the sections at the top level, and it reads no key in the wrong object: it stops,
// and the message gives the new place of each such key (RFC 0058, "Identity and migration").
function checkFileKeys(path, values, text)
{
  const known = new Map(settingKeys().map(entry => [entry.key, entry]));
  const sections = new Set([...known.values()].map(entry => entry.section));
  const moved = [];
  const checkSections = (object, blocks) =>
  {
    for (const [section, block] of Object.entries(blocks))
    {
      const place = object ? `${object}.${section}` : section;
      if (!isBlock(block)) throw new Error(`${path}: ${place} must be a section of keys`);
      for (const name of Object.keys(block))
      {
        const secret = text && name.endsWith('_file') ? known.get(`${section}.${name.slice(0, -'_file'.length)}`) : undefined;
        const entry = known.get(`${section}.${name}`) ?? (secret?.spec['x-secret'] ? secret : undefined);
        if (!entry) throw new Error(`${path}: ${section}.${name} is not a key of config.schema.json`);
        if (entry.object !== object) moved.push(`${place}.${name} to ${entry.object}.${section}.${name}`);
      }
    }
  };
  for (const [top, block] of Object.entries(values))
  {
    if (top === '$schema') continue;
    if (settingObjects.includes(top))
    {
      if (!isBlock(block)) throw new Error(`${path}: ${top} must be an object of sections`);
      checkSections(top, block);
    }
    else if (sections.has(top)) checkSections(null, { [top]: block });
    else throw new Error(`${path}: ${top} is not build or runtime, the two objects of config.schema.json`);
  }
  if (moved.length) throw new Error(`${path}: a key is not in its place. Each key is in the object build or runtime (RFC 0058). Move ${moved.join(', ')}`);
}

// The host, the port and the database of pg.url. The parser is the one of node-postgres
// (pg-connection-string), so the loader, make config and the portal read the same target
// (review round 7). pg.url gives the target and the login, never TLS: libpq and node-postgres
// read the ssl parameters in different ways, so pg.sslmode and pg.sslrootcert alone set TLS
// (review round 6). The host and the port come from the URL itself. The query can give only
// user and password: another parameter, such as options, can change the connection (review
// round 9). No message shows the URL, which can hold a password. A raw ?, # or @ in a login or
// a password can move a part of it into the query, so the message never names a key (review
// round 13).
export function urlTarget(url)
{
  if (!/^postgres(ql)?:\/\//u.test(url)) throw new Error('pg.url must start with postgres:// or postgresql://');
  const query = url.includes('?') ? url.slice(url.indexOf('?') + 1).replace(/#.*$/u, '') : '';
  if ([...new URLSearchParams(query).keys()].some(name => name !== 'user' && name !== 'password')) throw new Error('pg.url can give only user and password in its query. Percent-encode ?, # and @ in a login or a password as %3F, %23 and %40. Set TLS with pg.sslmode and pg.sslrootcert, and give the server name and the port before the /database path');
  let parsed;
  try
  {
    parsed = parseConnectionString(url);
  }
  catch
  {
    throw new Error('pg.url is not a connection URL that node-postgres accepts');
  }
  const host = parsed.host ?? '';
  const database = parsed.database ?? '';
  if (!host) throw new Error('pg.url has no host');
  if (!database || database.includes('/')) throw new Error('pg.url must name one database');
  const port = parsed.port ? Number(parsed.port) : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('pg.url has a port that is not from 1 to 65535');
  return { host, port, database };
}

// The problem of a value: the schema, then the target of pg.url. The loader and the wizard use
// it, so both accept the same values (review round 11).
export function valueProblem(key, spec, value)
{
  return settingProblem(key, spec, value) ?? (key === 'pg.url' ? urlProblem(value) : null);
}

function urlProblem(value)
{
  if (typeof value !== 'string') return null;
  try
  {
    urlTarget(value);
    return null;
  }
  catch (error)
  {
    return error.message;
  }
}

// The default of a key in an environment. The local container has no TLS, so a key can give its
// default for the environment local in x-local-default: pg.sslmode is disable there. A variable
// or the config file still sets the value (RFC 0058, review round 2). `named` is the name that
// the caller or EVENTLOG_ENV gives: a process with no name, such as the portal image, keeps the
// default of config.default.json (review round 3).
export function defaultValue({ object, section, name, spec }, named)
{
  if (named === 'local' && Object.hasOwn(spec, 'x-local-default')) return spec['x-local-default'];
  return defaults[object][section]?.[name] ?? null;
}

// The value of each key, and the source of each value. `select` limits the keys, for example to
// the keys that the build needs, so a secret file of another key is not read.
export function loadSettings({ env, environment = process.env, root = process.cwd(), select = () => true } = {})
{
  // The environment is the given name, else EVENTLOG_ENV, else local. Only a name that a caller
  // or EVENTLOG_ENV gives makes x-local-default apply (review round 3).
  const named = env || environment.EVENTLOG_ENV || '';
  env = named || 'local';
  if (env === defaultsEnv) environment = {};
  const path = env === defaultsEnv ? null : findConfigFile(env, root);
  const file = path ? readConfigFile(path) : null;
  if (file) checkFileKeys(path, file.values, file.text);
  const values = {}, sources = {};
  for (const { key, object, section, name, spec } of settingKeys())
  {
    if (!select({ key, object, spec })) continue;
    const variable = variableName(key);
    const block = file?.values[object]?.[section] ?? {};
    let value, source;
    // The message of convertText shows no secret value; it gets the source (review round 12).
    const convert = text =>
    {
      try
      {
        return convertText(key, spec, text);
      }
      catch (error)
      {
        throw new Error(`${error.message} (from ${source})`);
      }
    };
    if (spec['x-secret'] && environment[`${variable}_FILE`])
    {
      source = `${variable}_FILE`;
      value = readSecret(environment[`${variable}_FILE`], root);
    }
    else if (environment[variable] !== undefined && environment[variable] !== '')
    {
      source = variable;
      value = convert(environment[variable]);
    }
    else if (spec['x-secret'] && file?.text && Object.hasOwn(block, `${name}_file`))
    {
      source = path;
      value = readSecret(block[`${name}_file`], root);
    }
    else if (Object.hasOwn(block, name))
    {
      source = path;
      value = block[name];
      if (spec['x-secret'] && value !== null && typeof value === 'object' && typeof value.file === 'string') value = readSecret(value.file, root);
      else if (file.text) value = convert(value);
    }
    else
    {
      source = named === 'local' && Object.hasOwn(spec, 'x-local-default') ? 'x-local-default of config.schema.json' : 'config.default.json';
      value = defaultValue({ object, section, name, spec }, named);
    }
    const problem = valueProblem(key, spec, value);
    if (problem) throw new Error(`${problem} (from ${source})`);
    values[key] = value;
    sources[key] = source;
  }
  return { values, sources, file: path };
}

// The schema of the event of one key: the body names the key and, for a pg_cron job, the job.
// Thus a body of one event cannot change another key or another job. The value has the type
// and the range of the key, so pg_cron never gets a text that a client wrote (RFC 0057, review
// R2).
export function settingContract(key, spec)
{
  const value = Object.fromEntries(Object.entries(spec).filter(([field]) => field !== 'description' && !field.startsWith('x-')));
  const properties = { setting: { const: key }, value };
  if (spec['x-job']) properties.job = { const: spec['x-job'] };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    required: Object.keys(properties),
    properties,
    additionalProperties: false,
  };
}

// The body of the event that sets a key to a value.
export function settingBody(key, spec, value)
{
  return { setting: key, value, ...spec['x-job'] && { job: spec['x-job'] } };
}

// The TLS options of node-postgres for a mode and a root certificate, with the meaning of libpq.
// node-postgres does not read PGSSLROOTCERT, and it gives each mode other than disable the
// checks of verify-full against the CA list of Node.js. require checks nothing, unless a root
// certificate is given; verify-ca checks the chain; verify-full also checks the host name.
// node-postgres cannot fall back to a connection without TLS, so allow and prefer use TLS, as
// require does. A database without TLS needs the mode disable.
export function sslOptions(mode, rootcert)
{
  // "system" is the CA store of the system in libpq 16, here the CA list of Node.js. libpq
  // permits it only with verify-full.
  if (rootcert === 'system' && mode !== 'verify-full') throw new Error('pg.sslrootcert system needs pg.sslmode verify-full');
  const ca = rootcert && rootcert !== 'system' ? readFileSync(rootcert, 'utf8') : undefined;
  switch (mode)
  {
    case 'disable':
      return false;
    case 'allow':
    case 'prefer':
    case 'require':
      return ca ? { ca, checkServerIdentity: () => undefined } : { rejectUnauthorized: false };
    case 'verify-ca':
      if (!ca) throw new Error('pg.sslmode verify-ca needs the root certificate in pg.sslrootcert');
      return { ca, checkServerIdentity: () => undefined };
    case 'verify-full':
      return ca ? { ca } : {};
    default:
      throw new Error(`pg.sslmode ${mode} is not a mode of libpq`);
  }
}

// The connection options of node-postgres from the pg keys.
// With pg.url, the target comes from urlTarget and the login from the parser of node-postgres,
// never a connectionString: node-postgres takes a missing port from PGPORT, and the portal
// uses 5432. Thus make config and the portal connect to the same port (review round 8).
export function connectionOptions(values)
{
  const ssl = sslOptions(values['pg.sslmode'], values['pg.sslrootcert']);
  if (values['pg.url'])
  {
    const { host, port, database } = urlTarget(values['pg.url']);
    const { user, password } = parseConnectionString(values['pg.url']);
    return { host, port, database, user: user || undefined, password: password || undefined, ssl };
  }
  return { host: values['pg.host'], port: values['pg.port'], database: values['pg.database'], user: values['pg.login'] ?? undefined, password: values['pg.password'] ?? undefined, ssl };
}

// The lines of the parameter report: a difference, or a parameter that the login cannot read.
export function reportParameters({ database, settings }, values)
{
  const lines = [];
  for (const { key, spec } of settingKeys())
  {
    if (spec['x-kind'] !== 'SERVER' && spec['x-kind'] !== 'DATABASE') continue;
    const parameter = spec['x-parameter'];
    if (!settings.has(parameter)) lines.push(`${key}: cannot read the parameter ${parameter} with this login`);
    else if (settings.get(parameter) !== String(values[key])) lines.push(`${key}: the config has ${values[key]}, the server has ${settings.get(parameter)}`);
  }
  if (!settings.has('cron.database_name')) lines.push('pg.database: cannot read cron.database_name with this login, so the database of pg_cron is not known');
  else if (settings.get('cron.database_name') !== database) lines.push(`pg.database: pg_cron runs its jobs in "${settings.get('cron.database_name')}", not in "${database}", so it runs no job of the log`);
  if (lines.some(line => !line.includes('cannot read'))) lines.push('a server parameter changes with the image (make images) or the RDS parameter group, and a database parameter with ALTER DATABASE by the setup administrator.');
  return lines;
}
