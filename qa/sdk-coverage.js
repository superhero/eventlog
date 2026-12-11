import { readFileSync, readdirSync } from 'node:fs';

// The SDK has one function for each routine that lineage/ grants to a client role. Each
// function has the comment "// <routine>: <roles>" with the roles of the grant, and names each
// parameter of the routine. A new grant, a changed role or a renamed parameter then fails lint,
// not a client.

// The latest definition of each routine: a later "routine replaced" event changes it.
export function grantedRoutines(files)
{
  const routines = new Map();
  for (const { file, source } of files)
  {
    const name = source.match(/^-- name: (\w+)$/mu)?.[1];
    const signature = source.match(/^CREATE (?:OR REPLACE )?(?:PROCEDURE|FUNCTION) (\w+) \((.*)\)$/mu);
    if (!name || !signature || signature[1] !== name) continue;
    // CREATE OR REPLACE keeps the grants, so a replacement without granted_to keeps the
    // roles of the earlier definition.
    const grantedTo = source.match(/^-- granted_to: (.+)$/mu)?.[1].split(',').map(role => role.trim()).sort() ?? routines.get(name)?.grantedTo ?? [];
    const parameters = signature[2].split(',').map(parameter => parameter.trim()).filter(Boolean)
      .map(parameter => parameter.replace(/^(?:IN|OUT|INOUT) /u, '').split(' ')[0]);
    routines.set(name, { file, grantedTo, parameters });
  }
  return new Map([...routines].filter(([, routine]) => routine.grantedTo.length));
}

export function sdkCoverageDiagnostics(granted, sdk)
{
  const diagnostics = [];
  const blocks = sdk.split(/^(?=\/\/ \w+: )/mu).slice(1);
  const covered = new Set();
  for (const block of blocks)
  {
    const [, name, roles] = block.match(/^\/\/ (\w+): ([^.\n]+)/u);
    const routine = granted.get(name);
    if (!routine)
    {
      diagnostics.push(`src/sdk/routines.ts: ${name} is not granted to a client role`);
      continue;
    }
    covered.add(name);
    if (!new RegExp(`(?:CALL |FROM |SELECT |')${name} \\(|'${name}'`, 'u').test(block)) diagnostics.push(`src/sdk/routines.ts: the function under ${name} does not call ${name}`);
    const listed = roles.split(',').map(role => role.trim()).sort();
    if (listed.join(',') !== routine.grantedTo.join(',')) diagnostics.push(`src/sdk/routines.ts: ${name} lists ${listed.join(', ')}, but ${routine.file} grants ${routine.grantedTo.join(', ')}`);
    const named = new Set([...block.matchAll(/(\w+) => (?:\$\d|NULL)|\['(\w+)',/gu)].map(match => match[1] ?? match[2]));
    for (const parameter of routine.parameters) if (!named.has(parameter)) diagnostics.push(`src/sdk/routines.ts: ${name} does not name parameter ${parameter}`);
    for (const parameter of named) if (!routine.parameters.includes(parameter)) diagnostics.push(`src/sdk/routines.ts: ${name} names ${parameter}, which ${routine.file} does not have`);
  }
  for (const [name, routine] of granted) if (!covered.has(name)) diagnostics.push(`${routine.file}: ${name} is granted to ${routine.grantedTo.join(', ')}, but the SDK has no function for it`);
  return diagnostics;
}

export function checkSdkCoverage()
{
  const files = readdirSync('lineage').filter(file => file.endsWith('.sql')).sort().map(file => ({ file: `lineage/${file}`, source: readFileSync(`lineage/${file}`, 'utf8') }));
  const diagnostics = sdkCoverageDiagnostics(grantedRoutines(files), readFileSync('src/sdk/routines.ts', 'utf8'));
  for (const diagnostic of diagnostics) console.error(diagnostic);
  if (diagnostics.length) throw new Error(`${diagnostics.length} SDK coverage findings`);
}
