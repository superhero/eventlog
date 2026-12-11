import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatJavaScript } from './js-style.js';
import { sqlSignature, allmanDiagnostics } from './sql-layout.js';
import { embeddedQueries } from './embedded-sql.js';
import { routineLanguage } from './sql-tokens.js';
import { dollarBodies, protectBodies } from './sql-bodies.js';
import { plpgsqlUnits, plpgsqlQueries, renderPlpgsql, protectRowsFrom } from './plpgsql-layout.js';
export function sqlFiles(dir)
{
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory()
    ? sqlFiles(`${dir}/${e.name}`) : e.name.endsWith('.sql') ? [`${dir}/${e.name}`] : []).sort();
}
export const authoredSql = () => ['sql', 'lineage', 'migrations', 'tests/pgtap'].flatMap(sqlFiles);
export function run(command, args, options = {})
{
  const result = spawnSync(command, args, { stdio: 'inherit', timeout: 300_000, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (exit ${result.status}, signal ${result.signal})`);
  return result;
}
export const authoredJavaScript = () => ['build.js', ...['src/plv8', 'src/config', 'qa'].flatMap(dir =>
  readdirSync(dir).filter(file => file.endsWith('.js')).sort().map(file => `${dir}/${file}`))];
export const formatFiles = () => [...authoredSql(), ...authoredJavaScript()];
function pgFormat(inputs)
{
  if (!inputs.length) return [];
  const masks = inputs.map(input => protectRowsFrom(input.source));
  const result = run('docker', ['run', '--rm', '--label', `eventlog.qa.run=${process.env.QA_RUN_ID || 'ci'}`, '--cpus', '0.5', '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128', '--network', 'none', '-i', '-v',
    `${resolve('qa/pgformat.py')}:/qa-pgformat.py:ro`, '-v', `${resolve('qa/pgformat-allman.pl')}:/qa-pgformat-allman.pl:ro`, 'eventlog-qa-tools:local',
    'python', '/qa-pgformat.py'], {
    input: JSON.stringify(inputs.map((input, i) => ({ ...input, source: masks[i].masked }))),
    encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024,
  });
  const outputs = JSON.parse(result.stdout);
  if (outputs.length !== inputs.length) throw new Error('pgFormatter output count mismatch');
  for (const [i, input] of inputs.entries()) if (sqlSignature(masks[i].masked) !== sqlSignature(outputs[i]))
    throw new Error(`${input.file}:${input.line || 1}:1: pgFormatter changed SQL tokens or literal values; no output accepted`);
  return outputs.map((output, i) => masks[i].restore(output));
}
export function format(write = false, files = formatFiles())
{
  let failures = 0;
  const inputs = files.map(file =>
  {
    const original = readFileSync(file, 'utf8');
    function extract(source, receivers, offset = 0)
    {
      try
      {
        return embeddedQueries(source, receivers).map(query => ({ ...query,
          start: query.start + offset, end: query.end + offset }));
      }
      catch (error)
      {
        const position = offset + (error.pos || 0);
        const line = original.slice(0, position).split('\n').length;
        const column = position - original.lastIndexOf('\n', position - 1);
        throw new Error(`${file}:${line}:${column}: embedded SQL extraction: ${error.message}`);
      }
    }
    const queries = file.endsWith('.js') ? extract(original, ['client', 'pool']) :
      dollarBodies(original).filter(body => routineLanguage(original, body) === 'plv8').flatMap(body =>
        extract(body.body, ['plv8'], body.bodyStart));
    queries.sort((a, b) => a.start - b.start);
    for (let i = 1; i < queries.length; i++) if (queries[i].start < queries[i - 1].end)
      throw new Error(`${file}:1: overlapping embedded SQL calls require review`);
    return { file, original, queries };
  });
  const queryInputs = inputs.flatMap(input => input.queries.map(query => ({ file: input.file,
    line: input.original.slice(0, query.start).split('\n').length, source: /;\s*$/.test(query.sql) ? query.sql : query.sql + '\n;' })));
  const queryMasks = queryInputs.map(input => ({ ...input, ...protectBodies(input.source) }));
  // PL/pgSQL bodies are laid out block by block, with each SQL statement formatted on its own
  // (RFC 0011). The whole-file pass below then leaves them alone. Their statements share one
  // pgFormatter run with the embedded queries, since neither changes the other.
  const plans = inputs.filter(input => !input.file.endsWith('.js')).flatMap(input =>
    dollarBodies(input.original).filter(body => routineLanguage(input.original, body) === 'plpgsql').map(body =>
    {
      const line = input.original.slice(0, body.bodyStart).split('\n').length;
      try
      {
        const units = plpgsqlUnits(body.body);
        return { input, body, line, units, queries: plpgsqlQueries(body.body, units) };
      }
      catch (error)
      {
        throw new Error(`${input.file}:${line}:1: PL/pgSQL layout: ${error.message}`);
      }
    }));
  const statementMasks = plans.flatMap(plan => plan.queries.map(query => ({ file: plan.input.file, line: plan.line, ...protectBodies(query) })));
  const masks = [...queryMasks, ...statementMasks];
  const formatted = pgFormat(masks.map(({ file, line, masked }) => ({ file, line, source: masked })))
    .map((output, i) => masks[i].restore(output));
  const queries = formatted.slice(0, queryMasks.length);
  const statements = formatted.slice(queryMasks.length);
  let queryIndex = 0;
  for (const input of inputs)
  {
    const replacements = input.queries.map(query => ({ ...query, text: query.restore(queries[queryIndex++]) }));
    let source = input.original;
    for (const replacement of replacements.reverse()) source = source.slice(0, replacement.start) + replacement.text + source.slice(replacement.end);
    if (input.file.endsWith('.js')) source = formatJavaScript(source, { file: input.file });
    else
    {
      for (const body of dollarBodies(source).filter(body => routineLanguage(source, body) === 'plv8').reverse())
      {
        const content = formatJavaScript(body.body, { plv8: true, file: input.file,
          line: source.slice(0, body.bodyStart).split('\n').length });
        source = source.slice(0, body.bodyStart) + content + source.slice(body.bodyStart + body.body.length);
      }
    }
    input.source = source;
  }
  // The plv8 formatting above moved the PL/pgSQL bodies but did not change them.
  for (const input of inputs.filter(input => !input.file.endsWith('.js')))
  {
    const moved = dollarBodies(input.source).filter(body => routineLanguage(input.source, body) === 'plpgsql');
    const own = plans.filter(plan => plan.input === input);
    if (moved.length !== own.length || own.some((plan, i) => plan.body.body !== moved[i].body))
      throw new Error(`${input.file}:1: PL/pgSQL bodies changed while formatting plv8 bodies`);
    own.forEach((plan, i) => plan.body = moved[i]);
  }
  let statementIndex = 0;
  for (const plan of plans)
  {
    plan.text = renderPlpgsql(plan.body.body, plan.units, statements.slice(statementIndex, statementIndex += plan.queries.length));
  }
  // The whole-file pass sees each PL/pgSQL body as one placeholder word, so the routine header
  // keeps its layout, and the laid-out body is put back afterwards.
  for (const input of inputs.filter(input => !input.file.endsWith('.js')))
  {
    let mark = 'qa_plpgsql_body_';
    while (input.source.includes(mark)) mark += '_';
    const laidOut = plans.filter(plan => plan.input === input);
    laidOut.forEach((plan, index) => plan.mark = `${mark}${index}`);
    for (const plan of [...laidOut].reverse())
    {
      input.source = input.source.slice(0, plan.body.bodyStart) + `\n${plan.mark}\n` + input.source.slice(plan.body.bodyStart + plan.body.body.length);
    }
    const masked = protectBodies(input.source, body => !['sql', 'plpgsql'].includes(routineLanguage(input.source, body)));
    input.masked = masked.masked;
    input.restore = text =>
    {
      text = masked.restore(text);
      for (const plan of laidOut)
      {
        const pattern = new RegExp(`(\\$[A-Za-z_]*\\$)\\s*${plan.mark}\\s*(\\$[A-Za-z_]*\\$)`);
        if (!pattern.test(text)) throw new Error('pgFormatter did not preserve a PL/pgSQL body placeholder');
        text = text.replace(pattern, (_, open, close) => open + plan.text + close);
      }
      return text;
    };
  }
  const sqlInputs = inputs.filter(input => !input.file.endsWith('.js'));
  const outputs = pgFormat(sqlInputs.map(({ file, masked }) => ({ file, source: masked })));
  let sqlIndex = 0;
  for (const { file, original, source, restore } of inputs)
  {
    let formatted;
    try
    {
      formatted = restore ? restore(outputs[sqlIndex++]) : source;
    }
    catch (error)
    {
      throw new Error(`${file}:1: ${error.message}`);
    }
    const findings = allmanDiagnostics(formatted, file.endsWith('.js'));
    if (findings.length)
    {
      const finding = findings[0];
      const line = formatted.slice(0, finding.start).split('\n').length;
      const column = finding.start - formatted.lastIndexOf('\n', finding.start - 1);
      throw new Error(`${file}:${line}:${column}: ${finding.message}; pgFormatter profile needs correction`);
    }
    if (formatted !== original)
    {
      if (write) writeFileSync(file, formatted);
      else
      {
        const a = original.split('\n'), b = formatted.split('\n');
        const line = a.findIndex((value, i) => value !== b[i]) + 1 || Math.min(a.length, b.length);
        console.error(`${file}:${line}:1: Formatting output differs; run make format`);
        failures++;
      }
    }
  }
  if (failures) throw new Error(`${failures} files need formatting`);
}
if (process.argv[1] === resolve('qa/format.js'))
{
  try
  {
    // --only sql formats the SQL files, with their plv8 bodies. --only js formats the
    // JavaScript files, with their embedded SQL. Without --only, both run.
    const flag = process.argv.indexOf('--only');
    const only = flag < 0 ? 'all' : process.argv[flag + 1];
    const files = { all: formatFiles, sql: authoredSql, js: authoredJavaScript }[only];
    if (!files) throw new Error('--only takes sql or js');
    format(process.argv.includes('--write'), files());
  }
  catch (error)
  {
    console.error(error.message); process.exitCode = 1;
  }
}
