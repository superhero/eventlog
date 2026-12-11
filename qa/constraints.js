import { readFileSync } from 'node:fs';
import { authoredSql } from './format.js';
import { sqlTokens } from './sql-tokens.js';

export function constraintDiagnostics(source)
{
  const tokens = sqlTokens(source), diagnostics = [];
  const word = (token, value) => token?.kind === 'word' && token.value.toUpperCase() === value;
  function report(token, message)
  {
    const line = source.slice(0, token.start).split('\n').length;
    const column = token.start - source.lastIndexOf('\n', token.start - 1);
    diagnostics.push({ line, column, message });
  }
  function ownLine(token)
  {
    return !source.slice(source.lastIndexOf('\n', token.start - 1) + 1, token.start).trim();
  }
  for (let i = 0; i < tokens.length; i++)
  {
    if (!word(tokens[i], 'CREATE')) continue;
    let j = i + 1;
    while (/^(GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED)$/i.test(tokens[j]?.value || '')) j++;
    if (!word(tokens[j], 'TABLE')) continue;
    while (j < tokens.length && !['(', ';', 'AS'].includes(tokens[j].value.toUpperCase())) j++;
    if (tokens[j]?.value !== '(') continue;
    let depth = 0, entry = [], highestGroup = 0;
    function checkEntry()
    {
      if (!entry.length) return;
      const named = word(entry[0], 'CONSTRAINT');
      const type = named ? 2 : 0;
      const primary = word(entry[type], 'PRIMARY') && word(entry[type + 1], 'KEY');
      const foreign = word(entry[type], 'FOREIGN') && word(entry[type + 1], 'KEY');
      const other = named || ['CHECK', 'UNIQUE', 'EXCLUDE', 'NOT'].some(value => word(entry[0], value));
      const group = primary ? 3 : foreign ? 2 : other ? 1 : 0;
      for (const [index, token] of entry.entries())
      {
        if (word(token, 'CONSTRAINT') && (index !== 0 || !ownLine(token)))
          report(token, 'Named CONSTRAINT must begin a separate comma-delimited table entry on its own line; keep NOT NULL inline');
        if (group === 0 && (word(token, 'REFERENCES') ||
            (word(token, 'PRIMARY') && word(entry[index + 1], 'KEY')) ||
            (word(token, 'FOREIGN') && word(entry[index + 1], 'KEY'))))
          report(token, 'PRIMARY KEY and FOREIGN KEY must be separate table entries on their own lines; move inline REFERENCES into FOREIGN KEY (column) REFERENCES ...');
      }
      if ((primary || foreign) && !named && !ownLine(entry[0]))
        report(entry[0], 'PRIMARY KEY and FOREIGN KEY must begin their own lines as separate table entries');
      if (group < highestGroup)
        report(entry[0], 'Table entries must be ordered: columns, other constraints, FOREIGN KEY, PRIMARY KEY last');
      highestGroup = Math.max(highestGroup, group);
      entry = [];
    }
    for (j++; j < tokens.length; j++)
    {
      const token = tokens[j];
      if (depth === 0 && (token.value === ')' || token.value === ';'))
      {
        checkEntry(); break;
      }
      if (depth === 0 && token.value === ',') checkEntry();
      else if (depth === 0) entry.push(token);
      if (token.value === '(') depth++;
      if (token.value === ')') depth--;
    }
    i = j;
  }
  return diagnostics;
}

export function checkConstraints(files = authoredSql())
{
  let failures = 0;
  for (const file of files) for (const finding of constraintDiagnostics(readFileSync(file, 'utf8')))
  {
    console.error(`${file}:${finding.line}:${finding.column}: ${finding.message}`);
    failures++;
  }
  if (failures) throw new Error(`${failures} constraint/key layout violations`);
}
