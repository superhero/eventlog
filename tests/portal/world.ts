import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import pg from 'pg';
import { inject } from 'vitest';
import { After, QuickPickleWorld, defineParameterType, setWorldConstructor } from 'quickpickle';
import { createPortal } from '../../src/portal/server/main.js';
import { logins, type PortalLogin } from './logins.js';

defineParameterType({ name: 'login', regexp: new RegExp(Object.keys(logins).join('|')), transformer: (login: string) => login as PortalLogin });

export interface Answer
{
  status: number;
  headers: Headers;
  body: Record<string, unknown> & { error?: string };
}

// The state of one scenario: its own portal server, and the session cookie of each login.
export class PortalWorld extends QuickPickleWorld
{
  readonly suffix = randomBytes(3).toString('hex');
  readonly cookies = new Map<string, string>();
  answer?: Answer;
  answers: Answer[] = [];
  password?: string;
  private portal?: ReturnType<typeof createPortal>;
  private base = '';

  async start(): Promise<void>
  {
    if (this.portal) return;
    const uri = new URL(inject('databaseUri'));
    this.portal = createPortal({ host: '127.0.0.1', port: 0, databaseHost: uri.hostname, databasePort: Number(uri.port), loginsDatabase: 'postgres', eventDatabase: 'eventlog', insecureCookie: false, ssl: false, webRoot: resolve(import.meta.dirname, '../../build/portal/web') });
    await new Promise<void>(done => this.portal?.server.listen(0, '127.0.0.1', done));
    this.base = `http://127.0.0.1:${(this.portal.server.address() as AddressInfo).port}`;
  }

  get origin(): string
  {
    return this.base;
  }

  name(value: string): string
  {
    return `${value}_${this.suffix}`;
  }

  // A request as the browser part sends it: the cookie of the login, and for a POST the
  // Origin of the portal and a JSON body.
  async request(method: 'GET' | 'POST', path: string, options: { as?: string; body?: unknown; origin?: string | null; contentType?: string } = {}): Promise<Answer>
  {
    await this.start();
    const headers: Record<string, string> = {};
    const cookie = options.as === undefined ? undefined : this.cookies.get(options.as);
    if (cookie) headers.Cookie = cookie;
    if (method === 'POST')
    {
      if (options.origin !== null) headers.Origin = options.origin ?? this.base;
      headers['Content-Type'] = options.contentType ?? 'application/json';
    }
    const response = await fetch(this.base + path, { method, headers, ...method === 'POST' ? { body: JSON.stringify(options.body ?? {}) } : {} });
    const text = await response.text();
    let body: Answer['body'] = {};
    try
    {
      body = JSON.parse(text);
    }
    catch
    {
      body = { text };
    }
    this.answer = { status: response.status, headers: response.headers, body };
    return this.answer;
  }

  async signIn(as: string, login: string, password: string): Promise<Answer>
  {
    const answer = await this.request('POST', '/api/sign-in', { body: { login, password } });
    const cookie = answer.headers.get('set-cookie');
    if (cookie && answer.status === 200) this.cookies.set(as, cookie.split(';')[0] as string);
    return answer;
  }

  // A superuser client, to check the state that the portal cannot read.
  async superuser<T>(read: (client: pg.Client) => Promise<T>): Promise<T>
  {
    const client = new pg.Client({ connectionString: inject('databaseUri') });
    await client.connect();
    try
    {
      return await read(client);
    }
    finally
    {
      await client.end();
    }
  }

  // A client of a login of tests/portal/logins.ts, on the event database.
  async connected<T>(login: string, use: (client: pg.Client) => Promise<T>): Promise<T>
  {
    const uri = new URL(inject('databaseUri'));
    uri.username = login;
    uri.password = 'qa-only';
    const client = new pg.Client({ connectionString: uri.toString() });
    await client.connect();
    try
    {
      return await use(client);
    }
    finally
    {
      await client.end();
    }
  }

  async stop(): Promise<void>
  {
    if (!this.portal) return;
    await new Promise(done => this.portal?.server.close(done));
    await this.portal.sessions.closeAll();
  }
}

setWorldConstructor(PortalWorld);

After(async (world: PortalWorld) =>
{
  await world.stop();
});
