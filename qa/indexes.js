import { readFileSync } from 'node:fs';
import { authoredSql } from './format.js';
import { sqlTokens } from './sql-tokens.js';

const word = (token, value) => token?.kind === 'word' && token.value.toUpperCase() === value;
function relation(tokens, start)
{
  const parts = [];
  for (let i = start; i < tokens.length; i += 2)
  {
    const token = tokens[i];
    if (!['word', 'identifier'].includes(token?.kind)) return null;
    parts.push(token.kind === 'identifier' ? token.value.slice(1, -1).replace(/""/g, '"') : token.value.toLowerCase());
    if (tokens[i + 1]?.value !== '.') break;
  }
  return parts.length ? parts : null;
}
function target(tokens)
{
  if (!word(tokens[0], 'CREATE')) return null;
  let i = 1;
  while (['GLOBAL', 'LOCAL', 'TEMP', 'TEMPORARY', 'UNLOGGED'].some(value => word(tokens[i], value))) i++;
  if (word(tokens[i], 'TABLE'))
  {
    i++;
    if (word(tokens[i], 'IF') && word(tokens[i + 1], 'NOT') && word(tokens[i + 2], 'EXISTS')) i += 3;
    const name = relation(tokens, i);
    return name && { kind: 'table', name };
  }
  if (word(tokens[i], 'UNIQUE')) i++;
  if (!word(tokens[i], 'INDEX')) return null;
  const on = tokens.findIndex((token, position) => position > i && word(token, 'ON'));
  if (on < 0) return null;
  i = on + 1;
  if (word(tokens[i], 'ONLY')) i++;
  const name = relation(tokens, i);
  return name && { kind: 'index', name };
}

export function indexDiagnostics(source)
{
  const statements = [];
  let tokens = [];
  for (const token of sqlTokens(source))
  {
    if (token.value === ';')
    {
      if (tokens.length) statements.push(tokens); tokens = [];
    }
    else tokens.push(token);
  }
  if (tokens.length) statements.push(tokens);
  const objects = statements.map(target);
  const tables = objects.filter(object => object?.kind === 'table').map(object => object.name);
  const key = name => JSON.stringify(name);
  // An unqualified reference can match a uniquely identifiable same-file table.
  // Distinct explicit schemas remain distinct; preserve PostgreSQL identifier case.
  function canonical(name)
  {
    const exact = tables.find(table => key(table) === key(name));
    if (exact) return key(exact);
    const candidates = tables.filter(table => table.at(-1) === name.at(-1) && (table.length === 1 || name.length === 1));
    return key(candidates.length === 1 ? candidates[0] : name);
  }
  const created = new Set(tables.map(key)), closed = new Set(), diagnostics = [];
  let activeTable = null, indexGroup = null;
  function report(token, message)
  {
    diagnostics.push({ line: source.slice(0, token.start).split('\n').length,
      column: token.start - source.lastIndexOf('\n', token.start - 1), message });
  }
  for (const [i, statement] of statements.entries())
  {
    const object = objects[i];
    if (object?.kind !== 'index')
    {
      if (indexGroup !== null) closed.add(indexGroup);
      indexGroup = null;
      activeTable = object?.kind === 'table' ? canonical(object.name) : null;
      continue;
    }
    const name = canonical(object.name), token = statement[0];
    if (source.slice(source.lastIndexOf('\n', token.start - 1) + 1, token.start).trim())
      report(token, 'CREATE INDEX must start on its own line after the table definition');
    if (created.has(name) && activeTable !== name)
      report(token, 'Group explicit indexes immediately after their CREATE TABLE statement, following its primary key');
    if (indexGroup !== null && indexGroup !== name) closed.add(indexGroup);
    if (indexGroup !== name && closed.has(name))
      report(token, 'Keep all explicit indexes for a table together in one contiguous block');
    indexGroup = name;
    // An unrelated index ends adjacency to a table definition as well.
    if (activeTable !== name) activeTable = null;
  }
  return diagnostics;
}

export function checkIndexes(files = authoredSql())
{
  let failures = 0;
  for (const file of files) for (const finding of indexDiagnostics(readFileSync(file, 'utf8')))
  {
    console.error(`${file}:${finding.line}:${finding.column}: ${finding.message}`);
    failures++;
  }
  if (failures) throw new Error(`${failures} index layout violations`);
}
