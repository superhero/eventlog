import type { IncomingMessage, ServerResponse } from 'node:http';
import pg from 'pg';
import * as sdk from '../../sdk/index.js';
import { HttpError, readJson, sendJson } from './http.js';
import { SignInError, type Session, type Sessions } from './sessions.js';

// The JSON API of the browser part. Each call goes through the SDK on the pool of the session
// (RFC 0051). The database decides what the login can do: a refused call returns the error of
// PostgreSQL (ADR B03).

type Body = Record<string, unknown>;

interface Context
{
  sessions: Sessions;
  session: Session;
  address: string;
  query: URLSearchParams;
  body: () => Promise<Body>;
}

// The longest list that one answer holds.
const listLimit = 1000;

// The most online consumers that the portal shows. The read asks for one row more, 10000, which is
// the lowest value of the build setting limits.read_rows, so each build permits it (RFC 0058).
const consumerLimit = 9999;

type Handler = (context: Context) => Promise<unknown>;

// A gap of RFC 0054: the screen shows the control, but the database has no way to do it yet.
function gap(message: string): never
{
  throw new HttpError(501, message);
}

function text(body: Body, name: string): string
{
  const value = body[name];
  if (typeof value !== 'string' || value.trim() === '') throw new HttpError(400, `${name} must be a text`);
  return value;
}

// A text that can be empty. The contract of the event limits its length and form.
function anyText(body: Body, name: string): string
{
  const value = body[name];
  if (typeof value !== 'string') throw new HttpError(400, `${name} must be a text`);
  return value;
}

// A user never chooses a password: the browser part generates 64 characters (RFC 0054).
function generatedPassword(body: Body, name: string): string
{
  const value = body[name];
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{64}$/u.test(value)) throw new HttpError(400, `${name} must be a password that the portal generated`);
  return value;
}

function integer(value: unknown, name: string): number
{
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isInteger(number)) throw new HttpError(400, `${name} must be an integer`);
  return number;
}

function texts(body: Body, name: string): string[]
{
  const value = body[name];
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new HttpError(400, `${name} must be a list of texts`);
  return value as string[];
}

function roleNames(body: Body, name: string): string[]
{
  const values = texts(body, name);
  for (const value of values) if (!(sdk.permissionRoles as readonly string[]).includes(value)) throw new HttpError(400, `"${value}" is not a permission role`);
  return values;
}

const positiveQuery = (query: URLSearchParams, name: string, fallback: number): number =>
{
  const value = query.get(name);
  return value === null || value === '' ? fallback : integer(value, name);
};

function oneOf<T extends string>(value: string, name: string, values: readonly T[]): T
{
  if (!(values as readonly string[]).includes(value)) throw new HttpError(400, `${name} must be one of: ${values.join(', ')}`);
  return value as T;
}

const bool = (value: string | null): boolean | undefined => value === null || value === '' ? undefined : value === 'true';

// A part of a screen that the login cannot read must not hide the other parts. Each part
// returns its data or its error.
async function part<T>(read: () => Promise<T>): Promise<{ data: T } | { error: string; code?: string }>
{
  try
  {
    return { data: await read() };
  }
  catch (error)
  {
    const { message, code } = describe(error);
    return { error: message, ...code ? { code } : {} };
  }
}

async function partFor<T>(context: Context, role: sdk.PermissionRole, read: () => Promise<T[]>): Promise<{ data: T[] } | { error: string; code?: string }>
{
  return context.session.roles.includes(role) ? part(read) : { data: [] };
}

export function describe(error: unknown): { status: number; message: string; code?: string }
{
  if (error instanceof HttpError) return { status: error.status, message: error.message, ...error.code ? { code: error.code } : {} };
  if (error instanceof SignInError) return { status: error.status, message: error.message };
  if (error instanceof pg.DatabaseError && error.code)
  {
    // 42501: insufficient privilege. The other errors of PostgreSQL are errors of the request.
    return { status: error.code === '42501' ? 403 : 400, message: error.message, code: error.code };
  }
  // A network error, for example ECONNREFUSED, names the address of the database. The server
  // logs it, and the user gets a fixed message.
  if (typeof (error as { code?: unknown } | null)?.code === 'string')
  {
    console.error('portal: the database is not available:', error);
    return { status: 503, message: 'the database is not available' };
  }
  if (error instanceof Error && error.message && !(error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError))
  {
    // The SDK checks its arguments, for example a login name, with a plain Error.
    return { status: 400, message: error.message };
  }
  console.error('portal: internal error', error);
  return { status: 500, message: 'internal error of the portal' };
}

function eventSession(context: Context): sdk.Queryable
{
  if (context.session.kind !== 'event') throw new HttpError(403, 'a login with CREATEROLE works only on the logins database');
  return context.session.pool;
}

function loginsSession(context: Context): sdk.Queryable
{
  if (context.session.kind !== 'logins') throw new HttpError(403, 'only a login with CREATEROLE administrates the logins');
  return context.session.pool;
}

const get: Record<string, Handler> = {
  '/api/session': async ({ session }) => ({ login: session.login, kind: session.kind, roles: session.roles }),

  // The profiles are a projection in the event database. A login with CREATEROLE never
  // connects there, so it has no profile (RFC 0049).
  '/api/profile': async context =>
  {
    if (context.session.kind !== 'event' || !context.session.roles.includes('writer_profile')) return { profile: null };
    return { profile: await sdk.loginProfilesRead(context.session.pool) };
  },

  '/api/overview': async context =>
  {
    const db = eventSession(context);
    return {
      events: await part(() => sdk.statisticsReadEvents(db, 14)),
      deadLetters: await part(() => sdk.statisticsReadDeadLetters(db, 7)),
      assignment: await part(() => sdk.statisticsReadAssignment(db, 7)),
      paces: await part(() => sdk.statisticsReadPaces(db, 7)),
      logGrowth: await part(() => sdk.statisticsReadLogGrowth(db, 8)),
      logSize: await part(() => sdk.catalogReadLogSize(db)),
      projections: await part(() => sdk.catalogReadProjections(db)),
    };
  },

  '/api/contracts': async context => sdk.structureReadContracts(eventSession(context)),

  // Keyset pages in root order (RFC 0055): "after" is the last root of the page before. One
  // row more than the page shows, so the browser part can tell that a next page exists.
  '/api/roots': async context =>
  {
    const { query } = context;
    const limit = positiveQuery(query, 'limit', 25);
    if (limit < 1 || limit > listLimit) throw new HttpError(400, `limit must be between 1 and ${listLimit}`);
    const after = query.get('after');
    const roots = await sdk.aggregateReadRoots(eventSession(context), { aggregate: query.get('aggregate') ?? '', rowLimit: limit + 1, ...(after ? { afterRoot: after } : {}) });
    return { roots: roots.slice(0, limit), more: roots.length > limit };
  },

  // One row more than the page shows, so the browser part can tell that the list is cut.
  '/api/timeline': async context =>
  {
    const events = await sdk.aggregateReadEvents(eventSession(context), { aggregate: context.query.get('aggregate') ?? '', root: context.query.get('root') ?? '', rowLimit: listLimit + 1 });
    return { rows: events.slice(0, listLimit), more: events.length > listLimit };
  },

  '/api/consumer-groups': async context =>
  {
    const db = eventSession(context);
    // One row more than the page shows, so the browser part can tell that the list is cut.
    const consumers = await partFor(context, 'reader_consumer_queue', () => sdk.consumerQueueReadConsumers(db, { rowLimit: consumerLimit + 1 }));
    return {
      // A part that the roles of the login do not allow is empty, not an error: the browser
      // part hides what the login cannot do (RFC 0051).
      subscriptions: await partFor(context, 'reader_structure', () => sdk.structureReadSubscriptions(db)),
      paces: await partFor(context, 'reader_structure', () => sdk.structureReadPaces(db)),
      consumers: 'data' in consumers ? { data: consumers.data.slice(0, consumerLimit) } : consumers,
      moreConsumers: 'data' in consumers && consumers.data.length > consumerLimit,
    };
  },

  '/api/dead-letters': async context =>
  {
    const { query } = context;
    const filter: sdk.DeadLetterFilter = { rowLimit: listLimit + 1, handledFilter: query.get('state') === 'handled', descending: bool(query.get('descending')) ?? false };
    if (query.get('group')) filter.groupFilter = query.get('group') as string;
    if (query.get('aggregate')) filter.aggregateFilter = query.get('aggregate') as string;
    if (query.get('sort')) filter.sortColumn = oneOf(query.get('sort') as string, 'sort', ['dead lettered', 'aggregate', 'root', 'event', 'consumer group'] as const);
    const rows = await sdk.consumerQueueReadDeadLetters(eventSession(context), filter);
    return { rows: rows.slice(0, listLimit), more: rows.length > listLimit };
  },

  '/api/event': async context =>
  {
    const event = await sdk.eventRead(eventSession(context), context.query.get('id') ?? '');
    if (!event) throw new HttpError(404, 'no event has this ID');
    return event;
  },

  '/api/projections': async context => sdk.catalogReadProjections(eventSession(context)),

  '/api/projection': async context =>
  {
    const projection = await sdk.catalogReadProjection(eventSession(context), context.query.get('name') ?? '');
    if (!projection) throw new HttpError(404, 'no projection has this name');
    return projection;
  },

  '/api/logins': async context => ({ logins: await sdk.listLogins(loginsSession(context)), roles: sdk.permissionRoles }),
};

const post: Record<string, Handler> = {
  '/api/contracts/register': async context =>
  {
    const body = await context.body();
    const format = text(body, 'format');
    if (format !== 'json-schema' && format !== 'avro') throw new HttpError(400, 'format must be json-schema or avro');
    let schema: sdk.JsonValue;
    try
    {
      schema = JSON.parse(text(body, 'schema')) as sdk.JsonValue;
    }
    catch
    {
      throw new HttpError(400, 'the schema is not valid JSON');
    }
    return { eventId: await sdk.registerContract(eventSession(context), { aggregate: text(body, 'aggregate'), event: text(body, 'event'), schema, format }) };
  },

  '/api/contracts/remove': async context =>
  {
    const body = await context.body();
    return { eventId: await sdk.removeContract(eventSession(context), { aggregate: text(body, 'aggregate'), event: text(body, 'event'), version: text(body, 'version') }) };
  },

  // The subscription and its pace are one change: both appends commit together, or neither.
  '/api/subscriptions/register': async context =>
  {
    const body = await context.body();
    eventSession(context);
    const subscription = { consumerGroupName: text(body, 'consumerGroupName'), aggregate: text(body, 'aggregate'), event: text(body, 'event'), version: text(body, 'version') };
    const pace = body.pace === undefined || body.pace === null ? null : body.pace as Body;
    const paced = pace ? { consumerGroupName: subscription.consumerGroupName, events: integer(pace.events, 'limit'), seconds: integer(pace.seconds, 'seconds') } : null;
    const client = await context.session.pool.connect();
    // The pool does not listen for errors of a client that is out of the pool. Without a
    // listener, a connection that ends in the transaction would stop the process.
    let lost: Error | undefined;
    const onError = (error: Error): void =>
    {
      lost = error;
    };
    client.on('error', onError);
    try
    {
      await client.query('BEGIN');
      const eventIds = [await sdk.registerSubscription(client, subscription)];
      if (paced) eventIds.push(await sdk.paceConsumerGroup(client, paced));
      await client.query('COMMIT');
      return { eventIds };
    }
    catch (error)
    {
      if (!lost) await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    finally
    {
      client.off('error', onError);
      // A lost connection does not go back to the pool.
      client.release(lost);
    }
  },

  '/api/subscriptions/remove': async context =>
  {
    const body = await context.body();
    return { eventId: await sdk.removeSubscription(eventSession(context), { consumerGroupName: text(body, 'consumerGroupName'), aggregate: text(body, 'aggregate'), event: text(body, 'event'), version: text(body, 'version') }) };
  },

  '/api/paces/set': async context =>
  {
    const body = await context.body();
    const db = eventSession(context);
    const consumerGroupName = text(body, 'consumerGroupName');
    if (body.pace === null) return { eventId: await sdk.unpaceConsumerGroup(db, consumerGroupName) };
    const pace = (body.pace ?? {}) as Body;
    return { eventId: await sdk.paceConsumerGroup(db, { consumerGroupName, events: integer(pace.events, 'limit'), seconds: integer(pace.seconds, 'seconds') }) };
  },

  // The events reference the connection of the portal session, so the log shows who did it
  // (ADR B05, RFC 0051).
  '/api/consumers/unregister': async context =>
  {
    const body = await context.body();
    return { eventId: await sdk.consumersUnregisterOtherWithRetry(eventSession(context), text(body, 'consumerGroupName'), text(body, 'consumerId')) };
  },

  '/api/dead-letters/handle': async context =>
  {
    const body = await context.body();
    return { eventId: await sdk.consumersHandleDeadLetterWithRetry(eventSession(context), text(body, 'consumerGroupName'), text(body, 'eventId')) };
  },

  '/api/logins/create': async context =>
  {
    const body = await context.body();
    await sdk.createLogin(loginsSession(context), { login: text(body, 'login'), password: generatedPassword(body, 'password'), roles: texts(body, 'roles') });
    return {};
  },

  // The changed roles and a new password of one login. The calls are separate statements, so
  // a refused change leaves the earlier changes done. The browser part reloads the list after it.
  '/api/logins/update': async context =>
  {
    const body = await context.body();
    const db = loginsSession(context);
    const login = text(body, 'login');
    // Each input is checked before the first change.
    const grant = roleNames(body, 'grant');
    const revoke = roleNames(body, 'revoke');
    if (grant.some(role => revoke.includes(role))) throw new HttpError(400, 'a role cannot be in grant and in revoke');
    const password = body.password !== undefined && body.password !== '' ? generatedPassword(body, 'password') : null;
    // The own password changes only on the Profile, with the current password. Else a stolen
    // session could take over the login with CREATEROLE.
    if (password && login === context.session.login) throw new HttpError(400, 'change your own password on the Profile, with the current password');
    for (const role of grant) await sdk.grantPermissionRole(db, login, role);
    for (const role of revoke) await sdk.revokePermissionRole(db, login, role);
    if (password) await sdk.setLoginPassword(db, login, password);
    return {};
  },

  '/api/logins/remove': async context =>
  {
    const body = await context.body();
    await sdk.removeLogin(loginsSession(context), text(body, 'login'));
    return {};
  },

  // The current password is checked with a new connection. Then the pool of the session uses
  // the new password.
  '/api/profile/password': async ({ sessions, session, body, address }) =>
  {
    const values = await body();
    // The new password is checked first. Else a 400 after a correct current password would
    // tell a stolen session that its guess is correct.
    const password = generatedPassword(values, 'password');
    await sessions.checkPassword(session, text(values, 'currentPassword'), address);
    await sdk.changeOwnPassword(session.pool, password);
    await sessions.replacePassword(session, password);
    return {};
  },

  '/api/profile/save': async context =>
  {
    const body = await context.body();
    if (context.session.kind !== 'event') gap('a login with CREATEROLE has no profile, because the profiles are in the event database (RFC 0049)');
    const profile = { name: anyText(body, 'name'), title: anyText(body, 'title'), email: anyText(body, 'email') };
    return { eventId: await sdk.loginProfilesSaveWithRetry(context.session.pool, profile) };
  },
};

export async function handleApi(request: IncomingMessage, response: ServerResponse, url: URL, sessions: Sessions, session: Session | undefined): Promise<void>
{
  const routes = request.method === 'GET' ? get : request.method === 'POST' ? post : undefined;
  const handler = routes?.[url.pathname];
  if (!handler) throw new HttpError(routes ? 404 : 405, routes ? 'no API has this path' : 'the API takes only GET and POST');
  if (!session) throw new HttpError(401, 'sign in first');
  // A change request must come from the portal before anything runs (readJson).
  const body = request.method === 'POST' ? await readJson(request) : {};
  await sessions.verify(session);
  const result = await handler({ sessions, session, address: request.socket.remoteAddress ?? 'unknown', query: url.searchParams, body: async () => body });
  sendJson(response, 200, result ?? {});
}
