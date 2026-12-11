import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { basename } from 'node:path';

// Each scenario names the test that proves it, and each test has a scenario, so the developer
// can review coverage in the feature files (ADR A10, SOP 0013).
const tagPattern = /@(pgtap|qa):([a-z0-9-]+)|@(untested|planned)\b/gu;

export function featureCoverageDiagnostics({ features, pgtap, qa, probes })
{
  const diagnostics = [], named = { pgtap: new Set(), qa: new Set() };
  const known = { pgtap: new Set(pgtap), qa: new Set(qa) };
  for (const { file, source } of features)
  {
    let feature = false, rule = false, pending = false, proven = false, partial = false, note = false;
    for (const [index, line] of source.split('\n').entries())
    {
      const text = line.trim();
      if (text.startsWith('# Not checked:')) note = true;
      else if (text.startsWith('@'))
      {
        pending = true;
        partial ||= /@partial\b/u.test(text);
        for (const [tag, kind, name] of text.matchAll(tagPattern))
        {
          if (!kind) continue;
          proven = true;
          named[kind].add(name);
          if (!known[kind].has(name)) diagnostics.push({ file, line: index + 1, message: `${tag} names no test` });
        }
      }
      else if (text.startsWith('Feature:'))
      {
        feature = pending; pending = proven = partial = note = false;
      }
      else if (text.startsWith('Rule:'))
      {
        rule = pending; pending = proven = partial = note = false;
      }
      else if (/^Scenario( Outline)?:/u.test(text))
      {
        if (!feature && !rule && !pending) diagnostics.push({ file, line: index + 1, message: 'scenario has no test tag' });
        // A partly proven scenario names its test, and the steps that the test does not check.
        if (partial && !proven) diagnostics.push({ file, line: index + 1, message: '@partial needs a test tag on the scenario' });
        if (partial && !note) diagnostics.push({ file, line: index + 1, message: '@partial needs a "# Not checked:" comment' });
        pending = proven = partial = note = false;
      }
    }
  }
  for (const name of pgtap) if (!named.pgtap.has(name)) diagnostics.push({ file: `tests/pgtap/${name}.sql`, line: 1, message: 'no scenario names this test' });
  for (const name of probes) if (!named.qa.has(name)) diagnostics.push({ file: `qa/${name}.js`, line: 1, message: 'no scenario names this probe' });
  return diagnostics;
}

export function checkFeatureCoverage()
{
  const list = (directory, extension) => readdirSync(directory).filter(file => file.endsWith(extension)).sort();
  const features = list('tests', '.feature').map(file => ({ file: `tests/${file}`, source: readFileSync(`tests/${file}`, 'utf8') }));
  const probes = [...readFileSync('qa/integration.js', 'utf8').matchAll(/^import \{ validate\w* \} from '\.\/([a-z-]+)\.js';/gmu)].map(match => match[1]);
  const qa = list('qa', '.js').map(file => basename(file, '.js')).filter(name => existsSync(`qa/${name}.js`));
  const findings = featureCoverageDiagnostics({ features, pgtap: list('tests/pgtap', '.sql').map(file => basename(file, '.sql')), qa, probes });
  for (const finding of findings) console.error(`${finding.file}:${finding.line}: ${finding.message}`);
  if (findings.length) throw new Error(`${findings.length} feature coverage findings (SOP 0013)`);
}
