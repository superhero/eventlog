import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { sqlFiles } from './format.js';

// The setup administrator runs sql/0-* and sql/1-*. Each other kernel file switches to the owner
// first, so the owner owns its objects, and a new file cannot forget it (RFC 0049). build.js
// writes the switch into the files that it generates, so this check reads sql/ only.
export function kernelOwnerDiagnostics(files)
{
  const diagnostics = [];
  for (const { file, source } of files)
  {
    const statements = source.replace(/^\s*--.*$/gmu, '').trim();
    const administrator = /^[01]-/u.test(basename(file));
    if (administrator && /\bSET\s+(?:LOCAL\s+)?ROLE\b/iu.test(statements)) diagnostics.push(`${file}: the setup administrator runs this file, so it must not switch the role`);
    if (!administrator && !statements.startsWith('SET ROLE owner_log;')) diagnostics.push(`${file}: start with SET ROLE owner_log;, so the owner owns the objects of this file`);
    else if (!administrator && /\b(?:RESET\s+ROLE|SET\s+(?:LOCAL\s+)?ROLE)\b/iu.test(statements.slice('SET ROLE owner_log;'.length))) diagnostics.push(`${file}: switch the role only once, at the start`);
  }
  return diagnostics;
}

export function checkKernelOwner()
{
  const diagnostics = kernelOwnerDiagnostics(sqlFiles('sql').map(file => ({ file, source: readFileSync(file, 'utf8') })));
  if (diagnostics.length) throw new Error(diagnostics.join('\n'));
}
