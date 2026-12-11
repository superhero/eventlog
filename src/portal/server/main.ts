import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { describe, handleApi } from './api.js';
import { readConfig, type Config } from './config.js';
import { HttpError, parseCookies, readJson, sendJson, sendStatic } from './http.js';
import { Sessions, SignInError } from './sessions.js';

// The server part of the admin portal (RFC 0051): the JSON API over the SDK, and the static
// files of the browser part. It listens on HTTP. The organization puts it behind its own TLS
// proxy.

const cookieName = 'portal_session';
const failedSignInTime = 1000;

function validLogin(login: string): boolean
{
  return Buffer.byteLength(login, 'utf8') <= 63 && !/[\u0000-\u001f\u007f]/u.test(login);
}

function cookie(config: Config, value: string, maxAge?: number): string
{
  return [`${cookieName}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', ...config.insecureCookie ? [] : ['Secure'], ...maxAge === undefined ? [] : [`Max-Age=${maxAge}`]].join('; ');
}

export function createPortal(config: Config): { server: ReturnType<typeof createServer>; sessions: Sessions }
{
  const sessions = new Sessions(config);

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void>
  {
    const url = new URL(request.url ?? '/', 'http://portal');
    const id = parseCookies(request.headers.cookie).get(cookieName);
    const session = sessions.get(id);
    if (url.pathname === '/api/sign-in' && request.method === 'POST')
    {
      const body = await readJson(request);
      if (typeof body.login !== 'string' || typeof body.password !== 'string' || !body.login || !body.password) throw new HttpError(400, 'login and password must be texts');
      // node-postgres does not check the startup packet: a NUL in the login adds parameters,
      // and PostgreSQL cuts a name after 63 bytes. Both would make a new key in the limit.
      if (!validLogin(body.login) || body.password.includes('\0')) throw new HttpError(400, 'the login must be 1 to 63 bytes, without control characters');
      const started = Date.now();
      const release = sessions.limit.begin(`${request.socket.remoteAddress ?? 'unknown'} ${body.login}`);
      let created;
      try
      {
        created = await sessions.signIn(body.login, body.password);
        release();
      }
      catch (error)
      {
        if (error instanceof SignInError && error.status === 503) release();
        // A refused login with a correct password takes longer than a wrong password. Each
        // failed sign-in waits to the same time, so the time does not tell them apart.
        if (error instanceof SignInError && error.status === 401) await new Promise(resolve => setTimeout(resolve, Math.max(0, started + failedSignInTime - Date.now())));
        throw error;
      }
      if (session) await sessions.signOut(session.id);
      sendJson(response, 200, { login: created.login, kind: created.kind, roles: created.roles }, { 'Set-Cookie': cookie(config, created.id) });
      return;
    }
    if (url.pathname === '/api/sign-out' && request.method === 'POST')
    {
      await readJson(request);
      if (session) await sessions.signOut(session.id);
      sendJson(response, 200, {}, { 'Set-Cookie': cookie(config, '', 0) });
      return;
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/'))
    {
      await handleApi(request, response, url, sessions, session);
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'only GET for the browser part');
    await sendStatic(response, config.webRoot, url.pathname);
  }

  const server = createServer((request, response) =>
  {
    route(request, response).catch((error: unknown) =>
    {
      const described = error instanceof URIError ? { status: 400, message: 'the path is not valid' } : describe(error);
      if (response.headersSent)
      {
        response.destroy();
        return;
      }
      sendJson(response, described.status, { error: described.message, ...'code' in described && described.code ? { code: described.code } : {} });
    });
  });
  return { server, sessions };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
{
  const config = readConfig();
  const { server, sessions } = createPortal(config);
  server.listen(config.port, config.host, () => console.log(`portal: listening on http://${config.host}:${config.port}`));
  const stop = (): void =>
  {
    server.close();
    void sessions.closeAll().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
