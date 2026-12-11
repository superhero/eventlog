import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Given, Then, When } from 'quickpickle';
import * as sdk from '../../src/sdk/index.js';
import { logins, type PortalLogin } from './logins.js';
import type { PortalWorld } from './world.js';
// The world defines the parameter type {login}, which the steps use.
import './world.js';

// A password as the browser part generates it: 64 characters of A-Z, a-z, 0-9, "-" and "_".
const generated = (): string => randomBytes(48).toString('base64url');

const schema = JSON.stringify({ type: 'record', name: 'placed', fields: [{ name: 'total', type: 'int' }] });

Given('the {login} signs in', async (world: PortalWorld, login: PortalLogin) =>
{
  const answer = await world.signIn(login, logins[login].name, 'qa-only');
  assert.equal(answer.status, 200, answer.body.error ?? '');
});

When('the {login} signs in with the password {string}', async (world: PortalWorld, login: PortalLogin, password: string) =>
{
  await world.signIn(login, logins[login].name, password);
});

When('the setup administrator signs in', async (world: PortalWorld) =>
{
  await world.signIn('setup', 'eventlog_admin', 'qa-only');
});

When('the {login} reads {string}', async (world: PortalWorld, login: PortalLogin, path: string) =>
{
  await world.request('GET', path, { as: login });
});

When('an anonymous client reads {string}', async (world: PortalWorld, path: string) =>
{
  await world.request('GET', path);
});

When('the {login} registers a contract for aggregate {string}', async (world: PortalWorld, login: PortalLogin, aggregate: string) =>
{
  await world.request('POST', '/api/contracts/register', { as: login, body: { aggregate: world.name(aggregate), event: 'placed', format: 'avro', schema } });
});

When('the {login} registers a contract for aggregate {string} with the Origin {string}', async (world: PortalWorld, login: PortalLogin, aggregate: string, origin: string) =>
{
  await world.request('POST', '/api/contracts/register', { as: login, origin, body: { aggregate: world.name(aggregate), event: 'placed', format: 'avro', schema } });
});

When('the {login} registers a contract for aggregate {string} without an Origin', async (world: PortalWorld, login: PortalLogin, aggregate: string) =>
{
  await world.request('POST', '/api/contracts/register', { as: login, origin: null, body: { aggregate: world.name(aggregate), event: 'placed', format: 'avro', schema } });
});

When('the {login} signs out', async (world: PortalWorld, login: PortalLogin) =>
{
  await world.request('POST', '/api/sign-out', { as: login });
});

When('the {login} signs out with the content type {string}', async (world: PortalWorld, login: PortalLogin, contentType: string) =>
{
  await world.request('POST', '/api/sign-out', { as: login, contentType });
});

When('the {login} handles a dead letter', async (world: PortalWorld, login: PortalLogin) =>
{
  await world.request('POST', '/api/dead-letters/handle', { as: login, body: { consumerGroupName: 'billing', eventId: '00000000-0000-7000-8000-000000000000' } });
});

When('the {login} unregisters a consumer that is not online', async (world: PortalWorld, login: PortalLogin) =>
{
  await world.request('POST', '/api/consumers/unregister', { as: login, body: { consumerGroupName: 'billing', consumerId: '00000000-0000-7000-8000-000000000000' } });
});

async function createLogin(world: PortalWorld, login: string, first: string, second: string): Promise<void>
{
  if (!world.cookies.has('admin')) await world.signIn('admin', logins.admin.name, 'qa-only');
  world.password = generated();
  await world.request('POST', '/api/logins/create', { as: 'admin', body: { login: world.name(login), password: world.password, roles: [first, second] } });
}

When('the admin creates the login {string} with the roles {string} and {string}', createLogin);

When('the login {string} changes its password', async (world: PortalWorld, login: string) =>
{
  const current = world.password as string;
  world.password = generated();
  await world.request('POST', '/api/profile/password', { as: login, body: { currentPassword: current, password: world.password } });
});

Then('the answer has status {int}', (world: PortalWorld, status: number) =>
{
  assert.equal(world.answer?.status, status, JSON.stringify(world.answer?.body));
});

Then('the error contains {string}', (world: PortalWorld, text: string) =>
{
  assert.match(world.answer?.body.error ?? '', new RegExp(text, 'iu'));
});

Then('the session is an event session with the role {string}', (world: PortalWorld, role: string) =>
{
  assert.equal(world.answer?.body.kind, 'event');
  assert.ok((world.answer?.body.roles as string[]).includes(role));
});

Then('the session is a logins session', (world: PortalWorld) =>
{
  assert.equal(world.answer?.status, 200, world.answer?.body.error ?? '');
  assert.equal(world.answer?.body.kind, 'logins');
  assert.deepEqual(world.answer?.body.roles, []);
});

Then('the cookie of the session is HttpOnly, SameSite=Strict and Secure', (world: PortalWorld) =>
{
  const cookie = world.answer?.headers.get('set-cookie') ?? '';
  for (const part of ['HttpOnly', 'SameSite=Strict', 'Secure', 'Path=/']) assert.ok(cookie.split('; ').includes(part), `${cookie} has no ${part}`);
});

Then('the contracts have no aggregate {string}', async (world: PortalWorld, aggregate: string) =>
{
  const answer = await world.request('GET', '/api/contracts', { as: 'operator' });
  assert.ok(!(answer.body as unknown as { aggregate: string }[]).some(contract => contract.aggregate === world.name(aggregate)));
});

Then('the contracts have the aggregate {string} with version {string}', async (world: PortalWorld, aggregate: string, version: string) =>
{
  const answer = await world.request('GET', '/api/contracts', { as: 'operator' });
  assert.ok((answer.body as unknown as { aggregate: string; version: string }[]).some(contract => contract.aggregate === world.name(aggregate) && contract.version === version));
});

Then('the login {string} has the roles {string} and {string}', async (world: PortalWorld, login: string, first: string, second: string) =>
{
  const answer = await world.request('GET', '/api/logins', { as: 'admin' });
  const found = (answer.body.logins as { login: string; roles: string[] }[]).find(row => row.login === world.name(login));
  assert.deepEqual(found?.roles, [first, second].sort());
});

Then('the password of the login {string} is stored as a SCRAM-SHA-256 verifier', async (world: PortalWorld, login: string) =>
{
  const stored = await world.superuser(async client => (await client.query<{ rolpassword: string }>('SELECT rolpassword FROM pg_catalog.pg_authid WHERE rolname = $1', [world.name(login)])).rows[0]?.rolpassword);
  assert.match(stored ?? '', /^SCRAM-SHA-256\$4096:/u);
});

const signsIn = async (world: PortalWorld, login: string) =>
{
  const answer = await world.signIn(login, world.name(login), world.password as string);
  assert.equal(answer.status, 200, answer.body.error ?? '');
};

Then('the login {string} signs in with its password', signsIn);
Then('the login {string} signs in with its new password', signsIn);

Then('the login {string} does not exist', async (world: PortalWorld, login: string) =>
{
  const count = await world.superuser(async client => (await client.query<{ count: string }>('SELECT pg_catalog.count(*) AS count FROM pg_catalog.pg_roles WHERE rolname = $1', [world.name(login)])).rows[0]?.count);
  assert.equal(count, '0');
});

Then('the answer has the header {string} with {string}', (world: PortalWorld, header: string, text: string) =>
{
  assert.ok((world.answer?.headers.get(header) ?? '').includes(text), `${header}: ${world.answer?.headers.get(header)}`);
});


When('the {login} sets the roles of the login {string} to {string}', async (world: PortalWorld, login: PortalLogin, target: string, role: string) =>
{
  const answer = await world.request('GET', '/api/logins', { as: login });
  const current = (answer.body.logins as { login: string; roles: string[] }[]).find(row => row.login === world.name(target))?.roles ?? [];
  await world.request('POST', '/api/logins/update', { as: login, body: { login: world.name(target), grant: [role].filter(value => !current.includes(value)), revoke: current.filter(value => value !== role), password: '' } });
});

When('the {login} removes the login {string}', async (world: PortalWorld, login: PortalLogin, target: string) =>
{
  await world.request('POST', '/api/logins/remove', { as: login, body: { login: world.name(target) } });
});

Given('the setup administrator grants {string} to the login {string}', async (world: PortalWorld, role: string, login: string) =>
{
  await world.superuser(client => client.query(`GRANT ${role} TO ${world.name(login)}`));
});

When('the {login} sets a password of {int} characters for the login {string}', async (world: PortalWorld, login: PortalLogin, length: number, target: string) =>
{
  await world.request('POST', '/api/logins/update', { as: login, body: { login: world.name(target), grant: [], revoke: [], password: 'a'.repeat(length) } });
});

When('the {login} saves the profile name {string}, title {string} and email {string}', async (world: PortalWorld, login: PortalLogin, name: string, title: string, email: string) =>
{
  await world.request('POST', '/api/profile/save', { as: login, body: { name, title, email } });
});

Then('the {login} reads its profile: {string}, {string} and {string}', async (world: PortalWorld, login: PortalLogin, name: string, title: string, email: string) =>
{
  const answer = await world.request('GET', '/api/profile', { as: login });
  assert.deepEqual(answer.body.profile, { login: logins[login].name, name, title, email });
});

Then('the trigger {string} has the actions {string} and {string}', (world: PortalWorld, trigger: string, first: string, second: string) =>
{
  assert.equal(world.answer?.status, 200, world.answer?.body.error ?? '');
  const triggers = (world.answer?.body as unknown as { triggers: { trigger: string; actions: string[] }[] }).triggers;
  assert.deepEqual(triggers.find(row => row.trigger === trigger)?.actions, [first, second]);
});

When('the admin sets a generated password for its own login', async (world: PortalWorld) =>
{
  await world.request('POST', '/api/logins/update', { as: 'admin', body: { login: logins.admin.name, grant: [], revoke: [], password: 'a'.repeat(64) } });
});

// More attempts than the limit: an attempt that counted would get 429.
When('a client signs in {int} times as the reader with a NUL and the password {string}', async (world: PortalWorld, times: number, password: string) =>
{
  world.answers = [];
  for (let index = 0; index < times; index++) world.answers.push(await world.request('POST', '/api/sign-in', { body: { login: `${logins.reader.name}\u0000application_name\u0000x1`, password } }));
});

Then('each answer has status {int} and contains {string}', (world: PortalWorld, status: number, text: string) =>
{
  assert.ok(world.answers.length > 0);
  for (const answer of world.answers)
  {
    assert.equal(answer.status, status);
    assert.ok(String(answer.body.error ?? '').includes(text), String(answer.body.error));
  }
});

When('a client signs in {int} times as the reader with a wrong password', async (world: PortalWorld, times: number) =>
{
  await world.start();
  const answers = await Promise.all(Array.from({ length: times }, () => world.request('POST', '/api/sign-in', { body: { login: logins.reader.name, password: 'wrong' } })));
  const statuses = answers.map(answer => answer.status);
  // The limit counts each attempt before the connection, so parallel attempts cannot pass it.
  assert.ok(statuses.filter(status => status === 401).length <= 10, `statuses: ${statuses.join(', ')}`);
  assert.ok(statuses.filter(status => status === 429).length >= times - 10, `statuses: ${statuses.join(', ')}`);
});

Given('the operator appends {int} events of aggregate {string} with root {string}', async (world: PortalWorld, count: number, aggregate: string, root: string) =>
{
  await world.request('POST', '/api/contracts/register', { as: 'operator', body: { aggregate: world.name(aggregate), event: 'placed', format: 'avro', schema } });
  assert.equal(world.answer?.status, 200, world.answer?.body.error ?? '');
  await world.connected(logins.operator.name, async client =>
  {
    const items = Array.from({ length: count }, (_, index) => ({ root, eventBody: { total: index } }));
    await sdk.logInsertBatchWithRetry(client, { aggregate: world.name(aggregate), event: 'placed', version: '1.0', items });
  });
});

Given('the operator appends one event of aggregate {string} for each of the roots {string}', async (world: PortalWorld, aggregate: string, roots: string) =>
{
  await world.request('POST', '/api/contracts/register', { as: 'operator', body: { aggregate: world.name(aggregate), event: 'placed', format: 'avro', schema } });
  assert.equal(world.answer?.status, 200, world.answer?.body.error ?? '');
  await world.connected(logins.operator.name, async client =>
  {
    const items = roots.split(',').map(root => ({ root: root.trim(), eventBody: { total: 0 } }));
    await sdk.logInsertBatchWithRetry(client, { aggregate: world.name(aggregate), event: 'placed', version: '1.0', items });
  });
});

When('the {login} reads the roots of aggregate {string}, {int} at a time', async (world: PortalWorld, login: PortalLogin, aggregate: string, limit: number) =>
{
  await world.request('GET', `/api/roots?${new URLSearchParams({ aggregate: world.name(aggregate), limit: String(limit) })}`, { as: login });
});

When('the {login} reads the roots of aggregate {string}, {int} at a time, after root {string}', async (world: PortalWorld, login: PortalLogin, aggregate: string, limit: number, after: string) =>
{
  await world.request('GET', `/api/roots?${new URLSearchParams({ aggregate: world.name(aggregate), limit: String(limit), after })}`, { as: login });
});

Then('the roots are {string}, and a next page exists', (world: PortalWorld, roots: string) =>
{
  const body = (world.answer?.body ?? {}) as { roots?: { root: string }[]; more?: boolean };
  assert.deepEqual([(body.roots ?? []).map(row => row.root), body.more], [roots.split(',').map(root => root.trim()), true], JSON.stringify(body));
});

Then('the roots are {string}, and no next page exists', (world: PortalWorld, roots: string) =>
{
  const body = (world.answer?.body ?? {}) as { roots?: { root: string }[]; more?: boolean };
  assert.deepEqual([(body.roots ?? []).map(row => row.root), body.more], [roots.split(',').map(root => root.trim()), false], JSON.stringify(body));
});

Then('the answer has {int} rows', (world: PortalWorld, count: number) =>
{
  const body = world.answer?.body as unknown;
  const rows = Array.isArray(body) ? body : (body as { rows?: unknown[]; roots?: unknown[] }).rows ?? (body as { roots?: unknown[] }).roots ?? [];
  assert.equal(rows.length, count, JSON.stringify(body));
});

Then('each part of the answer has data', (world: PortalWorld) =>
{
  for (const [name, part] of Object.entries(world.answer?.body ?? {})) assert.ok(part && typeof part === 'object' && 'data' in part, `${name}: ${JSON.stringify(part)}`);
});

Then('each part of the answer has an error', (world: PortalWorld) =>
{
  for (const [name, part] of Object.entries(world.answer?.body ?? {}))
  {
    if (name === 'projections' || name === 'logSize') continue;
    assert.ok(part && typeof part === 'object' && 'error' in part, `${name}: ${JSON.stringify(part)}`);
  }
});

When('the {login} reads the roots of aggregate {string}', async (world: PortalWorld, login: PortalLogin, aggregate: string) =>
{
  await world.request('GET', `/api/roots?${new URLSearchParams({ aggregate: world.name(aggregate) })}`, { as: login });
});

When('the {login} reads the timeline of aggregate {string} and root {string}', async (world: PortalWorld, login: PortalLogin, aggregate: string, root: string) =>
{
  await world.request('GET', `/api/timeline?${new URLSearchParams({ aggregate: world.name(aggregate), root })}`, { as: login });
});

Then('the login {string} still has the roles {string} and {string}', async (world: PortalWorld, login: string, first: string, second: string) =>
{
  const answer = await world.request('GET', '/api/logins', { as: 'admin' });
  const found = (answer.body.logins as { login: string; roles: string[] }[]).find(row => row.login === world.name(login));
  assert.deepEqual(found?.roles, [first, second].sort());
});

Then('the login {string} has the role {string} only', async (world: PortalWorld, login: string, role: string) =>
{
  const answer = await world.request('GET', '/api/logins', { as: 'admin' });
  assert.deepEqual((answer.body.logins as { login: string; roles: string[] }[]).find(row => row.login === world.name(login))?.roles, [role]);
});

When('the login {string} changes its password with a wrong current password', async (world: PortalWorld, login: string) =>
{
  await world.request('POST', '/api/profile/password', { as: login, body: { currentPassword: 'wrong', password: generated() } });
});

When('the login {string} reads {string}', async (world: PortalWorld, login: string, path: string) =>
{
  await world.request('GET', path, { as: login });
});

When('the setup administrator gives CREATEROLE to the login {string}', async (world: PortalWorld, login: string) =>
{
  await world.superuser(client => client.query(`ALTER ROLE ${world.name(login)} CREATEROLE`));
});
