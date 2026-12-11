import assert from 'node:assert/strict';
import { Then, When, type DataTable, type QuickPickleWorld } from 'quickpickle';
import { lineOf, plan, readMakefile } from './makefile.js';

// The steps of make.feature (RFC 0059, layer 1). Each step reads the Makefile again, so a
// scenario always tests the current file.

interface PlanWorld extends QuickPickleWorld
{
  rows?: { target: string; variables: string[]; text: string; output: string }[];
  stopped?: { status: number | null; output: string };
}

const words = (text: string | undefined): string[] => (text ?? '').split(/\s+/u).filter(Boolean);

Then('each target in .PHONY has a rule, and each rule is in .PHONY', () =>
{
  const { rules, phony } = readMakefile();
  assert.deepEqual(phony.filter(target => !rules.has(target)), [], 'targets in .PHONY without a rule');
  assert.deepEqual([...rules.keys()].filter(target => !phony.includes(target)), [], 'rules that are not in .PHONY');
});

Then('each target in .PHONY has a help entry, except:', (_world: PlanWorld, table: DataTable) =>
{
  const { phony, help } = readMakefile();
  const excepted = table.hashes().map(row => row.target ?? '');
  const named = new Set(help.flat());
  assert.deepEqual(phony.filter(target => !named.has(target) && !excepted.includes(target)), [], 'targets without a help entry');
  assert.deepEqual(excepted.filter(target => named.has(target)), [], 'an exception that has a help entry now');
});

Then('each help entry names a rule', () =>
{
  const { rules, help } = readMakefile();
  assert.deepEqual(help.flat().filter(name => !rules.has(name)), [], 'help entries that name no rule');
});

Then('each alias of the help has its target as its only prerequisite, and no commands', () =>
{
  const { rules, help } = readMakefile();
  for (const [target, ...aliases] of help)
  {
    for (const alias of aliases)
    {
      assert.deepEqual(rules.get(alias), { prerequisites: [target], recipe: [] }, `the alias ${alias} of ${target}`);
    }
  }
});

Then('make -n of each alias prints the same commands as make -n of its target', () =>
{
  for (const [target, ...aliases] of readMakefile().help)
  {
    // A target with no alias has nothing to compare. bench-compare also stops without its
    // reports, which the scenario of bench-compare checks.
    if (!target || !aliases.length) continue;
    const expected = plan([target]);
    assert.equal(expected.status, 0, `make -n ${target}: ${expected.output}`);
    for (const alias of aliases) assert.equal(plan([alias]).output, expected.output, `make -n ${alias} against make -n ${target}`);
  }
});

Then('make -n with no target prints the same commands as make -n all', () =>
{
  assert.equal(plan([]).output, plan(['all']).output);
});

// make -n still runs a recipe line with a + prefix or with $(MAKE), and each $(shell ...) when
// it expands the Makefile. A new line of these types would make the dry run of the tests run a
// real command.
Then('no line of the Makefile runs in a dry run, except:', (_world: PlanWorld, table: DataTable) =>
{
  const excepted = table.hashes().map(row => row.line ?? '');
  const found = readMakefile().lines.filter(line => /\$[({]shell\b|\$[({]MAKE[)}]|^\t[@-]*\+/u.test(line) && !excepted.includes(line.trim()));
  assert.deepEqual(found, []);
});

Then('no recipe line starts node or npx, because package.json names each Node.js command \\(SOP 0007)', () =>
{
  const found = [...readMakefile().rules].flatMap(([target, rule]) => rule.recipe.filter(line => /(^|[\s;&|(])(node|npx)\s/u.test(line)).map(line => `${target}: ${line}`));
  assert.deepEqual(found, []);
});

function runRows(world: PlanWorld, table: DataTable, column: 'expected' | 'absent'): void
{
  world.rows = table.hashes().map(row =>
  {
    const variables = words(row.variables);
    const result = plan([row.target!, ...variables]);
    assert.equal(result.status, 0, `make -n ${row.target} ${variables.join(' ')}: ${result.output}`);
    return { target: row.target!, variables, text: row[column]!, output: result.output };
  });
}

When('make -n runs each target with the variables of a row:', (world: PlanWorld, table: DataTable) =>
{
  runRows(world, table, 'expected');
});

When('make -n runs each target with the variables of a row, and the text must be absent:', (world: PlanWorld, table: DataTable) =>
{
  runRows(world, table, 'absent');
});

Then('each command has the value of its variable', (world: PlanWorld) =>
{
  const missing = world.rows!.filter(row => !row.output.includes(row.text));
  assert.deepEqual(missing.map(row => `make -n ${row.target} ${row.variables.join(' ')}: no "${row.text}" in\n${row.output}`), []);
});

Then('no command has the absent text', (world: PlanWorld) =>
{
  const found = world.rows!.filter(row => row.output.includes(row.text));
  assert.deepEqual(found.map(row => `make -n ${row.target} ${row.variables.join(' ')}: "${row.text}" in\n${row.output}`), []);
});

Then('each variable that the Makefile reads has a row in the table', (world: PlanWorld) =>
{
  const tested = new Set(world.rows!.flatMap(row => row.variables.map(variable => variable.split('=')[0])));
  assert.deepEqual(readMakefile().variables.filter(variable => !tested.has(variable)), [], 'variables without a row');
});

When('make -n runs {string} with no REFERENCE', (world: PlanWorld, target: string) =>
{
  world.stopped = plan([target]);
});

When('make -n runs {string} with REFERENCE {string} and no REPORT', (world: PlanWorld, target: string, reference: string) =>
{
  world.stopped = plan([target, `REFERENCE=${reference}`]);
});

When('make -n runs {string} with an empty BENCH_VOLUMES', (world: PlanWorld, target: string) =>
{
  world.stopped = plan([target, 'BENCH_VOLUMES=']);
});

// The shell variable ENV names the start file of sh (POSIX), so the Makefile ignores an exported
// ENV, and only ENV on the command line or EVENTLOG_ENV selects the environment (RFC 0058).
When('make -n runs {string} with the shell variable ENV {string}', (world: PlanWorld, target: string, value: string) =>
{
  world.stopped = plan([target], { ENV: value });
});

Then('the plan has {string}', (world: PlanWorld, text: string) =>
{
  assert.equal(world.stopped!.status, 0, world.stopped!.output);
  assert.ok(world.stopped!.output.includes(text), world.stopped!.output);
});

Then('make stops with the error {string}', (world: PlanWorld, message: string) =>
{
  assert.notEqual(world.stopped!.status, 0);
  assert.ok(world.stopped!.output.includes(message), world.stopped!.output);
});

Then('make -n of each target prints the first command before the second:', (_world: PlanWorld, table: DataTable) =>
{
  const wrong: string[] = [];
  for (const row of table.hashes())
  {
    const result = plan([row.target!]);
    assert.equal(result.status, 0, `make -n ${row.target}: ${result.output}`);
    const first = lineOf(result.lines, row.first!), second = lineOf(result.lines, row.second!);
    if (first < 0 || second < 0 || first > second) wrong.push(`make -n ${row.target}: "${row.first}" at ${first}, "${row.second}" at ${second}`);
  }
  assert.deepEqual(wrong, []);
});
