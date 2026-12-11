import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let linter, config;

// Parsing both versions catches automatic-semicolon-insertion changes. Raw
// tokens and comments additionally protect strings, regexes and template data.
function signature(source, plv8)
{
  const { parse } = require('acorn');
  const tokens = [], comments = [];
  const tree = parse(source, {
    ecmaVersion: plv8 ? 2021 : 'latest', sourceType: plv8 ? 'script' : 'module',
    allowReturnOutsideFunction: plv8,
    onToken: token => tokens.push([token.type.label, source.slice(token.start, token.end)]),
    onComment: (block, text) => comments.push([block, text]),
  });
  return JSON.stringify({ tree, tokens, comments }, (key, value) =>
    ['start', 'end', 'loc', 'range'].includes(key) ? undefined : value);
}

export function formatJavaScript(source, { plv8 = false, file = 'JavaScript', line = 1 } = {})
{
  if (!linter)
  {
    const { Linter } = require('eslint');
    linter = new Linter();
    config = require('./eslint.config.js').default;
  }
  const effective = plv8 ? [...config, { languageOptions: {
    ecmaVersion: 2021, sourceType: 'script', parserOptions: { ecmaFeatures: { globalReturn: true } },
  } }] : config;
  const result = linter.verifyAndFix(source, effective, { filename: 'authored.js', allowInlineConfig: false });
  if (result.messages.length)
  {
    throw new Error(result.messages.map(message =>
      `${file}:${line + (message.line || 1) - 1}:${message.column || 1}: ${message.ruleId || 'JavaScript'}: ${message.message}`).join('\n'));
  }
  if (result.output !== source && signature(source, plv8) !== signature(result.output, plv8))
    throw new Error(`${file}:${line}:1: JavaScript layout changed syntax, tokens or comments; no output accepted`);
  return result.output;
}
