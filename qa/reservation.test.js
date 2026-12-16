import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// The reservation entry point of issue #15 with a stub systemctl. The test paths of the
// entry point apply only to a user who is not root, so the test does not run as root.
const script = resolve('qa/host/eventlog-reservation.sh');
const root = process.getuid?.() === 0;
const session = 'a1b2c3d4-0000-4000-8000-000000000001';
const other = 'a1b2c3d4-0000-4000-8000-000000000002';

// A stub of systemctl. It keeps AllowedCPUs and EffectiveCPUs in files, prints CPU lists
// with spaces as systemctl does, and logs each call. A file fail-<unit> makes set-property
// fail for the unit, fail-show-<unit> makes show fail, kill-<unit> kills the entry point (SIGKILL) at that unit, and
// persist-<unit> writes a persistent drop-in for the unit.
const stub = `#!/usr/bin/env bash
dir=$STUB_DIR
printf '%s\\n' "$*" >>"$dir/calls"
case $1 in
  show)
    [[ -f $dir/fail-show-$5 ]] && exit 1
    file=$dir/units/$5.$3
    if [[ -f $file ]]; then tr , ' ' <"$file"; else echo; fi
    ;;
  set-property)
    [[ $2 == --runtime ]] || exit 9
    unit=$3 value=\${4#AllowedCPUs=}
    [[ -f $dir/fail-$unit ]] && exit 1
    [[ -f $dir/kill-$unit ]] && kill -9 "$PPID"
    if [[ -f $dir/persist-$unit ]]; then mkdir -p "$dir/persist/$unit.d"; echo x >"$dir/persist/$unit.d/50-AllowedCPUs.conf"; fi
    printf '%s\\n' "$value" >"$dir/units/$unit.AllowedCPUs"
    if [[ -f $dir/units/$unit.active ]]; then printf '%s\\n' "\${value:-0-15}" >"$dir/units/$unit.EffectiveCPUs"; fi
    ;;
  *) exit 9 ;;
esac
`;

const config = `# Test config
RESERVED_UNIT=bench.slice
RESERVED_CPUS=4-7,12-15
HOST_UNITS=system.slice user.slice init.scope
HOST_CPUS=0-3,8-11
LEASE_SECONDS=900
MAX_LEASE_SECONDS=3600
`;

// The units before the reservation: system.slice and init.scope unset, user.slice with a
// value that is not the default, bench.slice not active.
const before = {
  'system.slice': { AllowedCPUs: '', EffectiveCPUs: '0-15' },
  'user.slice': { AllowedCPUs: '0-14', EffectiveCPUs: '0-14' },
  'init.scope': { AllowedCPUs: '', EffectiveCPUs: '0-15' },
  'bench.slice': { AllowedCPUs: '', EffectiveCPUs: '' },
};

function host(options = {})
{
  const dir = mkdtempSync(join(tmpdir(), 'eventlog-reservation-'));
  for (const sub of ['bin', 'units', 'run', 'persist', 'cpu']) mkdirSync(join(dir, sub));
  writeFileSync(join(dir, 'bin/systemctl'), stub);
  chmodSync(join(dir, 'bin/systemctl'), 0o755);
  writeFileSync(join(dir, 'config'), options.config ?? config);
  writeFileSync(join(dir, 'boot_id'), 'boot-1\n');
  writeFileSync(join(dir, 'uptime'), '1000.50 2000.00\n');
  writeFileSync(join(dir, 'cpu/online'), '0-15\n');
  const siblings = options.siblings ?? (n => `${n % 8},${n % 8 + 8}`);
  for (let cpu = 0; cpu < 16; cpu++)
  {
    mkdirSync(join(dir, `cpu/cpu${cpu}/topology`), { recursive: true });
    writeFileSync(join(dir, `cpu/cpu${cpu}/topology/thread_siblings_list`), `${siblings(cpu)}\n`);
  }
  for (const [unit, values] of Object.entries(before))
  {
    for (const [property, value] of Object.entries(values)) writeFileSync(join(dir, `units/${unit}.${property}`), `${value}\n`);
    if (values.EffectiveCPUs) writeFileSync(join(dir, `units/${unit}.active`), '');
  }
  const env = {
    PATH: `${join(dir, 'bin')}:/usr/bin:/bin`,
    STUB_DIR: dir,
    RESERVATION_CONFIG: join(dir, 'config'),
    RESERVATION_STATE_DIR: join(dir, 'run/eventlog-reservation'),
    RESERVATION_PERSIST_ROOT: join(dir, 'persist'),
    RESERVATION_SYSFS_CPU: join(dir, 'cpu'),
    RESERVATION_BOOT_ID: join(dir, 'boot_id'),
    RESERVATION_UPTIME: join(dir, 'uptime'),
    RESERVATION_LOGGER: 'true',
  };
  const run = (...args) =>
  {
    const result = spawnSync('bash', [script, ...args], { env, encoding: 'utf8', timeout: 60_000 });
    return { code: result.status, signal: result.signal, out: result.stdout, err: result.stderr };
  };
  const runAsync = (...args) => new Promise(done =>
  {
    const child = spawn('bash', [script, ...args], { env });
    let err = '';
    child.stderr.on('data', chunk => err += chunk);
    child.on('close', code => done({ code, err }));
  });
  const unit = (name, property = 'AllowedCPUs') => readFileSync(join(dir, `units/${name}.${property}`), 'utf8').trim();
  const calls = () => existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : [];
  const sets = () => calls().filter(call => call.startsWith('set-property'));
  const file = name => join(dir, name);
  const state = name => join(dir, 'run/eventlog-reservation', name);
  const clock = seconds => writeFileSync(join(dir, 'uptime'), `${seconds}.00 0\n`);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { run, runAsync, unit, calls, sets, file, state, clock, cleanup };
}

function assertRestored(h)
{
  for (const [unit, values] of Object.entries(before)) assert.equal(h.unit(unit), values.AllowedCPUs, unit);
  assert.equal(h.unit('system.slice', 'EffectiveCPUs'), '0-15');
}

function assertSafeCalls(h)
{
  for (const call of h.calls()) assert.doesNotMatch(call, /revert/u);
  for (const call of h.sets()) assert.match(call, /^set-property --runtime [a-z.]+ AllowedCPUs=[0-9,-]*$/u);
}

const options = { skip: root && 'the test paths apply only to a user who is not root' };

test('the entry point has no syntax error', options, () =>
{
  assert.equal(spawnSync('bash', ['-n', script]).status, 0);
});

test('acquire reserves the CPUs, and release restores each value, also an unset value', options, () =>
{
  const h = host();
  try
  {
    const acquired = h.run('acquire', session);
    assert.equal(acquired.code, 0, acquired.err);
    assert.equal(h.unit('bench.slice'), '4-7,12-15');
    for (const unit of ['system.slice', 'user.slice', 'init.scope']) assert.equal(h.unit(unit), '0-3,8-11');
    assert.deepEqual(h.sets().map(call => call.split(' ')[2]), ['bench.slice', 'system.slice', 'user.slice', 'init.scope']);
    const status = h.run('status');
    assert.match(status.out, /state: reserved/u);
    assert.match(status.out, new RegExp(`session: ${session}`, 'u'));
    assert.match(status.out, /lease remaining: 900 s/u);
    const released = h.run('release', session);
    assert.equal(released.code, 0, released.err);
    assertRestored(h);
    assert.deepEqual(h.sets().slice(4), ['set-property --runtime init.scope AllowedCPUs=', 'set-property --runtime user.slice AllowedCPUs=0-14',
      'set-property --runtime system.slice AllowedCPUs=', 'set-property --runtime bench.slice AllowedCPUs=']);
    assert.match(h.run('status').out, /state: free/u);
    assert.equal(h.run('acquire', session).code, 0);
    assertSafeCalls(h);
  }
  finally
  {
    h.cleanup();
  }
});

test('a session ID or an argument that is not valid is refused before any call', options, () =>
{
  const h = host();
  try
  {
    for (const id of ['', 'short', '../../etc/passwd', 'a1b2c3d4;reboot', 'A1B2C3D4-UPPER', '-a1b2c3d4', 'a'.repeat(65), 'a1b2c3d4 x'])
    {
      const result = h.run('acquire', id);
      assert.equal(result.code, 1, id);
      assert.match(result.err, /session ID must match/u);
    }
    // A leading zero is refused: Bash reads 0900 as octal and stops, and 0100 as 64.
    for (const lease of ['x', '30', '3601', '0900', '0100']) assert.equal(h.run('acquire', session, lease).code, 1, lease);
    assert.equal(h.run('release', session, 'extra').code, 1);
    assert.equal(h.run('revert').code, 1);
    assert.deepEqual(h.calls(), []);
  }
  finally
  {
    h.cleanup();
  }
});

test('an overlapping acquire, a stale release and a foreign renew are refused', options, () =>
{
  const h = host();
  try
  {
    assert.equal(h.run('acquire', session).code, 0);
    const again = h.run('acquire', session);
    assert.equal(again.code, 2);
    assert.match(again.err, /holds the reservation already; use renew/u);
    const overlap = h.run('acquire', other);
    assert.equal(overlap.code, 2);
    assert.match(overlap.err, new RegExp(`session ${session} holds the reservation`, 'u'));
    assert.equal(h.run('release', other).code, 2);
    assert.equal(h.run('renew', other).code, 2);
    assert.equal(h.sets().length, 4);
    assert.equal(h.unit('bench.slice'), '4-7,12-15');
    assert.equal(h.run('release', session).code, 0);
    assert.equal(h.run('release', session).code, 2);
  }
  finally
  {
    h.cleanup();
  }
});

test('two acquires at the same time give one reservation', options, async () =>
{
  const h = host();
  try
  {
    const results = await Promise.all([h.runAsync('acquire', session), h.runAsync('acquire', other)]);
    assert.deepEqual(results.map(result => result.code).sort(), [0, 2]);
    assert.equal(h.sets().length, 4);
  }
  finally
  {
    h.cleanup();
  }
});

test('a failed acquire restores the units that it changed', options, () =>
{
  const h = host();
  try
  {
    writeFileSync(h.file('fail-user.slice'), '');
    const result = h.run('acquire', session);
    assert.equal(result.code, 2);
    assert.match(result.err, /the acquire failed at user.slice/u);
    assertRestored(h);
    assert.ok(!existsSync(h.state('state')));
    assert.ok(!existsSync(h.state('blocked')));
    rmSync(h.file('fail-user.slice'));
    assert.equal(h.run('acquire', session).code, 0);
    assertSafeCalls(h);
  }
  finally
  {
    h.cleanup();
  }
});

test('recover restores an acquire that SIGKILL stopped', options, () =>
{
  const h = host();
  try
  {
    writeFileSync(h.file('kill-user.slice'), '');
    const killed = h.run('acquire', session);
    assert.equal(killed.signal, 'SIGKILL');
    assert.match(readFileSync(h.state('state'), 'utf8'), /phase=applying/u);
    rmSync(h.file('kill-user.slice'));
    assert.equal(h.run('acquire', other).code, 2);
    const recovered = h.run('recover');
    assert.equal(recovered.code, 0, recovered.err);
    assertRestored(h);
    assert.equal(h.run('acquire', other).code, 0);
  }
  finally
  {
    h.cleanup();
  }
});

test('a failed restore blocks new sessions until recover succeeds', options, () =>
{
  const h = host();
  try
  {
    assert.equal(h.run('acquire', session).code, 0);
    writeFileSync(h.file('fail-system.slice'), '');
    const released = h.run('release', session);
    assert.equal(released.code, 3);
    assert.match(released.err, /system.slice: set-property failed/u);
    assert.equal(h.unit('init.scope'), '', 'each unit is tried after a failure');
    assert.equal(h.unit('bench.slice'), '');
    assert.match(h.run('status').out, /state: blocked/u);
    const blocked = h.run('acquire', other);
    assert.equal(blocked.code, 2);
    assert.match(blocked.err, /new sessions are blocked/u);
    assert.equal(h.run('recover').code, 3);
    rmSync(h.file('fail-system.slice'));
    const recovered = h.run('recover');
    assert.equal(recovered.code, 0, recovered.err);
    assertRestored(h);
    assert.match(h.run('status').out, /state: free/u);
    assert.equal(h.run('acquire', other).code, 0);
    assertSafeCalls(h);
  }
  finally
  {
    h.cleanup();
  }
});

test('a failed read of a unit is not taken as an unset value', options, () =>
{
  const h = host();
  try
  {
    assert.equal(h.run('acquire', session).code, 0);
    writeFileSync(h.file('fail-show-init.scope'), '');
    const released = h.run('release', session);
    assert.equal(released.code, 3);
    assert.match(released.err, /init.scope: cannot read AllowedCPUs/u);
    assert.ok(existsSync(h.state('state')));
    assert.ok(existsSync(h.state('blocked')));
    rmSync(h.file('fail-show-init.scope'));
    assert.equal(h.run('recover').code, 0);
    assertRestored(h);
  }
  finally
  {
    h.cleanup();
  }
});

test('a change by an administrator during a session stays, and blocks new sessions', options, () =>
{
  const h = host();
  try
  {
    assert.equal(h.run('acquire', session).code, 0);
    writeFileSync(h.file('units/system.slice.AllowedCPUs'), '0-2\n');
    const released = h.run('release', session);
    assert.equal(released.code, 3);
    assert.match(released.err, /system.slice: AllowedCPUs is 0,1,2, .*an administrator changed it/u);
    assert.equal(h.unit('system.slice'), '0-2');
    assert.equal(h.unit('user.slice'), '0-14');
    assert.equal(h.run('acquire', other).code, 2);
  }
  finally
  {
    h.cleanup();
  }
});

test('a change of a persistent drop-in fails the acquire and blocks new sessions', options, () =>
{
  const h = host();
  try
  {
    writeFileSync(h.file('persist-user.slice'), '');
    const result = h.run('acquire', session);
    assert.equal(result.code, 3);
    assert.match(result.err, /user.slice: a persistent drop-in changed/u);
    assert.match(h.run('status').out, /state: blocked/u);
  }
  finally
  {
    h.cleanup();
  }
});

test('the lease expires without renew, and renew keeps it', options, () =>
{
  const h = host();
  try
  {
    assert.equal(h.run('acquire', session, '60').code, 0);
    h.clock(1050);
    assert.equal(h.run('recover').code, 0);
    assert.equal(h.unit('bench.slice'), '4-7,12-15');
    assert.equal(h.run('renew', session, '120').code, 0);
    h.clock(1160);
    assert.equal(h.run('recover').code, 0);
    assert.equal(h.unit('bench.slice'), '4-7,12-15');
    h.clock(1170);
    assert.equal(h.run('recover').code, 0);
    assertRestored(h);
    assert.match(h.run('status').out, new RegExp(`expired: ${session}`, 'u'));
    assert.equal(h.run('renew', session).code, 5);
    assert.equal(h.run('release', session).code, 2, 'the expiry is reported once');
    assert.equal(h.run('acquire', other).code, 0);
  }
  finally
  {
    h.cleanup();
  }
});

test('release after the expiry reports that the runs are not valid', options, () =>
{
  const h = host();
  try
  {
    assert.equal(h.run('acquire', session, '60').code, 0);
    h.clock(1100);
    const released = h.run('release', session);
    assert.equal(released.code, 5);
    assert.match(released.err, /expired; its runs after the expiry are not valid/u);
    assertRestored(h);
  }
  finally
  {
    h.cleanup();
  }
});

test('renew and release of an expired session give 5, also when another session holds the reservation', options, () =>
{
  const h = host();
  try
  {
    assert.equal(h.run('acquire', session, '60').code, 0);
    h.clock(1100);
    assert.equal(h.run('acquire', other).code, 0);
    const renewed = h.run('renew', session);
    assert.equal(renewed.code, 5);
    assert.match(renewed.err, /expired; its runs after the expiry are not valid/u);
    assert.equal(h.run('release', session).code, 2, 'the expiry is reported once');
    assert.match(h.run('status').out, new RegExp(`session: ${other}`, 'u'));
    assert.equal(h.unit('bench.slice'), '4-7,12-15');
    assert.equal(h.run('release', other).code, 0);
    assertRestored(h);
  }
  finally
  {
    h.cleanup();
  }
});

test('state from an earlier boot is removed with no restore', options, () =>
{
  const h = host();
  try
  {
    assert.equal(h.run('acquire', session).code, 0);
    writeFileSync(h.file('fail-system.slice'), '');
    assert.equal(h.run('release', session).code, 3);
    rmSync(h.file('fail-system.slice'));
    const count = h.sets().length;
    writeFileSync(h.file('boot_id'), 'boot-2\n');
    assert.match(h.run('status').out, /state: free/u);
    const acquired = h.run('acquire', other);
    assert.equal(acquired.code, 0, acquired.err);
    assert.equal(h.sets().length, count + 4, 'no restore of the values of the earlier boot');
  }
  finally
  {
    h.cleanup();
  }
});

test('a topology or a config that is not valid is refused before any change', options, () =>
{
  const shared = host({ siblings: n => n === 4 ? '3,4' : `${n % 8},${n % 8 + 8}` });
  const overlap = host({ config: config.replace('HOST_CPUS=0-3,8-11', 'HOST_CPUS=0-4,8-11') });
  const unknown = host({ config: `${config}EXTRA=1\n` });
  const unit = host({ config: config.replace('RESERVED_UNIT=bench.slice', 'RESERVED_UNIT=../x.slice') });
  const octal = host({ config: config.replace('LEASE_SECONDS=900', 'LEASE_SECONDS=0900') });
  try
  {
    assert.match(shared.run('acquire', session).err, /CPU 4 shares a core with a CPU that is not reserved/u);
    assert.match(overlap.run('acquire', session).err, /have a CPU in common/u);
    assert.match(unknown.run('acquire', session).err, /unknown config key EXTRA/u);
    assert.match(unit.run('acquire', session).err, /RESERVED_UNIT is not a slice or scope name/u);
    assert.match(octal.run('acquire', session).err, /must be numbers with no leading zero/u);
    for (const h of [shared, overlap, unknown, unit, octal]) assert.deepEqual(h.sets(), []);
  }
  finally
  {
    for (const h of [shared, overlap, unknown, unit, octal]) h.cleanup();
  }
});
