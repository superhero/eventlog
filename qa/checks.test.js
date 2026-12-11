import { test, after } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format, run } from './format.js';
import { checkPlv8 } from './javascript.js';

// Each format run starts pgFormatter containers, so the formatter fixtures share one run.
// The first test that needs a result formats every registered fixture, then checks that a
// second run changes nothing.
const fixtures = [];
let sharedDir;
function sharedFixture(name, source)
{
  const fixture = { name, source };
  fixtures.push(fixture);
  return () =>
  {
    if (!sharedDir)
    {
      sharedDir = mkdtempSync(join(tmpdir(), 'eventlog-shared-'));
      for (const each of fixtures) writeFileSync(each.file = join(sharedDir, each.name), each.source);
      format(true, fixtures.map(each => each.file));
      format(false, fixtures.map(each => each.file));
    }
    return { file: fixture.file, text: readFileSync(fixture.file, 'utf8') };
  };
}
after(() => sharedDir && rmSync(sharedDir, { recursive: true, force: true }));

test('formatter protects PLV8 and SQL dollar bodies and check mode never writes', () =>
{
  const dir = mkdtempSync(join(tmpdir(), 'eventlog-format-'));
  try
  {
    const file = join(dir, 'fixture.sql');
    const body = '\nconst schema = { type: "string" };\nreturn ["select", "join"].join("") === "selectjoin" ? null : schema;\n';
    const original = `create function example(payload jsonb) returns jsonb language plv8 as $js$${body}$js$;\ncreate function other(payload jsonb) returns jsonb language plv8 as $$${body}$$;\n`;
    writeFileSync(file, original);
    assert.throws(() => format(false, [file]), /need formatting/);
    assert.equal(readFileSync(file, 'utf8'), original);
    format(true, [file]);
    const formatted = readFileSync(file, 'utf8');
    assert.ok(formatted.includes(`$js$${body}$js$`));
    checkPlv8([file]);
    format(false, [file]);
    assert.equal(readFileSync(file, 'utf8'), formatted);
  }
  finally
  {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PLV8 syntax failures are rejected with source locations', () =>
{
  const dir = mkdtempSync(join(tmpdir(), 'eventlog-js-'));
  try
  {
    const file = join(dir, 'invalid.sql');
    writeFileSync(file, 'CREATE FUNCTION broken() RETURNS void LANGUAGE plv8 AS $$\nconst x = ;\n$$;');
    assert.throws(() => checkPlv8([file]), /syntax validation failed/);
    writeFileSync(file, 'CREATE FUNCTION broken() RETURNS void AS $js$\nconst x = ;\n$js$ LANGUAGE plv8;');
    assert.throws(() => checkPlv8([file]), /syntax validation failed/);
  }
  finally
  {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('failed commands cannot become a passing pipeline', () =>
{
  assert.throws(() => run(process.execPath, ['-e', 'process.exit(9)']), /exit 9/);
});

function lintSql(source)
{
  return spawnSync('docker', ['run', '--rm', '--label', `eventlog.qa.run=${process.env.QA_RUN_ID || 'ci'}`, '--cpus', '0.5', '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128', '--network', 'none', '-i', '-v', `${process.cwd()}:/work:ro`,
    'eventlog-qa-tools:local', 'sqlfluff', 'lint', '--ignore-local-config',
    '--config', '/work/.sqlfluff', '-'], {
    input: source, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  });
}

test('SQLFluff rejects an implicit cross join without enforcing formatting', () =>
{
  const result = lintSql('SELECT a.id FROM a JOIN b;\n');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /AM08/);
});

test('SQLFluff requires explicit OUTER join types and accepts explicit joins', () =>
{
  const invalid = lintSql('SELECT a.id, b.id FROM a LEFT JOIN b ON a.id = b.id;\n');
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stdout, /AM05/);
  const valid = lintSql('SELECT a.id, b.id FROM a LEFT OUTER JOIN b ON a.id = b.id;\n');
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
});

test('SQLFluff requires a CTE for FROM subqueries and accepts a named CTE', () =>
{
  const invalid = lintSql('SELECT d.id FROM (SELECT 1 AS id) AS d;\n');
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stdout, /ST05/);
  const valid = lintSql('WITH d AS (SELECT 1 AS id) SELECT d.id FROM d;\n');
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
});

test('Squawk rejects destructive migration DDL', () =>
{
  const result = spawnSync('node_modules/.bin/squawk', ['--config', 'qa/migrations-squawk.toml',
    '--reporter', 'gcc', '--stdin-filepath', 'migrations/unsafe.sql'], {
    input: 'DROP TABLE log;\n', encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout + result.stderr, /ban-drop-table/);
});

test('dollar-body scanner respects SQL quoting and nested comments', async () =>
{
  const { dollarBodies, protectBodies } = await import('./sql-bodies.js');
  const source = `-- $$ignored$$\n/* outer /* $$inner$$ */ $$ignored$$ */\nSELECT '$$literal$$', "$$identifier$$", E'\\\'$$escaped$$', $body$actual$body$;`;
  const bodies = dollarBodies(source);
  assert.deepEqual(bodies.map(body => body.body), ['actual']);
  const { masked, restore } = protectBodies(source);
  assert.equal(restore(masked), source);
});

const languagesFixture = sharedFixture('languages.sql', `create function a() returns text language sql as $$ select 'select from'::text $$;
create function literal_data() returns text language sql as $fn$ select $data$select and from$data$ $fn$;
create function b() returns integer as $pg$ begin return 1; end; $pg$ language plpgsql;
create function c() returns void language plv8 as $js$
const data = 'select from';
const name = 'some_table';
const body = 'return null;';
plv8.execute("select 'lowercase value'::text as value");
plv8.execute(\`select * from \${name} where value = $1\`, [data]);
plv8.execute(\`create function \${name}() returns jsonb language plv8 as \${plv8.quote_literal(body)}\`);
$js$;
`);

test('SQL and PL/pgSQL bodies and embedded SQL are formatted without changing JavaScript data', () =>
{
  const { file, text } = languagesFixture();
  const formatted = text;
  assert.match(formatted, /SELECT\s+'select from'::TEXT/);
  assert.match(formatted, /BEGIN\s+RETURN 1;\s+END;/);
  assert.ok(formatted.includes('$data$select and from$data$'));
  assert.ok(formatted.includes("const data = 'select from';"));
  assert.match(formatted, /SELECT\\n  'lowercase value'::TEXT AS value/);
  assert.match(formatted, /FROM\s+\$\{name\}/);
  checkPlv8([file]);
});

test('named constraints require their own table entry and line while NOT NULL stays inline', async () =>
{
  const { constraintDiagnostics } = await import('./constraints.js');
  const invalid = [
    'CREATE TABLE t (\n  id INTEGER CONSTRAINT positive CHECK (id > 0)\n);',
    'CREATE TABLE t (\n  id INTEGER\n  CONSTRAINT positive CHECK (id > 0)\n);',
    'CREATE TABLE t (id INTEGER, CONSTRAINT positive CHECK (id > 0));',
  ];
  for (const source of invalid)
  {
    const findings = constraintDiagnostics(source);
    assert.equal(findings.length, 1);
    assert.ok(findings[0].line > 0 && findings[0].column > 0);
  }
  const valid = `CREATE TABLE t (
  id INTEGER NOT NULL,
  label TEXT DEFAULT 'CONSTRAINT fake CHECK (id > 0)',
  "CONSTRAINT" TEXT,
  /* CONSTRAINT ignored /* nested */ */
  CONSTRAINT positive CHECK (id > 0),
  CONSTRAINT pk PRIMARY KEY (id)
);
ALTER TABLE t ADD CONSTRAINT another CHECK (id < 100);
CREATE FUNCTION f() RETURNS TEXT LANGUAGE sql AS $$ SELECT 'CREATE TABLE t (id INT CONSTRAINT bad CHECK (true))' $$;`;
  assert.deepEqual(constraintDiagnostics(valid), []);
});

test('reserved keyword lint catches PL/pgSQL predicate gaps without rewriting identifiers or data', async () =>
{
  const { capitalizationDiagnostics } = await import('./capitalization.js');
  const source = `CREATE FUNCTION f() RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF TRUE and FALSE THEN RETURN; END IF;
END;
$$;`;
  const findings = capitalizationDiagnostics(source);
  assert.equal(findings.length, 1);
  assert.equal(source.slice(findings[0].start, findings[0].start + 3), 'and');
  assert.deepEqual(capitalizationDiagnostics(source.replace(' and ', ' AND ')), []);
  assert.deepEqual(capitalizationDiagnostics(`SELECT t.end, 'select and', "from" FROM t;`), []);
  const js = `CREATE FUNCTION g() RETURNS VOID LANGUAGE plv8 AS $js$
const message = 'select and';
plv8.execute("select 'and' from example");
$js$;`;
  assert.equal(capitalizationDiagnostics(js).length, 2);
});

test('primary and foreign keys stand alone after other constraints, with primary key last', async () =>
{
  const { constraintDiagnostics } = await import('./constraints.js');
  const invalid = [
    ['CREATE TABLE t (\n  id INTEGER PRIMARY KEY\n);', /separate table entries/],
    ['CREATE TABLE t (\n  id INTEGER REFERENCES parent (id)\n);', /inline REFERENCES/],
    ['CREATE TABLE t (\n  id INTEGER CONSTRAINT fk REFERENCES parent (id)\n);', /separate/],
    ['CREATE TABLE t (id INTEGER, PRIMARY KEY (id));', /own lines/],
    ['CREATE TABLE t (id INTEGER, FOREIGN KEY (id) REFERENCES parent (id));', /own lines/],
    ['CREATE TABLE t (\n  id INTEGER,\n  PRIMARY KEY (id),\n  FOREIGN KEY (id) REFERENCES parent (id)\n);', /ordered/],
    ['CREATE TABLE t (\n  id INTEGER,\n  FOREIGN KEY (id) REFERENCES parent (id),\n  CONSTRAINT positive CHECK (id > 0)\n);', /ordered/],
    ['CREATE TABLE t (\n  id INTEGER,\n  CONSTRAINT pk PRIMARY KEY (id),\n  UNIQUE (id)\n);', /ordered/],
    ['CREATE TABLE t (\n  id INTEGER,\n  CHECK (id > 0),\n  label TEXT\n);', /ordered/],
  ];
  for (const [source, message] of invalid)
  {
    const findings = constraintDiagnostics(source);
    assert.ok(findings.some(finding => message.test(finding.message)), source);
    assert.ok(findings.every(finding => finding.line > 0 && finding.column > 0));
  }
  for (const prefix of ['', 'CONSTRAINT key_name '])
  {
    const valid = `CREATE TEMP TABLE t (
  id INTEGER NOT NULL,
  parent_id INTEGER,
  tenant_id INTEGER,
  "PRIMARY" TEXT DEFAULT 'PRIMARY KEY REFERENCES FOREIGN KEY',
  CONSTRAINT positive CHECK (id > 0),
  UNIQUE (parent_id, tenant_id),
  /* FOREIGN KEY in a comment must be ignored. */
  ${prefix}FOREIGN KEY (parent_id, tenant_id) REFERENCES parent (id, tenant_id),
  FOREIGN KEY (id) REFERENCES other_parent (id),
  ${prefix.replace('key_name', 'primary_name')}PRIMARY KEY (id, tenant_id)
);`;
    assert.deepEqual(constraintDiagnostics(valid), [], valid);
  }
  assert.deepEqual(constraintDiagnostics('ALTER TABLE t ADD FOREIGN KEY (id) REFERENCES parent (id);'), []);
});

test('explicit indexes follow their table in one contiguous block', async () =>
{
  const { indexDiagnostics } = await import('./indexes.js');
  const table = 'CREATE TABLE t (\n  id INTEGER NOT NULL,\n  PRIMARY KEY (id)\n);\n';
  const index = 'CREATE INDEX t_id_idx ON t (id);\n';
  const invalid = [
    table + 'CREATE TABLE other (id INTEGER);\n' + index,
    table + "COMMENT ON TABLE t IS 'description';\n" + index,
    table + index + 'SELECT 1;\nCREATE INDEX t_id_other_idx ON t (id DESC);\n',
    index + table,
    table.trimEnd() + ' ' + index,
    'CREATE INDEX a1 ON a (id);\nCREATE INDEX b1 ON b (id);\nCREATE INDEX a2 ON a (other_id);\n',
    'CREATE INDEX a1 ON a (id);\nALTER TABLE a ADD COLUMN other_id INTEGER;\nCREATE INDEX a2 ON a (other_id);\n',
  ];
  for (const source of invalid)
  {
    const findings = indexDiagnostics(source);
    assert.ok(findings.length > 0, source);
    assert.ok(findings.every(finding => finding.line > 0 && finding.column > 0));
  }
  assert.deepEqual(indexDiagnostics(table + index + 'CREATE UNIQUE INDEX t_other_idx ON t (id DESC);\n'), []);
});

test('index grouping handles quoted targets, optional syntax and index-only migrations', async () =>
{
  const { indexDiagnostics } = await import('./indexes.js');
  const valid = `CREATE TABLE IF NOT EXISTS app."Orders" (
  id INTEGER NOT NULL,
  payload JSONB,
  PRIMARY KEY (id)
);
-- Index comments do not interrupt a group.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "ON" ON ONLY app."Orders" (id) INCLUDE (payload);
/* Nested /* CREATE INDEX fake ON elsewhere (id); */ comment */
CREATE INDEX ON app."Orders" ((payload ->> 'PRIMARY KEY; CREATE INDEX')) WHERE payload IS NOT NULL;
CREATE TABLE other (id INTEGER);
CREATE INDEX other_idx ON other (id);
SELECT 'CREATE INDEX fake ON other (id);';
DO $$ BEGIN RAISE NOTICE 'CREATE INDEX fake ON other (id);'; END; $$;`;
  assert.deepEqual(indexDiagnostics(valid), []);
  assert.deepEqual(indexDiagnostics(`BEGIN;
CREATE INDEX a1 ON a (id);
CREATE INDEX a2 ON a (other_id);
CREATE UNIQUE INDEX b1 ON b (id);
COMMIT;`), []);
  assert.deepEqual(indexDiagnostics('CREATE TABLE app.t (id INTEGER);\nCREATE INDEX t_idx ON t (id);\n'), []);
  assert.deepEqual(indexDiagnostics('CREATE TABLE "t" (id INTEGER);\nCREATE INDEX t_idx ON t (id);\n'), []);
});

const allmanFixture = sharedFixture('allman.sql', `CREATE TABLE example (id INTEGER NOT NULL, label TEXT DEFAULT 'literal (SELECT x)', PRIMARY KEY (id));
WITH base_rows AS MATERIALIZED (/* query comment */ SELECT lower('VALUE') AS label), selected_rows AS (SELECT label FROM base_rows WHERE EXISTS (SELECT 1 FROM base_rows)) SELECT label FROM selected_rows;
SELECT IS ((SELECT 1), 1, 'nested scalar query');
SELECT substring('abc' FROM (1));
SELECT 'QAALLMANGAP0X' AS marker;
SELECT 1 WHERE (1 IN (SELECT 1));
CREATE FUNCTION wrapped() RETURNS TABLE (id INTEGER) LANGUAGE sql AS $fn$ WITH base_rows AS (SELECT 1 AS id) SELECT id FROM base_rows; $fn$;
`);

test('pgFormatter Allman profile separates structural wrappers and preserves compact expressions', () =>
{
  const { text } = allmanFixture();
  const formatted = text;
  assert.match(formatted, /CREATE TABLE example\s*\n\(\n/);
  assert.match(formatted, /AS MATERIALIZED\s*\n\s*\(\n/);
  assert.match(formatted, /EXISTS\s*\n\s*\(\n/);
  assert.match(formatted, /RETURNS TABLE\s*\n\s*\(\n/);
  assert.match(formatted, /lower\([ \t]*'VALUE'\)/);
  assert.ok(formatted.includes("'literal (SELECT x)'"));
  assert.ok(formatted.includes("'QAALLMANGAP0X'"));
  assert.match(formatted, /PRIMARY KEY \(id\)/);
  assert.match(formatted, /substring\([^\n]*FROM[^\n]*\(1\)/);
});

test('Allman checks reject collapsed wrappers and preserve inline expressions and data', async () =>
{
  const { allmanDiagnostics, sqlSignature } = await import('./sql-layout.js');
  assert.ok(allmanDiagnostics('WITH rows AS (SELECT 1) SELECT * FROM rows;').length);
  assert.ok(allmanDiagnostics('CREATE TABLE t (id INTEGER);').length);
  assert.deepEqual(allmanDiagnostics(`WITH base AS
(
  SELECT lower('text (SELECT)') AS label
)
SELECT label FROM base;`), []);
  assert.equal(sqlSignature('SELECT 1;'), sqlSignature('select\n 1;'));
  assert.notEqual(sqlSignature("SELECT 'value';"), sqlSignature("SELECT 'VALUE';"));
  assert.notEqual(sqlSignature("SELECT coalesce('a'\n'b');"), sqlSignature("SELECT coalesce('a' 'b');"));
});

test('JavaScript Allman fixes blocks without changing object literals, templates, regexes or ASI', async () =>
{
  const { formatJavaScript } = await import('./js-style.js');
  const source = `const data = { brace: "{ value }" };
function choose(value) { if (value) { return data; } else { return null; } }
const text = \`literal { (SELECT) } \${choose(true)}\`;
const regex = /[{}]/gu;
`;
  const result = formatJavaScript(source);
  assert.match(result, /function choose\(value\)\n\{/);
  assert.match(result, /if \(value\)\n  \{/);
  assert.match(result, /\n  else\n  \{/);
  assert.ok(result.includes('const data = { brace: "{ value }" };'));
  assert.ok(result.includes('const regex = /[{}]/gu;'));
  assert.equal(formatJavaScript(result), result);
  assert.equal(formatJavaScript('return { value: 1 };\n', { plv8: true }), 'return { value: 1 };\n');
});

test('shared formatter checks and fixes module and PLV8 Allman without changing return semantics', async () =>
{
  const { formatJavaScript } = await import('./js-style.js');
  const dir = mkdtempSync(join(tmpdir(), 'eventlog-allman-js-'));
  try
  {
    const js = join(dir, 'module.js'), sql = join(dir, 'routine.sql');
    const original = 'export function run() { return { value: 1 }; }\n';
    writeFileSync(js, original);
    writeFileSync(sql, 'CREATE FUNCTION branch(payload JSONB) RETURNS JSONB LANGUAGE plv8 AS $$\nif (payload) { return { value: 1 }; }\nreturn null;\n$$;\n');
    assert.throws(() => format(false, [js, sql]), /need formatting/);
    assert.equal(readFileSync(js, 'utf8'), original);
    format(true, [js, sql]);
    assert.match(readFileSync(js, 'utf8'), /function run\(\)\n\{/);
    assert.match(readFileSync(sql, 'utf8'), /if \(payload\)\n\{/);
    checkPlv8([sql]);
    format(false, [js, sql]);
    // This returns undefined and then executes a labeled block, not an object.
    const asi = 'function make() { return\n{ answer: 42 }; }\n';
    assert.doesNotThrow(() => formatJavaScript(asi));
  }
  finally
  {
    rmSync(dir, { recursive: true, force: true });
  }
});

const plpgsqlFixture = sharedFixture('plpgsql.sql', `CREATE FUNCTION qa_layout (group_names TEXT[]) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
total INTEGER := 0;
listed RECORD;
BEGIN
-- Each group, in name order.
FOREACH name IN ARRAY group_names LOOP
IF name IS NULL THEN
RAISE EXCEPTION 'no name'
USING ERRCODE = 'invalid_parameter_value';
ELSIF name = '' THEN
total := total + 1;
ELSE
total := CASE WHEN total > 0 THEN
  total
END;
END IF;
END LOOP;
FOR listed IN SELECT g.name, g.size FROM teams AS g WHERE g.size > 0 ORDER BY g.name LOOP
PERFORM pg_catalog.pg_notify('channel', listed.name);
EXIT
WHEN listed.size > 10;
END LOOP;
WITH sized AS (SELECT g.size FROM teams AS g) SELECT SUM(sized.size) INTO total FROM sized;
UPDATE teams AS g SET size = 0 FROM ROWS FROM (pg_catalog.unnest(group_names)) AS listed (name) WHERE g.name = listed.name;
IF EXISTS (SELECT 1 FROM teams AS t WHERE t.size > 0) THEN
total := (SELECT COUNT(*) FROM teams AS t);
END IF;
BEGIN
RETURN total;
EXCEPTION
WHEN division_by_zero THEN
RETURN 0;
WHEN OTHERS THEN
GET STACKED DIAGNOSTICS total = returned_sqlstate,
total = message_text;
END;
END;
$$;
`);

test('PL/pgSQL bodies are indented by block, with each SQL statement formatted on its own', () =>
{
  const { text } = plpgsqlFixture();
  const body = text.split('$$')[1];
  assert.equal(body, `
DECLARE
  total INTEGER := 0;
  listed RECORD;
BEGIN
  -- Each group, in name order.
  FOREACH name IN ARRAY group_names LOOP
    IF name IS NULL THEN
      RAISE EXCEPTION 'no name'
        USING ERRCODE = 'invalid_parameter_value';
    ELSIF name = '' THEN
      total := total + 1;
    ELSE
      total := CASE WHEN total > 0 THEN
        total
      END;
    END IF;
  END LOOP;
  FOR listed IN
    SELECT
      g.name,
      g.size
    FROM
      teams AS g
    WHERE
      g.size > 0
    ORDER BY
      g.name
  LOOP
    PERFORM
      pg_catalog.pg_notify('channel', listed.name);
    EXIT WHEN listed.size > 10;
  END LOOP;
  WITH sized AS
  (
    SELECT
      g.size
    FROM
      teams AS g
  )
  SELECT
    SUM(sized.size) INTO total
  FROM
    sized;
  UPDATE
    teams AS g
  SET
    size = 0
  FROM
    ROWS FROM (pg_catalog.unnest(group_names)) AS listed (name)
  WHERE
    g.name = listed.name;
  IF EXISTS
  (
    SELECT
      1
    FROM
      teams AS t
    WHERE
      t.size > 0
  ) THEN
    total :=
    (
      SELECT
        COUNT(*)
      FROM
        teams AS t
    );
  END IF;
  BEGIN
    RETURN total;
  EXCEPTION
    WHEN division_by_zero THEN
      RETURN 0;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS total = returned_sqlstate,
        total = message_text;
  END;
END;
`);
});

const doFixture = sharedFixture('do.sql', `do $$
declare
published UUID;
begin
for i in 1..3 loop
published := NULL;
call qa_publish (published);
insert into qa_published (event_id) values (published);
end loop;
foreach published in array array[NULL::UUID]
loop
null;
end loop;
end;
$$;
DO LANGUAGE plv8 $js$
return 1;
$js$;
`);

test('DO blocks are PL/pgSQL unless they name another language, and are laid out by block', () =>
{
  const { text } = doFixture();
  assert.equal(text, `DO $$
DECLARE
  published UUID;
BEGIN
  FOR i IN 1..3 LOOP
    published := NULL;
    CALL qa_publish (published);
    INSERT INTO qa_published (event_id)
      VALUES (published);
  END LOOP;
  FOREACH published IN ARRAY ARRAY[NULL::UUID]
  LOOP
    NULL;
  END LOOP;
END;
$$;

DO
LANGUAGE plv8
$js$
return 1;
$js$;
`);
});

test('the format check rejects a JavaScript syntax error, so no separate syntax check is needed', () =>
{
  const dir = mkdtempSync(join(tmpdir(), 'eventlog-syntax-'));
  try
  {
    const file = join(dir, 'broken.js');
    writeFileSync(file, 'export function broken()\n{\n  return (;\n}\n');
    assert.throws(() => format(false, [file]), /broken\.js:3:\d+: .*Unexpected token/);
  }
  finally
  {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('feature coverage links each scenario to a test and each test to a scenario', async () =>
{
  const { featureCoverageDiagnostics } = await import('./feature-coverage.js');
  const features = [{ file: 'a.feature', source: [
    '@qa:capacity',
    'Feature: A',
    '  @pgtap:one',
    '  Scenario: Tagged',
    '  Scenario: Untagged',
    '  @pgtap:gone @untested',
    '  Scenario Outline: Unknown test',
    '    Examples:',
    '      | x |',
    '  Rule: Grouped',
    '  Scenario: Untagged after a tagged rule',
  ].join('\n') }, { file: 'b.feature', source: [
    'Feature: B',
    '  @qa:probe-one',
    '  Rule: Proven by a probe',
    '    Scenario: Covered by its rule',
    '    @planned',
    '    Scenario: Not built',
    '  Rule: Not proven',
    '    Scenario: Untagged',
    '    # Not checked: the failure record.',
    '    @partial @pgtap:one',
    '    Scenario: Partly proven',
    '    @partial',
    '    Scenario: Partly proven by nothing',
    '    @partial @pgtap:one',
    '    Scenario: Partly proven without a note',
  ].join('\n') }];
  const findings = featureCoverageDiagnostics({ features, pgtap: ['one', 'two'], qa: ['capacity', 'probe-one'], probes: ['probe-one', 'probe-two'] });
  assert.deepEqual(findings.map(finding => `${finding.file}:${finding.line}: ${finding.message}`), [
    'a.feature:6: @pgtap:gone names no test',
    'b.feature:8: scenario has no test tag',
    'b.feature:13: @partial needs a test tag on the scenario',
    'b.feature:13: @partial needs a "# Not checked:" comment',
    'b.feature:15: @partial needs a "# Not checked:" comment',
    'tests/pgtap/two.sql:1: no scenario names this test',
    'qa/probe-two.js:1: no scenario names this probe',
  ]);
});

test('sdk coverage reads replaced routines, and finds each missing function, wrong call, role or parameter', async () =>
{
  const { grantedRoutines, sdkCoverageDiagnostics } = await import('./sdk-coverage.js');
  const granted = grantedRoutines([
    { file: 'lineage/1.sql', source: '-- name: write\n-- granted_to: writer_log, reader_log\nCREATE PROCEDURE write (aggregate TEXT, OUT event_id UUID)' },
    { file: 'lineage/2.sql', source: '-- name: read\n-- granted_to: reader_log\nCREATE FUNCTION read (event_id UUID, row_limit INTEGER DEFAULT 100)' },
    { file: 'lineage/3.sql', source: '-- name: helper\nCREATE FUNCTION helper (value TEXT)' },
    { file: 'lineage/4.sql', source: '-- name: missing\n-- granted_to: writer_log\nCREATE PROCEDURE missing (value TEXT)' },
    { file: 'lineage/5.sql', source: '-- name: read\nCREATE OR REPLACE FUNCTION read (event_id UUID, row_limit INTEGER DEFAULT 100, handled BOOLEAN DEFAULT FALSE)' },
    { file: 'lineage/6.sql', source: '-- name: confirm\n-- granted_to: writer_log\nCREATE PROCEDURE confirm (value TEXT)' },
  ]);
  const sdk = [
    'const helper = list.map(row => row);',
    '// write: reader_log, writer_log. It appends.',
    "eventIdOf(db, 'CALL write (aggregate => $1, event_id => NULL)', []);",
    '// read: writer_log',
    "list(db, 'read', '*', [['event_id', id], ['other', 1]]);",
    '// helper: writer_log',
    '// confirm: writer_log',
    "eventIdOf(db, 'CALL register (value => $1)', []);",
  ].join('\n');
  assert.deepEqual(sdkCoverageDiagnostics(granted, sdk), [
    'src/sdk/routines.ts: read lists writer_log, but lineage/5.sql grants reader_log',
    'src/sdk/routines.ts: read does not name parameter row_limit',
    'src/sdk/routines.ts: read does not name parameter handled',
    'src/sdk/routines.ts: read names other, which lineage/5.sql does not have',
    'src/sdk/routines.ts: helper is not granted to a client role',
    'src/sdk/routines.ts: the function under confirm does not call confirm',
    'lineage/4.sql: missing is granted to writer_log, but the SDK has no function for it',
  ]);
});

test('kernel owner check finds a kernel file that does not switch to the owner, or an administrator file that does', async () =>
{
  const { kernelOwnerDiagnostics } = await import('./kernel-owner.js');
  assert.deepEqual(kernelOwnerDiagnostics([
    { file: 'sql/0-roles.sql', source: 'CREATE ROLE owner_log;\n' },
    { file: 'sql/1-schemas.sql', source: 'SET ROLE owner_log;\nCREATE SCHEMA x;\n' },
    { file: 'sql/2-tables.sql', source: '-- The owner creates it.\nSET ROLE owner_log;\n\nCREATE TABLE t ();\n' },
    { file: 'sql/3-functions.sql', source: 'CREATE FUNCTION f () RETURNS INTEGER LANGUAGE sql AS $$ SELECT 1 $$;\nSET ROLE owner_log;\n' },
    { file: 'sql/4-triggers.sql', source: 'SET ROLE owner_log;\nCREATE TABLE t ();\nRESET ROLE;\n' },
  ]), [
    'sql/1-schemas.sql: the setup administrator runs this file, so it must not switch the role',
    'sql/3-functions.sql: start with SET ROLE owner_log;, so the owner owns the objects of this file',
    'sql/4-triggers.sql: switch the role only once, at the start',
  ]);
});
