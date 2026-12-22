import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { After, Before, Given, QuickPickleWorld, Then, When, setWorldConstructor } from 'quickpickle';
import { readMakefile, root } from './makefile.js';

// The environment of the settings for the targets of the tests. It must have no config file in
// the root.
const testEnv = 'qa-make';

// The process groups of make and of the portal that still run, and the Docker Compose projects of
// the scenarios that still run. Each group is detached, so Ctrl+C in the terminal does not reach
// it. On a signal, the handler stops each group and removes each project, then sends the signal
// again. The handler runs once, so the second signal has its default effect. process.exit is not
// used, because it throws in a Vitest worker.
const groups = new Set<number>();
const projects = new Set<string>();
function stopGroups(): void
{
  for (const pid of groups)
  {
    try
    {
      process.kill(-pid, 'SIGTERM');
    }
    catch
    {
      // The group is gone already.
    }
  }
}
for (const signal of ['SIGINT', 'SIGTERM'] as const)
{
  process.once(signal, () =>
  {
    stopGroups();
    killGroupsAfterWait();
    for (const project of projects)
    {
      spawnSync('docker', ['compose', 'down', '--volumes', '--remove-orphans'], { cwd: root, env: composeEnvironment(project), encoding: 'utf8', timeout: 120_000 });
    }
    process.kill(process.pid, signal);
  });
}
process.on('exit', stopGroups);

// A group that runs after SIGTERM can still hold the containers of its project. The handler of a
// signal is synchronous, so it waits a fixed 2 s with Atomics.wait, then sends SIGKILL to each
// group. A check with signal 0 would find a group whose leader is a zombie, so it is not used.
function killGroupsAfterWait(): void
{
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000);
  for (const pid of groups)
  {
    try
    {
      process.kill(-pid, 'SIGKILL');
    }
    catch
    {
      // The group is gone already.
    }
  }
}

// compose.yaml takes its values from the EVENTLOG_PG_ variables, and stops without them, so a
// docker compose call outside make gives them too. ps and down use only the project name, so the
// other values need only to exist.
function composeEnvironment(project: string): NodeJS.ProcessEnv
{
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('EVENTLOG_')) delete env[name];
  return { ...env, COMPOSE_PROJECT_NAME: project, EVENTLOG_PG_SETUP_LOGIN: 'eventlog_admin', EVENTLOG_PG_SETUP_PASSWORD: 'unused', EVENTLOG_PG_DATABASE: 'eventlog', EVENTLOG_PG_PORT: '1' };
}

// The steps of targets.feature (RFC 0059, layer 2). Each scenario has its own Docker Compose
// project and port, so make up, reset and down never reach the database of the developer.
class TargetsWorld extends QuickPickleWorld
{
  readonly project = `qa-make-${randomBytes(4).toString('hex')}`;
  readonly folder = mkdtempSync(join(tmpdir(), 'qa-make-'));
  port = 0;
  portal?: ChildProcess;
  portalPort = 0;
  report?: string;
  // The volumes of the test whose names do not start with the project, for the After hook.
  readonly otherVolumes: string[] = [];
  keptVolume = '';

  readonly setupPassword = randomBytes(24).toString('hex');

  // The environment of make: the project and the port of the test, with no variable of the
  // Makefile, no MAKEFLAGS from a calling make, and no EVENTLOG_ variable of the developer.
  // EVENTLOG_ENV names an environment with no config file, so config.local.* of the developer
  // does not apply, but the variables below do (RFC 0058). The environment "defaults" would
  // ignore them, and "local" would read config.local.*. The setup password is given, so make
  // does not write .local/setup-password of the developer.
  environment(): NodeJS.ProcessEnv
  {
    // Docker Compose names the project of make up after the folder of compose.yaml.
    assert.notEqual(this.project, basename(root).toLowerCase());
    assert.ok(this.port > 0 && this.port !== 5432, `the test port ${this.port} must not be the port of make up`);
    const configs = readdirSync(root).filter(name => name.startsWith(`config.${testEnv}.`));
    assert.deepEqual(configs, [], `the environment ${testEnv} of the tests must have no config file`);
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of ['MAKEFLAGS', 'MFLAGS', 'MAKELEVEL', 'MAKEOVERRIDES', 'ENV', ...readMakefile().variables]) delete env[name];
    for (const name of Object.keys(env)) if (name.startsWith('EVENTLOG_')) delete env[name];
    return {
      ...env,
      COMPOSE_PROJECT_NAME: this.project,
      EVENTLOG_ENV: testEnv,
      EVENTLOG_PG_PORT: String(this.port),
      EVENTLOG_PG_SSLMODE: 'disable',
      EVENTLOG_PG_SETUP_PASSWORD: this.setupPassword,
    };
  }

  async freePort(): Promise<number>
  {
    return new Promise((resolve, reject) =>
    {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () =>
      {
        const address = server.address();
        server.close(() => typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no free port')));
      });
    });
  }

  async make(target: string, args: string[] = [], input?: string): Promise<string>
  {
    if (!this.port) this.port = await this.freePort();
    // make starts its own child processes, such as npm, node and docker. Thus make runs in its
    // own process group, and a timeout stops the whole group, not only make. The step fails
    // only after the group exits, so the After hook does not race it. The timer (840 s) ends
    // before the step timeout of quickpickle (900 s, vitest.deep.config.ts).
    const child = spawn('make', ['--no-print-directory', target, ...args], { cwd: root, env: this.environment(), detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
    child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
    groups.add(child.pid!);
    child.once('close', () => groups.delete(child.pid!));
    child.stdin!.end(input ?? '');
    let timedOut = false;
    const timer = setTimeout(() =>
    {
      timedOut = true;
      try
      {
        process.kill(-child.pid!, 'SIGKILL');
      }
      catch
      {
        // The group is gone already.
      }
    }, 840_000);
    const status = await new Promise<number | null>(resolve =>
    {
      child.once('error', error => { output += `\n${error.message}`; resolve(null); });
      child.once('close', code => resolve(code));
    });
    clearTimeout(timer);
    assert.ok(!timedOut, `make ${target} ${args.join(' ')} did not end in 840 s:\n${output}`);
    assert.equal(status, 0, `make ${target} ${args.join(' ')} failed:\n${output}`);
    return output;
  }

  docker(args: string[]): string
  {
    const result = spawnSync('docker', args, { cwd: root, env: composeEnvironment(this.project), encoding: 'utf8' });
    assert.equal(result.status, 0, `docker ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`);
    return result.stdout;
  }

  volume(name: string): string
  {
    return `${this.project}-${name}`;
  }
}

setWorldConstructor(TargetsWorld);

// Removes all that the scenario made, also after a failure. The project name and the volume
// names start with the random name of the scenario, so nothing else is removed.
Before(async (world: TargetsWorld) =>
{
  projects.add(world.project);
});

After(async (world: TargetsWorld) =>
{
  try
  {
    // The process group is gone when make portal-up stopped by itself.
    if (world.portal?.pid) process.kill(-world.portal.pid, 'SIGTERM');
  }
  catch
  {
  }
  finally
  {
    const down = spawnSync('docker', ['compose', 'down', '--volumes', '--remove-orphans'], { cwd: root, env: composeEnvironment(world.project), encoding: 'utf8', timeout: 300_000 });
    const volumes = (spawnSync('docker', ['volume', 'ls', '-q', '--filter', `name=${world.project}-`], { encoding: 'utf8' }).stdout ?? '').split('\n').filter(name => name.startsWith(`${world.project}-`));
    if (volumes.length) spawnSync('docker', ['volume', 'rm', ...volumes], { encoding: 'utf8' });
    // Only the exact names that the scenario made.
    if (world.otherVolumes.length) spawnSync('docker', ['volume', 'rm', ...world.otherVolumes], { encoding: 'utf8' });
    rmSync(world.folder, { recursive: true, force: true });
    // A down that failed or that a signal stopped leaves the project in the set, so the handler
    // of a signal tries again.
    if (down.status === 0 && down.signal === null) projects.delete(world.project);
  }
});

Given('the image of make up exists', () =>
{
  const image = /docker image inspect (\S+)/u.exec(readMakefile().rules.get('up')?.recipe.join('\n') ?? '')?.[1];
  assert.ok(image, 'make up names no image');
  const result = spawnSync('docker', ['image', 'inspect', image], { encoding: 'utf8' });
  assert.equal(result.status, 0, `the image ${image} is missing: run make images first`);
});

// quickpickle matches a step by its text only, so Given and When share this definition.
When('make up starts the database of the test project', async (world: TargetsWorld) =>
{
  await world.make('up');
  assert.notEqual(world.docker(['compose', 'ps', '-q', 'postgres']).trim(), '', 'make up started no container in the test project');
});

Then('make psql runs {string} and prints {string}', async (world: TargetsWorld, sql: string, text: string) =>
{
  assert.ok((await world.make('psql', [], `${sql}\n`)).includes(text));
});

Then('make logs prints {string}', async (world: TargetsWorld, text: string) =>
{
  assert.ok((await world.make('logs')).includes(text));
});

When('make psql creates the table {string}', async (world: TargetsWorld, table: string) =>
{
  // The table must exist before make reset, else "finds no table" after it proves nothing. One
  // make call, so the step stays within one timer of make.
  const output = await world.make('psql', [], `CREATE TABLE ${table} ();\nSELECT 'found: ' || coalesce(to_regclass('${table}')::text, 'none');\n`);
  assert.ok(output.includes(`found: ${table}`), output);
});

When('make reset makes the database again', async (world: TargetsWorld) =>
{
  await world.make('reset');
});

Then('make psql finds no table {string}', async (world: TargetsWorld, table: string) =>
{
  const output = await world.make('psql', [], `SELECT 'found: ' || coalesce(to_regclass('${table}')::text, 'none');\n`);
  assert.ok(output.includes('found: none'), output);
});

When('make down stops the database', async (world: TargetsWorld) =>
{
  await world.make('down');
});

Then('the test project has no container', (world: TargetsWorld) =>
{
  assert.equal(world.docker(['compose', 'ps', '-a', '-q']).trim(), '');
});

When('make portal-up starts the portal on a free port', async (world: TargetsWorld) =>
{
  world.portalPort = await world.freePort();
  // The portal runs until it is stopped, so it starts in its own process group, which the After
  // hook stops.
  const portal = world.portal = spawn('make', ['--no-print-directory', 'portal-up'], { cwd: root, env: { ...world.environment(), EVENTLOG_PORTAL_PORT: String(world.portalPort) }, detached: true, stdio: 'ignore' });
  groups.add(portal.pid!);
  portal.once('close', () => groups.delete(portal.pid!));
});

Then('the portal answers with its page', async (world: TargetsWorld) =>
{
  // make portal-up builds the portal first, so the first answer can take minutes.
  const deadline = Date.now() + 600_000;
  let last = '';
  while (Date.now() < deadline)
  {
    assert.equal(world.portal?.exitCode ?? null, null, 'make portal-up stopped');
    try
    {
      const response = await fetch(`http://127.0.0.1:${world.portalPort}/`);
      const page = await response.text();
      if (response.status === 200 && /<html/iu.test(page)) return;
      last = `${response.status}`;
    }
    catch (error)
    {
      last = String(error);
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.fail(`the portal did not answer: ${last}`);
});

// The page alone does not prove that the portal reaches the database: the portal connects only
// at a sign-in. A wrong password gives 401 from PostgreSQL, and a database that the portal cannot
// reach gives 503 (src/portal/server/sessions.ts).
Then('the portal refuses a wrong password with 401, so it reaches the database of the test project', async (world: TargetsWorld) =>
{
  const origin = `http://127.0.0.1:${world.portalPort}`;
  const response = await fetch(`${origin}/api/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ login: 'qa_make_nobody', password: 'wrong' }) });
  assert.equal(response.status, 401, `the sign-in answered ${response.status}: ${await response.text()}`);
});

// Any server can refuse a password. A 503 after make down proves that the 401 came from the
// database of the test project.
Then('the portal answers 503 to the same sign-in, because the database is stopped', async (world: TargetsWorld) =>
{
  const origin = `http://127.0.0.1:${world.portalPort}`;
  const response = await fetch(`${origin}/api/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ login: 'qa_make_nobody', password: 'wrong' }) });
  assert.equal(response.status, 503, `the sign-in answered ${response.status}: ${await response.text()}`);
});

Given('the volumes {string} and {string} of the test exist, and the volume {string} of the test', (world: TargetsWorld, first: string, second: string, other: string) =>
{
  for (const name of [first, second, other]) world.docker(['volume', 'create', world.volume(name)]);
});

When('make bench-clean runs with the prefix of the bench volumes of the test', async (world: TargetsWorld) =>
{
  await world.make('bench-clean', [`BENCH_VOLUMES=${world.volume('bench-')}`]);
});

// docker volume ls --filter name= matches any part of a name. This volume starts with the project
// of the test, so the After hook removes it, but it does not start with the prefix of bench-clean.
Given('a volume of the test whose name contains the prefix, but does not start with it', (world: TargetsWorld) =>
{
  world.docker(['volume', 'create', world.volume(`x-${world.volume('bench-c')}`)]);
});

Then('the volumes {string} and {string} of the test are deleted, and the volume {string} stays', (world: TargetsWorld, first: string, second: string, other: string) =>
{
  const volumes = world.docker(['volume', 'ls', '-q', '--filter', `name=${world.project}-`]).split('\n').filter(Boolean);
  for (const name of [first, second]) assert.ok(!volumes.includes(world.volume(name)), `${world.volume(name)} must be deleted`);
  assert.ok(volumes.includes(world.volume(other)), `${world.volume(other)} must stay`);
});

// EXACT=1 (RFC 0065): the name is also the prefix of the volume with a BENCH_CACHE suffix, so
// only EXACT=1 keeps that volume. The repair message of an incomplete cache uses this form.
When('make bench-clean runs with EXACT=1 and the name {string} of the test', async (world: TargetsWorld, name: string) =>
{
  await world.make('bench-clean', ['EXACT=1', `BENCH_VOLUMES=${world.volume(name)}`]);
});

Then('the volume {string} of the test is deleted, and the volumes {string} and {string} stay', (world: TargetsWorld, deleted: string, first: string, second: string) =>
{
  const volumes = world.docker(['volume', 'ls', '-q', '--filter', `name=${world.project}-`]).split('\n').filter(Boolean);
  assert.ok(!volumes.includes(world.volume(deleted)), `${world.volume(deleted)} must be deleted: ${volumes.join(', ')}`);
  for (const name of [first, second]) assert.ok(volumes.includes(world.volume(name)), `${world.volume(name)} must stay: ${volumes.join(', ')}`);
});

// The rule of the current structure (RFC 0065): make bench-clean keeps the volume of the current
// structure and each of its BENCH_CACHE volumes, <current>-<cache>, unless ALL=1. The volume of the
// test has the name of the current volume and a suffix with the project of the test, so the
// prefix of bench-clean matches it alone.
Given('a volume of the test with the name of the current bench volume and a suffix', async (world: TargetsWorld) =>
{
  // The name of the current volume needs the build of QA, as make bench-clean has it.
  await world.make('qa-build');
  const current = spawnSync('npm', ['run', '--silent', 'qa:capacity', '--', '--print-volume'], { cwd: root, env: world.environment(), encoding: 'utf8', timeout: 120_000 });
  assert.equal(current.status, 0, `--print-volume failed:\n${current.stdout}${current.stderr}`);
  const name = current.stdout.trim();
  assert.match(name, /^eventlog-bench-[0-9a-f]{12}$/u, `the current volume: ${name}`);
  world.keptVolume = `${name}-${world.project}-cache`;
  world.otherVolumes.push(world.keptVolume);
  world.docker(['volume', 'create', world.keptVolume]);
});

When('make bench-clean runs with the prefix of that volume', async (world: TargetsWorld) =>
{
  await world.make('bench-clean', [`BENCH_VOLUMES=${world.keptVolume.slice(0, -'cache'.length)}`]);
});

When('make bench-clean runs with the prefix of that volume and ALL=1', async (world: TargetsWorld) =>
{
  await world.make('bench-clean', ['ALL=1', `BENCH_VOLUMES=${world.keptVolume.slice(0, -'cache'.length)}`]);
});

Then('that volume stays', (world: TargetsWorld) =>
{
  const volumes = world.docker(['volume', 'ls', '-q', '--filter', `name=${world.keptVolume}`]).split('\n').filter(Boolean);
  assert.ok(volumes.includes(world.keptVolume), `${world.keptVolume} must stay: ${volumes.join(', ')}`);
});

Then('that volume is deleted', (world: TargetsWorld) =>
{
  const volumes = world.docker(['volume', 'ls', '-q', '--filter', `name=${world.keptVolume}`]).split('\n').filter(Boolean);
  assert.ok(!volumes.includes(world.keptVolume), `${world.keptVolume} must be deleted: ${volumes.join(', ')}`);
});

Then('the volume that only contains the prefix stays', (world: TargetsWorld) =>
{
  const volumes = world.docker(['volume', 'ls', '-q', '--filter', `name=${world.project}-`]).split('\n').filter(Boolean);
  assert.ok(volumes.includes(world.volume(`x-${world.volume('bench-c')}`)), 'bench-clean deleted a volume that does not start with its prefix');
});

When('make bench-micro runs the step {string} into a report of the test', async (world: TargetsWorld, step: string) =>
{
  world.report = join(world.folder, 'micro.json');
  await world.make('bench-micro', [`STEP=${step}`, `OUTPUT=${world.report}`]);
});

Then('the report of bench-micro has the step {string}', (world: TargetsWorld, step: string) =>
{
  assert.ok(existsSync(world.report!), `no report at ${world.report}`);
  const report = JSON.parse(readFileSync(world.report!, 'utf8'));
  assert.equal(report.kind, 'microbenchmark');
  assert.ok([report.steps].flat().includes(step), JSON.stringify(report.steps));
});

When('make bench runs the profile {string} into a report of the test', async (world: TargetsWorld, profile: string) =>
{
  world.report = join(world.folder, `${profile}.json`);
  await world.make('bench', [`PROFILE=${profile}`, `OUTPUT=${world.report}`]);
  assert.ok(existsSync(world.report), `no report at ${world.report}`);
});

Then('make bench-compare compares that report with itself, with no error', async (world: TargetsWorld) =>
{
  await world.make('bench-compare', [`REFERENCE=${world.report}`, `REPORT=${world.report}`]);
});
