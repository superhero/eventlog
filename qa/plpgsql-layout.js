import { sqlTokens } from './sql-tokens.js';

// pgFormatter formats a PL/pgSQL body as one text and loses track of its blocks (RFC 0011).
// This pass finds the blocks itself and indents each part by its depth. Each SQL statement
// goes to pgFormatter on its own, where its layout is correct. Other statements keep their
// line breaks, with each continuation line at least one level deeper than its first line.

const SPACES = 2;
const QUERY = /^(SELECT|WITH|INSERT|UPDATE|DELETE|VALUES|PERFORM)$/i;
const upper = token => token?.kind === 'word' ? token.value.toUpperCase() : null;
const indentOf = (source, position) => position - source.lastIndexOf('\n', position - 1) - 1;

// PostgreSQL's `ROWS FROM (...)` is not a FROM clause. pgFormatter would start a clause there.
const ROWS_FROM = /\bROWS(\s+)FROM(\s*)\(/gi;
const ROWS_FROM_MARK = 'qa_rows_from_marker';

export function protectRowsFrom(sql)
{
  let mark = ROWS_FROM_MARK;
  while (sql.includes(mark)) mark += '_';
  return { masked: sql.replace(ROWS_FROM, `${mark} (`), restore: text => text.replaceAll(`${mark} (`, 'ROWS FROM (') };
}

// Splits a PL/pgSQL body into units, each with its depth. A unit is a block header, such as
// `IF ... THEN` or `END LOOP;`, a statement, or a comment line.
export function plpgsqlUnits(body)
{
  const tokens = sqlTokens(body);
  const units = [];
  const stack = [];
  let previousEnd = 0;
  function comments(until)
  {
    for (const line of body.slice(previousEnd, until).split('\n'))
    {
      const text = line.trim();
      if (!text) continue;
      if (!text.startsWith('--')) throw new Error(`unsupported text between PL/pgSQL statements: ${text}`);
      units.push({ kind: 'comment', depth: stack.length, text });
    }
  }
  // The index of the token that ends a unit: `;`, or a keyword outside parentheses and CASE.
  function find(from, ends)
  {
    let parens = 0, cases = 0;
    for (let i = from; i < tokens.length; i++)
    {
      const token = tokens[i], word = upper(token);
      if (token.value === '(') parens++;
      else if (token.value === ')') parens--;
      else if (!parens && word === 'CASE') cases++;
      else if (!parens && cases && word === 'END') cases--;
      else if (!parens && !cases && (ends.includes(word) || (ends.includes(';') && token.value === ';'))) return i;
    }
    throw new Error(`unterminated PL/pgSQL unit at offset ${tokens[from].start}`);
  }
  function add(kind, depth, first, last, extra = {})
  {
    // A subquery in parentheses needs the SQL layout, so pgFormatter lays out the whole unit.
    if (kind !== 'sql' && tokens.slice(first, last).some((token, at) => token.value === '(' && QUERY.test(tokens[first + at + 1]?.value ?? ''))) kind = 'sql';
    comments(tokens[first].start);
    units.push({ kind, depth, start: tokens[first].start, end: tokens[last].end, ...extra });
    previousEnd = tokens[last].end;
    return last + 1;
  }
  for (let i = 0; i < tokens.length;)
  {
    const word = upper(tokens[i]);
    const top = stack.at(-1);
    if (word === 'DECLARE')
    {
      i = add('header', stack.length, i, i);
      stack.push('declare');
    }
    else if (word === 'BEGIN')
    {
      if (top === 'declare') stack.pop();
      i = add('header', stack.length, i, i);
      stack.push('begin');
    }
    else if (word === 'EXCEPTION' && top === 'begin')
    {
      // The section replaces the block's statements: its handlers are one level deeper.
      i = add('header', stack.length - 1, i, i);
      stack[stack.length - 1] = 'exception';
    }
    else if (word === 'WHEN' && (top === 'exception' || top === 'handler'))
    {
      if (top === 'handler') stack.pop();
      i = add('header', stack.length, i, find(i, ['THEN']));
      stack.push('handler');
    }
    else if (word === 'END')
    {
      // END closes the innermost block. A block with handlers closes the last handler too.
      if (top === 'handler') stack.pop();
      stack.pop();
      i = add('header', stack.length, i, find(i, [';']));
    }
    else if (word === 'IF')
    {
      i = add('header', stack.length, i, find(i, ['THEN']));
      stack.push('if');
    }
    else if (word === 'ELSIF' && top === 'if') i = add('header', stack.length - 1, i, find(i, ['THEN']));
    else if (word === 'ELSE' && top === 'if') i = add('header', stack.length - 1, i, i);
    else if (word === 'LOOP')
    {
      i = add('header', stack.length, i, i);
      stack.push('loop');
    }
    else if (word === 'FOR' || word === 'FOREACH' || word === 'WHILE')
    {
      const loop = find(i, ['LOOP']);
      const into = tokens.findIndex((token, at) => at > i && at < loop && upper(token) === 'IN');
      const query = word === 'FOR' && into > 0 && QUERY.test(tokens[into + 1]?.value ?? '') ? into + 1 : -1;
      if (query > 0)
      {
        // FOR ... IN, the query one level deeper, then LOOP on its own line.
        add('header', stack.length, i, into);
        add('sql', stack.length + 1, query, loop - 1);
        i = add('header', stack.length, loop, loop);
      }
      else i = add('header', stack.length, i, loop);
      stack.push('loop');
    }
    else
    {
      const end = find(i, [';']);
      i = add(QUERY.test(tokens[i].value) ? 'sql' : 'statement', stack.length, i, end);
    }
  }
  comments(body.length);
  if (stack.length) throw new Error(`PL/pgSQL body ends inside ${stack.at(-1)}`);
  return units;
}

// The texts that pgFormatter must format: each SQL statement, in unit order, with PERFORM
// formatted as SELECT. The last text joins the other units. Only its keyword casing is used,
// so pgFormatter stays the one authority on casing.
export function plpgsqlQueries(body, units)
{
  const queries = units.filter(unit => unit.kind === 'sql').map(unit =>
  {
    const text = body.slice(unit.start, unit.end);
    return /^PERFORM\b/i.test(text) ? text.replace(/^PERFORM/i, 'SELECT') : text;
  });
  const other = units.filter(unit => unit.kind === 'header' || unit.kind === 'statement');
  return [...queries, other.map(unit => body.slice(unit.start, unit.end)).join('\n')];
}

export function renderPlpgsql(body, units, formatted)
{
  const lines = [];
  let query = 0;
  // The formatted words of the other units, in order. The signature check guarantees that
  // they are the same tokens.
  const cased = sqlTokens(formatted.at(-1)).filter(token => token.kind === 'word');
  let word = 0;
  // pgFormatter does not know every PL/pgSQL keyword, such as FOREACH. The word that opens a
  // block header, and a closing LOOP or THEN, are keywords by their position.
  function recase(start, end, header)
  {
    let text = '', at = start;
    const tokens = sqlTokens(body.slice(start, end));
    tokens.forEach((token, index) =>
    {
      text += body.slice(at, start + token.start);
      const value = token.kind === 'word' ? cased[word++].value : token.value;
      const keyword = header && (!index || (index === tokens.length - 1 && /^(LOOP|THEN)$/i.test(value)));
      text += keyword ? value.toUpperCase() : value;
      at = start + token.end;
    });
    return text + body.slice(at, end);
  }
  for (const unit of units)
  {
    const pad = ' '.repeat(unit.depth * SPACES);
    if (unit.kind === 'comment') lines.push(pad + unit.text);
    else if (unit.kind === 'sql')
    {
      let text = formatted[query++].replace(/\s+$/, '');
      if (/^PERFORM\b/i.test(body.slice(unit.start, unit.end))) text = text.replace(/^SELECT/, 'PERFORM');
      for (const line of text.split('\n')) if (line.trim()) lines.push(pad + line.replace(/\s+$/, ''));
    }
    else
    {
      const first = indentOf(body, unit.start);
      const parts = recase(unit.start, unit.end, unit.kind === 'header').split('\n').filter((line, index) => !index || line.trim());
      // A keyword alone on the first line, such as EXIT before WHEN, joins the next line.
      if (parts.length > 1 && /^\s*[A-Za-z_]+\s*$/.test(parts[0])) parts.splice(0, 2, `${parts[0].trim()} ${parts[1].trim()}`);
      parts.forEach((line, index) =>
      {
        if (!index) lines.push(pad + line.trim());
        else
        {
          // The parts of a CASE expression keep their place: its END aligns with the line that
          // opens it. A LOOP or THEN alone on the last line of a header aligns with the header.
          const relative = line.match(/^[ \t]*/)[0].length - first;
          const minimum = /^(WHEN|ELSE|END)\b|^(LOOP|THEN)$/i.test(line.trim()) ? 0 : SPACES;
          lines.push(pad + ' '.repeat(Math.max(minimum, relative)) + line.trim());
        }
      });
    }
  }
  return '\n' + lines.join('\n') + '\n';
}
