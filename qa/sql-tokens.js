import { dollarBodies } from './sql-bodies.js';

// Only unquoted tokens participate in structural rules. Literals, identifiers
// and nested comments retain their original offsets but cannot become keywords.
export function sqlTokens(source)
{
  const dollars = new Map(dollarBodies(source).map(body => [body.start, body]));
  const tokens = [];
  for (let i = 0; i < source.length;)
  {
    const start = i;
    if (/\s/.test(source[i]))
    {
      i++; continue;
    }
    if (source.startsWith('--', i))
    {
      const end = source.indexOf('\n', i); i = end < 0 ? source.length : end + 1; continue;
    }
    if (source.startsWith('/*', i))
    {
      let depth = 1; i += 2;
      while (i < source.length && depth)
      {
        if (source.startsWith('/*', i))
        {
          depth++; i += 2;
        }
        else if (source.startsWith('*/', i))
        {
          depth--; i += 2;
        }
        else i++;
      }
      continue;
    }
    let kind = 'symbol';
    if (dollars.has(i))
    {
      i = dollars.get(i).end; kind = 'literal';
    }
    else if (source[i] === "'" || source[i] === '"')
    {
      const quote = source[i++];
      const escaped = quote === "'" && /[eE]/.test(source[start - 1] || '') && !/[\w$]/.test(source[start - 2] || '');
      while (i < source.length)
      {
        if (escaped && source[i] === '\\') i += 2;
        else if (source[i] !== quote) i++;
        else if (source[i + 1] === quote) i += 2;
        else
        {
          i++; break;
        }
      }
      kind = quote === '"' ? 'identifier' : 'literal';
    }
    else if (/[a-zA-Z_]/.test(source[i]))
    {
      i++; while (/[\w$]/.test(source[i] || '')) i++;
      kind = 'word';
    }
    else i++;
    tokens.push({ start, end: i, kind, value: source.slice(start, i) });
  }
  return tokens;
}

export function routineLanguage(source, body)
{
  const tokens = sqlTokens(source).filter(t => t.start >= body.statementStart);
  const end = tokens.findIndex(t => t.value === ';');
  const statement = end < 0 ? tokens : tokens.slice(0, end);
  const at = statement.findIndex(t => t.start === body.start);
  // A DO block is PL/pgSQL unless it names another language.
  if (statement[0]?.kind === 'word' && /^DO$/i.test(statement[0].value) && statement.slice(1).every(t => t.start === body.start || t.kind === 'word'))
  {
    const named = statement.findIndex(t => t.kind === 'word' && /^LANGUAGE$/i.test(t.value));
    return named < 0 ? 'plpgsql' : statement[named + 1]?.value.replace(/^['"]|['"]$/g, '').toLowerCase();
  }
  if (statement[at - 1]?.value.toUpperCase() !== 'AS') return null;
  if (!statement.some(t => t.kind === 'word' && /^(FUNCTION|PROCEDURE)$/i.test(t.value))) return null;
  const language = statement.findIndex(t => t.kind === 'word' && /^LANGUAGE$/i.test(t.value));
  const value = statement[language + 1];
  return language < 0 ? null : value?.value.replace(/^['"]|['"]$/g, '').toLowerCase();
}
