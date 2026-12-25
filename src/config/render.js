import { readFileSync, readdirSync } from 'node:fs';
import { settingKeys } from './settings.js';

// The render step of the build settings (RFC 0058, R1). A lineage file has a placeholder call in
// place of each build value, which is valid SQL for the formatter and the lint:
// - build_setting ('<key>'): the value as a literal;
// - build_setting_seconds ('<key>'): the value of a key in milliseconds, as a literal in seconds.
// build.js writes the literals into the definitions before it makes the structure events, so no
// function of these names exists in the database, and no call reads a build setting.
const placeholder = /\bbuild_setting(_seconds)?\s*\(\s*'([^']*)'\s*\)/gu;

const buildKeys = new Map(settingKeys().filter(({ object }) => object === 'build').map(({ key, spec }) => [key, spec]));

// The keys that a source reads, one entry for each placeholder.
export function buildSettingReads(source)
{
  return [...source.matchAll(placeholder)].map(match => ({ key: match[2], seconds: Boolean(match[1]) }));
}

// The problem of a source: a placeholder that the render step cannot replace, or null.
export function placeholderProblem(source)
{
  for (const { key, seconds } of buildSettingReads(source))
  {
    if (!buildKeys.has(key)) return `reads the build setting ${key}, which is not a key of the object build in config.schema.json`;
    if (seconds && !key.endsWith('_ms')) return `reads the build setting ${key} in seconds, but its name does not end in _ms`;
  }
  const rest = /\bbuild_setting\w*/u.exec(source.replace(placeholder, ''));
  return rest ? `has "${rest[0]}" in a form that the render step does not replace. Write build_setting ('<key>') or build_setting_seconds ('<key>')` : null;
}

// Only a typed value of the schema becomes SQL: an integer, a boolean or a value of an enum.
function literal(key, value, seconds)
{
  if (Number.isInteger(value)) return String(seconds ? value / 1000 : value);
  if (typeof value === 'boolean') return String(value).toUpperCase();
  if (buildKeys.get(key).enum?.includes(value) && /^[A-Z][A-Z0-9_]*$/u.test(value)) return `'${value}'`;
  throw new Error(`${key}: a build setting must be an integer, a boolean or a value of an enum`);
}

// The source with each placeholder replaced by the literal of its value.
export function renderBuildSettings(source, values, file = 'the source')
{
  const problem = placeholderProblem(source);
  if (problem) throw new Error(`${file} ${problem}`);
  return source.replace(placeholder, (match, seconds, key) => literal(key, values[key], Boolean(seconds)));
}

const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

// The value of a literal that the render step wrote.
function literalValue(text, seconds)
{
  if (text.startsWith("'")) return text.slice(1, -1);
  if (text === 'TRUE' || text === 'FALSE') return text === 'TRUE';
  return seconds ? Math.round(Number(text) * 1000) : Number(text);
}

// The build settings that the definitions of a database hold. `definitions` maps the name of a
// routine to its body (pg_proc.prosrc). The result maps each build key to a set of its values.
// null is in the set when a routine is missing, or is not the routine of this lineage.
export function buildSettingsInDatabase(definitions, directory = new URL('../../lineage/', import.meta.url))
{
  const found = new Map([...buildKeys.keys()].map(key => [key, new Set()]));
  for (const file of readdirSync(directory).filter(name => name.endsWith('.sql')))
  {
    const source = readFileSync(new URL(file, directory), 'utf8');
    if (!buildSettingReads(source).length) continue;
    const name = /^-- name: (.+)$/mu.exec(source)[1].trim();
    const body = source.slice(source.indexOf('$$') + 2, source.lastIndexOf('$$'));
    // The body as a pattern, with a group for the literal of each placeholder.
    const pattern = body.replace(placeholder, '\0').split('\0').map(escaped).join("('?\\w[\\w.]*'?)");
    const match = new RegExp(`^${pattern}$`, 'u').exec(definitions.get(name) ?? '');
    for (const [index, { key, seconds }] of buildSettingReads(body).entries()) found.get(key).add(match ? literalValue(match[index + 1], seconds) : null);
  }
  return found;
}

// The lines of make config for the build settings: a build setting changes only with a new build,
// so a value that differs from the definitions of the database is pending (RFC 0058).
export function pendingBuildSettings(definitions, values, directory)
{
  const lines = [];
  for (const [key, found] of buildSettingsInDatabase(definitions, directory))
  {
    const other = [...found].filter(value => value !== null && value !== values[key]);
    if (other.length) lines.push(`${key}: the config has ${values[key]}, the database has ${other.join(' and ')}. The change is pending until a new build: make all writes the value into the definitions, and the setup of a new database registers them`);
    else if (found.has(null)) lines.push(`${key}: cannot find the value in the database, because a routine is not the one of this lineage`);
  }
  return lines;
}
