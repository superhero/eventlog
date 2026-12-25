import { eventKinds, settingKeys, variableName } from './settings.js';
import { buildSettingsInDatabase, unknown } from './render.js';

// The plan of make upgrade (RFC 0058, "The upgrade step"): the routines of the lineage whose
// definition in the database is different, and each reason to stop. Pure, so a test needs no
// database. The step is narrow: it replaces routines, and nothing else. A change of another
// object, a new object or a new runtime setting is a reason to stop, because a routine can need
// it, and no step applies it yet (RFC 0030).

const routineKinds = ['function', 'procedure', 'routine'];

// A trigger and its function can have one name, so the kind is a part of the identity.
const identity = (kind, name) => `${routineKinds.includes(kind) ? 'routine' : kind} ${name}`;

const isStructureEvent = event => /^(?:table|index|function|procedure|trigger|routine|job) (?:created|dropped|replaced|scheduled|unscheduled)$/u.test(event);

// The objects after a sequence of structure events: the last definition of each, and the roles
// that it is granted to. A replaced routine keeps its earlier grants (ADR B04).
export function structureOf(events)
{
  const objects = new Map();
  for (const { event, body } of events)
  {
    if (!isStructureEvent(event)) continue;
    const [kind, action] = event.split(' ');
    const id = identity(kind, body.name);
    if (action === 'dropped' || action === 'unscheduled') objects.delete(id);
    else objects.set(id, { name: body.name, routine: routineKinds.includes(kind), definition: body.definition, grants: new Set([...action === 'replaced' ? objects.get(id)?.grants ?? [] : [], ...body.granted_to ?? []]) });
  }
  return objects;
}

const create = /^CREATE (?:OR REPLACE )?(?=FUNCTION|PROCEDURE)/u;

// The text that PostgreSQL keeps of a definition. PostgreSQL keeps the comments only in the body
// of a routine, so a difference in another comment, or in the spaces outside the body, is no
// change: the append of a "routine replaced" event with no change fails.
export function significant({ routine, definition })
{
  const lines = text => text.split('\n').filter(line => !line.trim().startsWith('--')).join('\n');
  const spaces = text => lines(text).replace(/\s+/gu, ' ').trim();
  const start = definition.indexOf('$$'), end = definition.lastIndexOf('$$');
  if (!routine || start === end) return spaces(definition);
  return `${spaces(definition.slice(0, start)).replace(create, 'CREATE ')}${definition.slice(start, end)}${spaces(definition.slice(end))}`;
}

// The definition as CREATE OR REPLACE, with its comments.
const replacing = definition => definition.replace(/^CREATE (?=FUNCTION|PROCEDURE)/mu, 'CREATE OR REPLACE ');

const shown = value => typeof value === 'string' ? value : JSON.stringify(value);

// - lineage: the events of readLineage, rendered with the settings;
// - stored: the structure events of the database, in the order of their IDs;
// - bodies: the body of each routine of the database (pg_proc.prosrc);
// - runtimeValues: the value of each setting that the database holds;
// - settings, sources: the result of loadSettings.
export function planUpgrade({ lineage, stored, bodies, runtimeValues, settings, sources })
{
  const wanted = structureOf(lineage);
  const present = structureOf(stored);
  const problems = [], routines = [], changes = [], notes = [];
  for (const [id, object] of wanted)
  {
    const found = present.get(id);
    if (!found) problems.push(`the ${id} is not in the database. The upgrade replaces only routines that exist`);
    else if (significant(found) === significant(object))
    {
      const missing = [...object.grants].filter(role => !found.grants.has(role));
      if (missing.length) problems.push(`the ${id} is not granted to ${missing.join(', ')} in the database. The upgrade changes no grants`);
    }
    else if (!object.routine) problems.push(`the ${id} has another definition in the database. The upgrade replaces only routines`);
    else routines.push({ name: object.name, definition: replacing(object.definition), ...object.grants.size && { granted_to: [...object.grants] } });
  }
  for (const id of present.keys()) if (!wanted.has(id)) notes.push(`the ${id} is not in the lineage, and stays`);

  for (const { key, object, spec } of settingKeys())
  {
    if (object === 'runtime' && eventKinds.includes(spec['x-kind']) && !runtimeValues.has(key)) problems.push(`${key}: the database does not hold this runtime setting. The upgrade adds no setting`);
  }

  // A key that moved from runtime to build: while a routine of the database reads its value at run
  // time, an operator can have changed the value there. The upgrade must keep that value.
  for (const { key, object } of settingKeys())
  {
    if (object !== 'build' || !runtimeValues.has(key)) continue;
    const read = [...present.values()].some(({ definition }) => definition.includes(`system_setting_value ('${key}')`));
    if (read && runtimeValues.get(key) !== settings[key]) problems.push(`${key}: the database has ${shown(runtimeValues.get(key))}, a value from the time when it was a runtime setting, and the build has ${shown(settings[key])}. Set the value of the database in the object build of the config, or in ${variableName(key)}, then upgrade. You can change it after that`);
  }

  // A value that only config.default.json gives is not the decision of an operator, so it never
  // replaces another value of the database: the config can be the one of another environment. The
  // same applies to a value that is not known. A constant of an earlier release and a build value
  // whose line changed look the same in the definitions, so the operator must confirm the value.
  for (const [key, found] of buildSettingsInDatabase(bodies))
  {
    const other = [...found].filter(value => value !== null && value !== settings[key]);
    if (other.length && sources[key] === 'config.default.json') problems.push(`${key}: the database has ${other.map(shown).join(' and ')}, and the config sets no value, so the build has the default ${shown(settings[key])}. Set the value that you want in the config, or in ${variableName(key)}`);
    else if (other.length) changes.push(`${key}: from ${other.map(shown).join(' and ')} to ${shown(settings[key])}`);
    else if (unknown(found) && sources[key] === 'config.default.json') problems.push(`${key}: the value of the database is not known, because its routines are of another release, and the config sets no value. The default is ${shown(settings[key])}. To confirm it, set the value in the config, or in ${variableName(key)}`);
    else if (unknown(found)) notes.push(`${key}: the value of the database is not known, because its routines are of another release. The build has ${shown(settings[key])}`);
  }
  return { problems, routines, changes, notes };
}
