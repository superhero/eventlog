import { readFileSync } from 'node:fs';
import { formatFiles } from './format.js';
import { dollarBodies } from './sql-bodies.js';
import { sqlTokens, routineLanguage } from './sql-tokens.js';
import { embeddedQueries } from './embedded-sql.js';

const reserved = new Set(JSON.parse(readFileSync(new URL('./reserved-keywords.json', import.meta.url))).keywords);

// Lint only: pgFormatter owns every automated rewrite. Reserved words avoid
// treating application function names and ordinary identifiers as keywords.
export function capitalizationDiagnostics(source)
{
  const findings = [], tokens = sqlTokens(source);
  for (const [i, token] of tokens.entries())
  {
    if (token.kind !== 'word' || tokens[i - 1]?.value === '.') continue;
    const lower = token.value.toLowerCase();
    const returnVoid = lower === 'void' && /^RETURNS$/i.test(tokens[i - 1]?.value || '');
    if ((reserved.has(lower) || returnVoid) && token.value !== token.value.toUpperCase())
      findings.push({ start: token.start, message: `SQL keyword/type ${token.value} must be uppercase (${token.value.toUpperCase()})` });
  }
  for (const body of dollarBodies(source))
  {
    const language = routineLanguage(source, body);
    if (['sql', 'plpgsql'].includes(language))
    {
      findings.push(...capitalizationDiagnostics(body.body).map(f => ({ ...f, start: f.start + body.bodyStart })));
    }
    else if (language === 'plv8')
    {
      for (const query of embeddedQueries(body.body))
        findings.push(...capitalizationDiagnostics(query.sql).map(f => ({
          start: body.bodyStart + query.start, message: `Embedded SQL: ${f.message}`,
        })));
    }
  }
  return findings;
}

export function checkCapitalization(files = formatFiles())
{
  let failures = 0;
  for (const file of files)
  {
    const source = readFileSync(file, 'utf8');
    const findings = file.endsWith('.js') ? embeddedQueries(source, ['client', 'pool']).flatMap(query =>
      capitalizationDiagnostics(query.sql).map(f => ({ start: query.start, message: `Embedded SQL: ${f.message}` }))) :
      capitalizationDiagnostics(source);
    for (const finding of findings)
    {
      const line = source.slice(0, finding.start).split('\n').length;
      const column = finding.start - source.lastIndexOf('\n', finding.start - 1);
      console.error(`${file}:${line}:${column}: ${finding.message}; edit spelling and rerun qa:format:check`);
      failures++;
    }
  }
  if (failures) throw new Error(`${failures} SQL capitalization violations`);
}
