import { sqlTokens, routineLanguage } from './sql-tokens.js';
import { dollarBodies } from './sql-bodies.js';
import { embeddedQueries } from './embedded-sql.js';

const word = (token, value) => token?.kind === 'word' && token.value.toUpperCase() === value;
const query = token => token?.kind === 'word' && /^(SELECT|WITH|VALUES|INSERT|UPDATE|DELETE)$/i.test(token.value);

// A validation signature, never a formatter. Case-insensitive SQL words may
// change case; quoted identifiers and literal bytes must stay intact. Routine
// SQL is checked recursively instead of treating formatted bodies as data.
export function sqlSignature(source)
{
  const bodies = new Map(dollarBodies(source).map(body => [body.start, body]));
  const tokens = sqlTokens(source);
  return JSON.stringify(tokens.map((token, i) =>
  {
    const body = bodies.get(token.start);
    if (body && ['sql', 'plpgsql'].includes(routineLanguage(source, body)))
      return ['routine', sqlSignature(body.body)];
    const continuation = token.kind === 'literal' && tokens[i - 1]?.kind === 'literal' &&
      token.value.startsWith("'") && tokens[i - 1].value.startsWith("'") ?
      /[\r\n]/.test(source.slice(tokens[i - 1].end, token.start)) : null;
    return [token.kind, token.kind === 'word' ? token.value.toLowerCase() : token.value, continuation];
  }));
}

export function allmanDiagnostics(source, javascript = false)
{
  if (javascript) return embeddedQueries(source, ['client', 'pool']).flatMap(argument =>
    allmanDiagnostics(argument.sql).map(finding => ({ start: argument.start, message: `Embedded SQL: ${finding.message}` })));
  const tokens = sqlTokens(source), structural = new Set(), stack = [], findings = [];
  for (let i = 0; i < tokens.length; i++)
  {
    if (!word(tokens[i], 'CREATE')) continue;
    let j = i + 1;
    while (['GLOBAL', 'LOCAL', 'TEMP', 'TEMPORARY', 'UNLOGGED', 'FOREIGN'].some(value => word(tokens[j], value))) j++;
    if (!word(tokens[j], 'TABLE')) continue;
    while (j < tokens.length && !['(', ';', 'AS'].includes(tokens[j].value.toUpperCase())) j++;
    if (tokens[j]?.value === '(') structural.add(j);
  }
  const line = position => source.slice(0, position).split('\n').length;
  const indent = position => source.slice(source.lastIndexOf('\n', position - 1) + 1, position).match(/^[ \t]*/)[0];
  for (const [i, token] of tokens.entries())
  {
    if (token.value === '(')
    {
      let next = i + 1;
      while (tokens[next]?.value === '(') next++;
      if (query(tokens[next]) ||
          (word(tokens[i - 1], 'TABLE') && word(tokens[i - 2], 'RETURNS'))) structural.add(i);
      stack.push(i);
    }
    else if (token.value === ')')
    {
      const open = stack.pop();
      if (!structural.has(open) && !tokens.slice(open + 1, i).some((part, index) =>
        (query(part) || word(part, 'JOIN')) && tokens[open + index]?.value !== '.')) continue;
      const opening = tokens[open];
      const ownOpening = (!tokens[open - 1] || line(tokens[open - 1].end) < line(opening.start)) &&
        line(tokens[open + 1].start) > line(opening.start);
      const ownClosing = line(tokens[i - 1].end) < line(token.start);
      const headerIndent = tokens[open - 1] ? indent(tokens[open - 1].start).length +
        (tokens[open - 1].value === '(' ? 2 : 0) : 0;
      const aligned = indent(opening.start) === indent(token.start) &&
        indent(opening.start).length === headerIndent;
      const indented = tokens.slice(open + 1, i).every((part, index) =>
        line(tokens[open + index].end) === line(part.start) ||
        indent(part.start).length >= indent(opening.start).length + 2);
      if (!ownOpening || !ownClosing || !aligned || !indented)
        findings.push({ start: opening.start, message: 'SQL Allman: structural parentheses must start separate aligned lines, with their contents indented on following lines' });
    }
  }
  for (const body of dollarBodies(source))
  {
    const language = routineLanguage(source, body);
    if (['sql', 'plpgsql'].includes(language))
      findings.push(...allmanDiagnostics(body.body).map(f => ({ ...f, start: body.bodyStart + f.start })));
    else if (language === 'plv8') for (const argument of embeddedQueries(body.body))
      findings.push(...allmanDiagnostics(argument.sql).map(f => ({ start: body.bodyStart + argument.start,
        message: `Embedded SQL: ${f.message}` })));
  }
  return findings;
}
