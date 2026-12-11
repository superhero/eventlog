// Locate PostgreSQL dollar strings without mistaking quoted identifiers, SQL
// strings or nested comments for delimiters. Offsets refer to original source.
export function dollarBodies(source)
{
  const bodies = [];
  let statementStart = 0;
  for (let i = 0; i < source.length;)
  {
    if (source.startsWith('--', i))
    {
      const end = source.indexOf('\n', i); i = end < 0 ? source.length : end + 1;
    }
    else if (source.startsWith('/*', i))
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
    }
    else if (source[i] === "'" || source[i] === '"')
    {
      const quote = source[i];
      const escaped = quote === "'" && /[eE]/.test(source[i - 1] || '') && !/[\w$]/.test(source[i - 2] || '');
      i++;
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
    }
    else if (source[i] === '$' && !/[\w$]/.test(source[i - 1] || ''))
    {
      const tag = source.slice(i).match(/^\$(?:[a-zA-Z_]\w*)?\$/)?.[0];
      if (!tag)
      {
        i++; continue;
      }
      const end = source.indexOf(tag, i + tag.length);
      if (end < 0) throw new Error(`Unterminated dollar string at offset ${i}`);
      bodies.push({ statementStart, start: i, end: end + tag.length, bodyStart: i + tag.length, body: source.slice(i + tag.length, end) });
      i = end + tag.length;
    }
    else
    {
      if (source[i] === ';') statementStart = i + 1; i++;
    }
  }
  return bodies;
}

export function protectBodies(source, protect = () => true)
{
  let prefix = '__QA_DOLLAR_BODY_';
  while (source.includes(prefix)) prefix += '_';
  const replacements = [];
  let offset = 0, masked = '';
  function opaqueBodies(text, base = 0)
  {
    return dollarBodies(text).flatMap(body =>
    {
      const absolute = { ...body, start: body.start + base, end: body.end + base,
        bodyStart: body.bodyStart + base, statementStart: body.statementStart + base };
      return protect(absolute) ? [absolute] : opaqueBodies(body.body, absolute.bodyStart);
    });
  }
  for (const [index, body] of opaqueBodies(source).entries())
  {
    const token = `'${prefix}${index}__'`;
    const leading = source.slice(offset, body.start);
    const as = leading.match(/\bAS\s*$/i);
    if (as)
    {
      const asToken = `${prefix}AS_${index}__`;
      masked += leading.slice(0, as.index) + asToken + ' ' + token;
      replacements.push([asToken, 'AS']);
    }
    else masked += leading + token;
    replacements.push([token, source.slice(body.start, body.end)]);
    offset = body.end;
  }
  masked += source.slice(offset);
  return { masked, restore: text =>
  {
    for (const [token, original] of replacements)
    {
      if (text.split(token).length !== 2) throw new Error('pgFormatter did not preserve a protected body token');
      text = text.replace(token, () => original);
    }
    return text;
  } };
}
