import { readFileSync, readdirSync } from 'node:fs';
import { buildSettingReads, placeholderProblem } from '../src/config/render.js';
import { defaults, eventKinds, eventName, kinds, settingKeys, settingObjects, settingProblem, valueTypes } from '../src/config/settings.js';

// The settings framework (RFC 0058, SOP 0016). config.schema.json is the only list of the keys.
// Each key has a default, each default has a key, and each key that a routine reads is a key of
// a kind that the database holds. A lineage file reads each build key, with a placeholder that the
// render step replaces. qa/settings.test.js tests the loader and the render step.
export function settingsDiagnostics({ keys, defaultValues, sources })
{
  const diagnostics = [];
  const known = new Map(keys.map(entry => [entry.key, entry.spec]));
  const events = new Map();
  for (const { key, object, section, name, spec } of keys)
  {
    if (!/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/u.test(key)) diagnostics.push(`config.schema.json: ${key} must be section.name, in lower case`);
    // The key names the variable, the event and the root, so it cannot be in both objects.
    if (keys.some(other => other.key === key && other.object !== object) && object === 'build') diagnostics.push(`config.schema.json: ${key} is in build and in runtime. Keep one`);
    if (object === 'build')
    {
      if (Object.keys(spec).some(field => field.startsWith('x-'))) diagnostics.push(`config.schema.json: ${key} is a build setting, so it has no x- field: the object gives its class, and a secret never enters a definition`);
      if (!valueTypes(spec).every(type => type === 'integer' || type === 'boolean') && !spec.enum?.every(value => /^[A-Z][A-Z0-9_]*$/u.test(value))) diagnostics.push(`config.schema.json: ${key} is a build setting, so it must be an integer, a boolean or an enum of SOP 0017`);
      if (!sources.some(({ file, source }) => file.startsWith('lineage/') && buildSettingReads(source).some(read => read.key === key))) diagnostics.push(`config.schema.json: ${key} is a build setting, but no lineage file reads it`);
    }
    else if (!kinds.includes(spec['x-kind'])) diagnostics.push(`config.schema.json: ${key} has the kind ${spec['x-kind']}, not one of ${kinds.join(', ')}`);
    if (!spec.description) diagnostics.push(`config.schema.json: ${key} has no description`);
    if (!Object.hasOwn(defaultValues[object]?.[section] ?? {}, name)) diagnostics.push(`config.default.json: ${key} has no default in ${object}`);
    else
    {
      const problem = settingProblem(key, spec, defaultValues[object][section][name]);
      if (problem) diagnostics.push(`config.default.json: ${problem}`);
    }
    if (object === 'runtime' && spec['x-secret'] && spec['x-kind'] !== 'PROCESS') diagnostics.push(`config.schema.json: ${key} is a secret, so its kind must be PROCESS`);
    if (eventKinds.includes(spec['x-kind']))
    {
      if (valueTypes(spec).includes('null')) diagnostics.push(`config.schema.json: ${key} is held by the database, so it must not accept null`);
      const event = eventName(key);
      if (events.has(event)) diagnostics.push(`config.schema.json: ${key} and ${events.get(event)} have the same event "${event}"`);
      events.set(event, key);
    }
    if (spec['x-kind'] === 'SCHEDULE' && (!spec['x-job'] || !valueTypes(spec).every(type => type === 'integer') || spec.minimum < 1 || spec.maximum > 59)) diagnostics.push(`config.schema.json: ${key} is of the kind SCHEDULE, so it needs x-job and an integer from 1 to 59 seconds`);
    if ((spec['x-kind'] === 'SERVER' || spec['x-kind'] === 'DATABASE') && !/^[a-z_.]+$/u.test(spec['x-parameter'] ?? '')) diagnostics.push(`config.schema.json: ${key} is of the kind ${spec['x-kind']}, so it needs the parameter name in x-parameter`);
    if (spec['x-kind'] === 'DATABASE' && !valueTypes(spec).every(type => type === 'integer')) diagnostics.push(`config.schema.json: ${key} is of the kind DATABASE, so its value must be an integer`);
    if (Object.hasOwn(spec, 'x-local-default'))
    {
      if (spec['x-kind'] !== 'PROCESS') diagnostics.push(`config.schema.json: ${key} has x-local-default, so its kind must be PROCESS`);
      const problem = settingProblem(key, spec, spec['x-local-default']);
      if (problem) diagnostics.push(`config.schema.json: x-local-default of ${problem}`);
    }
  }
  for (const [object, sections] of Object.entries(defaultValues))
  {
    if (object === '$schema') continue;
    if (!settingObjects.includes(object))
    {
      diagnostics.push(`config.default.json: ${object} is not ${settingObjects.join(' or ')}`);
      continue;
    }
    for (const [section, block] of Object.entries(sections))
    {
      for (const name of Object.keys(block)) if (!keys.some(entry => entry.object === object && entry.key === `${section}.${name}`)) diagnostics.push(`config.default.json: ${object}.${section}.${name} is not a key of config.schema.json`);
    }
  }
  for (const { file, source } of sources)
  {
    // The build renders only the lineage. The kernel has no placeholder.
    if (!file.startsWith('lineage/') && /\b(?:build_setting|runtime_setting_keys)/u.test(source)) diagnostics.push(`${file}: has a build setting, but the build renders only the files of lineage/`);
    else if (placeholderProblem(source)) diagnostics.push(`${file}: ${placeholderProblem(source)}`);
    for (const match of source.matchAll(/system_setting_value \('([^']*)'\)/gu))
    {
      const spec = known.get(match[1]);
      if (!spec) diagnostics.push(`${file}: reads the setting ${match[1]}, which is not a key of config.schema.json`);
      else if (!eventKinds.includes(spec['x-kind'])) diagnostics.push(`${file}: reads the setting ${match[1]}, but the database does not hold a ${spec['x-kind'] ? `key of the kind ${spec['x-kind']}` : 'build setting'}`);
    }
  }
  return diagnostics;
}

// The loader reads pg.url with pg-connection-string, the parser of node-postgres, so both must
// read a URL the same way. The pin must equal the version that pg resolves: a second copy under
// node_modules/pg/node_modules means another version (RFC 0025, RFC 0058 review round 8).
export function lockDiagnostics(lock, manifest)
{
  const diagnostics = [];
  const pinned = manifest.dependencies?.['pg-connection-string'] ?? manifest.devDependencies?.['pg-connection-string'];
  if (!pinned) diagnostics.push('package.json: pg-connection-string has no pin. The loader reads pg.url with it (RFC 0058)');
  else if (!/^\d+\.\d+\.\d+$/u.test(pinned)) diagnostics.push(`package.json: the pin of pg-connection-string is ${pinned}, not an exact version (SOP 0012)`);
  const nested = lock.packages?.['node_modules/pg/node_modules/pg-connection-string'];
  if (nested) diagnostics.push(`package-lock.json: pg resolves pg-connection-string ${nested.version}, ${pinned ? `which is not the pin ${pinned}` : 'and there is no pin'}. Pin the version of pg`);
  const top = lock.packages?.['node_modules/pg-connection-string']?.version;
  if (pinned && top && pinned !== top) diagnostics.push(`package-lock.json: pg-connection-string is ${top}, not the pin ${pinned}`);
  return diagnostics;
}

export function checkSettings()
{
  const sources = ['sql', 'lineage'].flatMap(directory => readdirSync(directory).filter(file => file.endsWith('.sql')).sort()
    .map(file => ({ file: `${directory}/${file}`, source: readFileSync(`${directory}/${file}`, 'utf8') })));
  const diagnostics = [
    ...settingsDiagnostics({ keys: settingKeys(), defaultValues: defaults, sources }),
    ...lockDiagnostics(JSON.parse(readFileSync('package-lock.json', 'utf8')), JSON.parse(readFileSync('package.json', 'utf8'))),
  ];
  for (const diagnostic of diagnostics) console.error(diagnostic);
  if (diagnostics.length) throw new Error(`${diagnostics.length} settings findings`);
}
