import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderBuildSettings } from './render.js';

// Each lineage file is one derived behavior event, in file name order (ADR B04, RFC 0020). The
// header lines give the event, the object name and the grants. The render step first writes each
// build setting into the source (RFC 0058, R1), so the event holds the value. build.js makes the
// setup of a new database from these events, and make upgrade compares them with the events of a
// database.
const header = /^-- (event|name|granted_to): (.+)\n/;

export function readLineage(directory, settings)
{
  return readdirSync(directory).filter(name => name.endsWith('.sql')).sort().map(name =>
  {
    const file = `lineage/${name}`;
    let source = renderBuildSettings(readFileSync(join(directory, name), 'utf8'), settings, file);
    const fields = {};
    for (let match; (match = source.match(header)); source = source.slice(match[0].length))
    {
      fields[match[1]] = match[2].trim();
    }
    if (!/^[a-z]+ [a-z]+$/.test(fields.event ?? '') || !fields.name)
    {
      throw new Error(`${file} must start with an "-- event:" line and a "-- name:" line`);
    }
    const body = { name: fields.name, definition: source.trim() };
    if (fields.granted_to) body.granted_to = fields.granted_to.split(',').map(role => role.trim());
    return { file, event: fields.event, body };
  });
}
