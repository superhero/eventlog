import { resolve } from 'node:path';
import type { ConnectionOptions } from 'node:tls';
import { loadSettings, sslOptions, urlTarget } from '../../config/settings.js';

// The configuration comes from the settings (RFC 0058): the EVENTLOG_PG_* and EVENTLOG_PORTAL_*
// variables, then the config file of EVENTLOG_ENV, then the defaults. The image has no config
// file, so it uses the variables and the defaults. The image holds no login and no password: a
// user signs in with a database login.
//
// node-postgres does not read a root certificate, and it gives each TLS mode other than disable
// the checks of verify-full. Thus pg.sslmode and pg.sslrootcert have the meaning of libpq
// (sslOptions). Amazon RDS needs its root certificate in pg.sslrootcert for verify-ca and
// verify-full.
export interface Config
{
  host: string;
  port: number;
  // The PostgreSQL server.
  databaseHost: string;
  databasePort: number;
  // The database of the login administration. A login with CREATEROLE connects only there.
  loginsDatabase: string;
  // The event database.
  eventDatabase: string;
  // Only make portal-up sets it, for local HTTP without TLS.
  insecureCookie: boolean;
  webRoot: string;
  // false: no TLS.
  ssl: ConnectionOptions | false;
}

// Only the keys of the portal and of the connection. pg.url is read for its host, port and
// database only: the portal never uses a login or a password of the settings, because each user
// signs in with a database login.
const connectionKeys = ['pg.host', 'pg.port', 'pg.database', 'pg.url', 'pg.sslmode', 'pg.sslrootcert'];

export function readConfig(environment: NodeJS.ProcessEnv = process.env, root = process.cwd()): Config
{
  // The environment selects the config file too, so a test that gives its own variables reads
  // no config file of the developer.
  // The loader reads EVENTLOG_ENV from this environment. With no EVENTLOG_ENV, as in the portal
  // image, x-local-default does not apply, so the TLS mode stays prefer (RFC 0058, review round 3).
  const { values } = loadSettings({ environment, root, select: ({ key }) => key.startsWith('portal.') || connectionKeys.includes(key) });
  const url = values['pg.url'];
  const target = typeof url === 'string'
    ? urlTarget(url)
    : { host: values['pg.host'] as string, port: values['pg.port'] as number, database: values['pg.database'] as string };
  const eventDatabase = target.database;
  const loginsDatabase = values['portal.logins_database'] as string;
  if (loginsDatabase === eventDatabase) throw new Error('portal.logins_database must not be the event database (RFC 0051)');
  const webRoot = values['portal.web_root'] as string | null;
  return {
    host: values['portal.host'] as string,
    port: values['portal.port'] as number,
    databaseHost: target.host,
    databasePort: target.port,
    loginsDatabase,
    eventDatabase,
    insecureCookie: values['portal.insecure_cookie'] as boolean,
    webRoot: resolve(webRoot ?? resolve(import.meta.dirname, 'web')),
    ssl: sslOptions(values['pg.sslmode'] ?? null, values['pg.sslrootcert'] ?? null),
  };
}
