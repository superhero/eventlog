import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Recognized call sites are deliberately explicit: JavaScript values elsewhere
// (schemas, messages, generated validator bodies) are never treated as SQL.
export function embeddedQueries(source, receivers = ['plv8'])
{
  const { parse } = require('acorn');
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowReturnOutsideFunction: true });
  const queries = [];
  function visit(node)
  {
    if (!node || typeof node !== 'object') return;
    const callee = node.type === 'CallExpression' ? node.callee : null;
    if (callee?.type === 'MemberExpression' && !callee.computed &&
        callee.object.type === 'Identifier' && receivers.includes(callee.object.name) &&
        ['execute', 'query'].includes(callee.property.name))
    {
      const argument = node.arguments[0];
      if (argument?.type === 'Literal' && typeof argument.value === 'string')
      {
        queries.push({ start: argument.start, end: argument.end, sql: argument.value,
          restore: formatted => JSON.stringify(formatted.trimEnd()) });
      }
      else if (argument?.type === 'TemplateLiteral')
      {
        let prefix = 'QAINTERPOLATION';
        while (source.includes(prefix)) prefix += 'X';
        const holes = argument.expressions.map((expression, i) =>
        {
          const call = expression.type === 'CallExpression' ? expression.callee : null;
          const quote = call?.type === 'MemberExpression' && call.object.name === 'plv8' &&
            call.property.name === 'quote_literal' ? `$${prefix}${i}BODY$` : '';
          return { token: quote + `${prefix}${i}X` + quote,
            original: '${' + source.slice(expression.start, expression.end) + '}' };
        });
        const sql = argument.quasis.map((part, i) =>
        {
          if (part.value.cooked === null) throw new Error('Invalid SQL template escape');
          return part.value.cooked + (holes[i]?.token || '');
        }).join('');
        queries.push({ start: argument.start, end: argument.end, sql, restore: formatted =>
        {
          let text = formatted.trimEnd().replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
          for (const hole of holes)
          {
            if (text.split(hole.token).length !== 2) throw new Error('pgFormatter did not preserve a SQL interpolation');
            text = text.replace(hole.token, () => hole.original);
          }
          return '`' + text + '`';
        } });
      }
    }
    for (const value of Object.values(node))
    {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  }
  visit(tree);
  return queries;
}
