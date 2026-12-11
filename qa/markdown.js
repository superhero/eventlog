import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { run } from './format.js';

// GitHub Flavored Markdown splits a table row at each pipe that has no backslash before it,
// also inside a code span.
function cells(row)
{
  const parts = [];
  let cell = '';
  for (let i = 0; i < row.length; i++)
  {
    if (row[i] === '\\' && row[i + 1] === '|')
    {
      cell += '\\|'; i++;
    }
    else if (row[i] === '|')
    {
      parts.push(cell.trim()); cell = '';
    }
    else cell += row[i];
  }
  parts.push(cell.trim());
  return parts.slice(1, -1);
}
const width = text => [...text].length;
const delimiter = /^:?-+:?$/u;

// Pads the cells of each table so that the pipes of a column are under each other. markdownlint
// reports unaligned tables (MD060), but its --fix does not align them.
export function alignTables(source)
{
  const lines = source.split('\n');
  let fence;
  for (let start = 0; start < lines.length; start++)
  {
    const marker = /^\s*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})/u.exec(lines[start]);
    if (marker) fence = fence ? (lines[start].replace(/^\s*(?:(?:[-*+]|\d+[.)])\s+)*/u, '').startsWith(fence) ? undefined : fence) : marker[1];
    if (fence || !/^\s*\|/u.test(lines[start])) continue;
    let end = start;
    while (end + 1 < lines.length && /^\s*\|/u.test(lines[end + 1])) end++;
    const indent = /^\s*/u.exec(lines[start])[0];
    const rows = lines.slice(start, end + 1).map(line => cells(line.trim()));
    if (rows.length < 2 || !rows[1].every(cell => delimiter.test(cell)) || rows.some(row => row.length !== rows[0].length))
    {
      start = end; continue;
    }
    const widths = rows[0].map((_, column) => Math.max(3, ...rows.filter((_, i) => i !== 1).map(row => width(row[column]))));
    const lineOf = row => `${indent}| ${row.join(' | ')} |`;
    rows.forEach((row, i) =>
    {
      lines[start + i] = lineOf(i === 1
        ? row.map((cell, column) => (cell.startsWith(':') ? ':' : '-') + '-'.repeat(widths[column] - 2) + (cell.endsWith(':') ? ':' : '-'))
        : row.map((cell, column) => cell + ' '.repeat(widths[column] - width(cell))));
    });
    start = end;
  }
  return lines.join('\n');
}

const files = () => run('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.md'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  .stdout.split('\n').filter(Boolean);

// markdownlint-cli2 reads .markdownlint-cli2.jsonc. The write fixes what markdownlint can fix
// first, because a fix can change the width of a cell. Then it aligns the tables, and the
// check reports the rest (RFC 0060).
export function markdown(write = false)
{
  if (write)
  {
    spawnSync('node_modules/.bin/markdownlint-cli2', ['--fix'], { stdio: 'ignore', timeout: 300_000 });
    for (const file of files())
    {
      const original = readFileSync(file, 'utf8');
      const aligned = alignTables(original);
      if (aligned !== original) writeFileSync(file, aligned);
    }
  }
  run('node_modules/.bin/markdownlint-cli2', []);
}
if (process.argv[1] === resolve('qa/markdown.js'))
{
  try
  {
    markdown(process.argv.includes('--write'));
  }
  catch (error)
  {
    console.error(error.message); process.exitCode = 1;
  }
}
