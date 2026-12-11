import { parse } from 'acorn';
import { readFileSync } from 'node:fs';
import { sqlFiles } from './format.js';
import { routineLanguage } from './sql-tokens.js';
import { dollarBodies } from './sql-bodies.js';
export function checkPlv8(files = [...sqlFiles('sql'), ...sqlFiles('lineage'), 'build/ajv.sql', 'build/avro.sql'])
{
  let failed = false;
  for (const file of files)
  {
    const source = readFileSync(file, 'utf8');
    for (const body of dollarBodies(source))
    {
      if (routineLanguage(source, body) !== 'plv8') continue;
      try
      {
        parse(body.body, { ecmaVersion: 2021, allowReturnOutsideFunction: true });
      }
      catch (error)
      {
        const line = source.slice(0, body.bodyStart).split('\n').length + error.loc.line - 1;
        console.error(`${file}:${line}:${error.loc.column + 1}: PLV8 JavaScript: ${error.message}`);
        failed = true;
      }
    }
  }
  if (failed) throw new Error('PLV8 JavaScript syntax validation failed');
}
