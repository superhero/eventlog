import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The Makefile as the tests of the targets read it (RFC 0059). The tests parse the rules, the
// .PHONY list and the help text from the file itself, so a new target or variable is tested
// with no change to this file.
export const root = resolve(import.meta.dirname, '../..');

export interface Rule
{
  prerequisites: string[];
  recipe: string[];
}

export interface Makefile
{
  rules: Map<string, Rule>;
  phony: string[];
  // Each variable that a rule or a definition reads as $(NAME).
  variables: string[];
  // The help entries: the first name of each entry is the target, the others are its aliases.
  help: string[][];
  // The lines outside the help text, for the checks of each line.
  lines: string[];
}

export function readMakefile(): Makefile
{
  const rules = new Map<string, Rule>();
  const lines: string[] = [];
  const helpLines: string[] = [];
  let inside: 'help' | 'other' | undefined;
  let rule: Rule | undefined;
  for (const line of readFileSync(resolve(root, 'Makefile'), 'utf8').split('\n'))
  {
    if (inside)
    {
      if (line === 'endef') inside = undefined;
      else if (inside === 'help') helpLines.push(line);
      continue;
    }
    const definition = /^define (\w+)$/u.exec(line);
    if (definition)
    {
      inside = definition[1] === 'HELP' ? 'help' : 'other';
      continue;
    }
    lines.push(line);
    if (line.startsWith('\t'))
    {
      rule?.recipe.push(line.slice(1));
      continue;
    }
    if (line.trim() === '' || line.startsWith('#')) continue;
    // A rule can name more than one target, such as sql js md.
    const match = /^([a-z][a-z -]*?)\s*:(?![:=])\s*(.*)$/u.exec(line);
    rule = match ? { prerequisites: match[2]!.split(/\s+/u).filter(Boolean), recipe: [] } : undefined;
    if (match) for (const target of match[1]!.split(/\s+/u)) rules.set(target, rule!);
  }
  const joined = lines.join('\n').replace(/\\\n/gu, ' ');
  const phony = /^\.PHONY:(.*)$/mu.exec(joined)?.[1]?.split(/\s+/u).filter(Boolean) ?? [];
  // A name that the Makefile defines with a plain "=" is a macro of the recipes, such as
  // SETTINGS, not a variable that a caller gives.
  const macros = new Set([...joined.matchAll(/^([A-Z][A-Z0-9_]*) = /gmu)].map(match => match[1]!));
  // A name that starts with MAKE, such as MAKECMDGOALS, is a variable of make itself.
  const variables = [...new Set([...joined.matchAll(/\$\(([A-Z][A-Z0-9_]*)\)/gu)].map(match => match[1]!))].filter(name => !macros.has(name) && !name.startsWith('MAKE')).sort();
  // A part that starts with ./ names a script that runs the target, such as ./config, not an
  // alias of make.
  const help = helpLines.filter(line => /^ {2}make\b/u.test(line)).map(line =>
    [...new Set(line.trim().split(' | ').filter(part => !part.startsWith('./')).map(part => part.replace(/^make\b\s*/u, '').split(/[\s[]/u)[0] || 'all'))]);
  return { rules, phony, variables, help, lines };
}

// Runs make -n in the root with the given arguments. The variables of the Makefile and the
// MAKEFLAGS of a calling make are removed from the environment, so only the arguments count.
export function plan(args: string[], environment: NodeJS.ProcessEnv = {}): { status: number | null; output: string; lines: string[] }
{
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of ['MAKEFLAGS', 'MFLAGS', 'MAKELEVEL', 'MAKEOVERRIDES', ...readMakefile().variables]) delete env[name];
  const result = spawnSync('make', ['-n', '--no-print-directory', ...args], { cwd: root, env: { ...env, ...environment }, encoding: 'utf8' });
  // make -n prints a continued line with its backslashes. The tests compare the commands, so
  // each line is joined and its white space is made single.
  const output = `${result.stdout}${result.stderr}`.replace(/\\\n\s*/gu, ' ').replace(/[ \t]+/gu, ' ');
  return { status: result.status, output, lines: output.split('\n').map(line => line.trim()).filter(Boolean) };
}

// The index of the first line that has the command as whole words, or -1.
export function lineOf(lines: string[], command: string): number
{
  return lines.findIndex(line => ` ${line} `.includes(` ${command} `));
}
