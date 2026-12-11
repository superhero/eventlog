import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { currentPermissionRoles, type PermissionRole } from '../../sdk/index.js';
import type { Config } from './config.js';
import { SignInLimit } from './limit.js';

// An event session works on the event database. A logins session belongs to a login with
// CREATEROLE: it works only on the logins database, and never connects to the event database
// (RFC 0051, RFC 0049).
export type SessionKind = 'event' | 'logins';

export interface Session
{
  id: string;
  login: string;
  kind: SessionKind;
  roles: PermissionRole[];
  pool: pg.Pool;
}

// Each refused sign-in gets the same answer, so the answer does not tell an anonymous client
// that a password is correct. The server log has the reason.
export const signInFailed = 'the sign-in failed: the login or the password is wrong, or the portal does not permit this login';

export class SignInError extends Error
{
  constructor(message: string, readonly status: number)
  {
    super(message);
  }
}

function newPool(config: Config, database: string, login: string, password: string): pg.Pool
{
  const pool = new pg.Pool({ host: config.databaseHost, port: config.databasePort, database, user: login, password, ssl: config.ssl, max: 4, idleTimeoutMillis: 60_000, application_name: 'eventlog-portal' });
  // An idle connection that the server closes emits an error on the pool. Without a handler,
  // the error would stop the process.
  pool.on('error', error => console.error(`portal: idle connection of ${login} failed: ${error.message}`));
  return pool;
}

// Opens one connection with the credentials, and closes it. A failed connection is a failed
// sign-in. Its answer has one fixed message, and the server log has the error of PostgreSQL.
async function connectOnce<T>(config: Config, database: string, login: string, password: string, read: (client: pg.Client) => Promise<T>): Promise<T>
{
  const client = new pg.Client({ host: config.databaseHost, port: config.databasePort, database, user: login, password, ssl: config.ssl, application_name: 'eventlog-portal' });
  client.on('error', () => undefined);
  try
  {
    await client.connect();
  }
  catch (error)
  {
    await client.end().catch(() => undefined);
    // Class 28 is a wrong login or password, and 42501 a login without CONNECT: a failed
    // sign-in. PostgreSQL can raise too many connections (53300) and a closed database (55000)
    // after the password check, for example at the CONNECTION LIMIT of the login. Thus they
    // get the same answer and count in the limit too, so neither the answer nor the limit
    // tells that a password is correct. Another error, for example a restart (57P03), gives
    // 503. A network error names the address of the database, so the user gets a fixed message.
    // Many 53300 errors come after the password check, for example the CONNECTION LIMIT of
    // the login or of the database. Only "too many clients" of the whole server comes before
    // it (InitProcess, or BackendInitialize in the postmaster), so it tells nothing about the
    // password: it gives 503. The portal supports PostgreSQL 17 and 18 only. Each
    // other 53300 counts, so an unknown case is safe. A missing database (3D000) also comes
    // after the password check.
    const { code, routine } = (error ?? {}) as { code?: unknown; routine?: unknown };
    const beforePassword = code === '53300' && (routine === 'InitProcess' || routine === 'BackendInitialize');
    if (typeof code === 'string' && !beforePassword && (code.startsWith('28') || code === '42501' || code === '53300' || code === '55000' || code === '3D000'))
    {
      console.error(`portal: a connection of ${login} failed: ${(error as Error).message}`);
      throw new SignInError(signInFailed, 401);
    }
    console.error('portal: the database is not available:', error);
    throw new SignInError('the database is not available', 503);
  }
  try
  {
    return await read(client);
  }
  catch (error)
  {
    // After the authentication, each error gets the answer of a refused sign-in. Else the
    // answer would tell an anonymous client that the password is correct.
    console.error(`portal: the sign-in check of ${login} failed: ${(error as Error).message}`);
    throw new SignInError(signInFailed, 401);
  }
  finally
  {
    await client.end().catch(() => undefined);
  }
}

interface Attributes
{
  rolsuper: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
  canlogin: boolean;
  createdatabase: boolean;
  reaches: string | null;
}

// A routine that a deriver plants runs with the rights of the portal login (RFC 0049). Thus
// the portal refuses a login with rights over the cluster or the log: CREATEDB, REPLICATION,
// BYPASSRLS or CREATE on the event database, itself or through a role that it can reach. It
// also refuses a login that can reach a superuser, the owner of the log, a role with
// CREATEROLE other than itself, a predefined role that reads or writes all data or the
// server, shows the queries of the instance or stops sessions, and the RDS roles (RFC 0051). The setup
// administrator has SET on owner_log, so it cannot sign in.
async function readAttributes(db: pg.Client | pg.Pool, login: string, eventDatabase: string): Promise<Attributes | null>
{
  // For an event login, MEMBER also counts a membership with ADMIN only, because ADMIN lets a
  // login grant itself SET. A login with CREATEROLE gets ADMIN on each login that it creates,
  // and works only on the logins database, where no deriver code runs. Thus for such a login
  // only the memberships with SET or INHERIT count, and a member role with CREATEROLE is no
  // refusal. CREATE on the event database also refuses a login, because owner_log does not
  // have it (RFC 0049).
  const result = await db.query<Attributes>(`SELECT r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls,
      r.rolcanlogin AND (r.rolvaliduntil IS NULL OR r.rolvaliduntil > pg_catalog.now()) AS canlogin,
      pg_catalog.has_database_privilege(r.oid, $2, 'CREATE') AS createdatabase,
      (SELECT g.rolname FROM pg_catalog.pg_roles AS g
        WHERE g.oid <> r.oid
          AND CASE WHEN r.rolcreaterole THEN pg_catalog.pg_has_role(r.oid, g.oid, 'SET') OR pg_catalog.pg_has_role(r.oid, g.oid, 'USAGE')
            ELSE pg_catalog.pg_has_role(r.oid, g.oid, 'MEMBER') END
          AND (g.rolsuper OR (g.rolcreaterole AND NOT r.rolcreaterole) OR g.rolcreatedb OR g.rolreplication OR g.rolbypassrls
            OR pg_catalog.has_database_privilege(g.oid, $2, 'CREATE')
            OR g.rolname IN ('owner_log', 'pg_execute_server_program', 'pg_maintain', 'pg_monitor', 'pg_read_all_data', 'pg_read_all_stats', 'pg_read_server_files', 'pg_signal_backend', 'pg_write_all_data', 'pg_write_server_files')
            OR g.rolname IN ('rds_password', 'rds_replication', 'rds_superuser'))
        ORDER BY g.rolname LIMIT 1) AS reaches
    FROM pg_catalog.pg_roles AS r WHERE r.rolname = $1`, [login, eventDatabase]);
  return result.rows[0] ?? null;
}

function refusal(attributes: Attributes | null): string | null
{
  if (!attributes) return 'the login does not exist';
  // PostgreSQL checks NOLOGIN and VALID UNTIL only at a new connection, and the pool keeps its
  // connections while the session is active.
  if (!attributes.canlogin) return 'the login cannot log in, or it expired';
  if (attributes.rolsuper) return 'a superuser cannot sign in to the portal';
  if (attributes.rolcreatedb || attributes.rolreplication || attributes.rolbypassrls) return 'a login with CREATEDB, REPLICATION or BYPASSRLS cannot sign in to the portal';
  if (attributes.createdatabase) return 'a login with CREATE on the event database cannot sign in to the portal';
  if (attributes.reaches) return `the login is a member of ${attributes.reaches}, which has more rights than the portal permits`;
  return null;
}

export class Sessions
{
  private readonly sessions = new Map<string, Session>();
  readonly limit = new SignInLimit();

  constructor(private readonly config: Config)
  {
  }

  get(id: string | undefined): Session | undefined
  {
    return id === undefined ? undefined : this.sessions.get(id);
  }

  // The attributes come from the logins database first. Thus a login with CREATEROLE never
  // connects to the event database, not even for the check.
  async signIn(login: string, password: string): Promise<Session>
  {
    const attributes = await connectOnce(this.config, this.config.loginsDatabase, login, password, client => readAttributes(client, login, this.config.eventDatabase));
    const refused = refusal(attributes);
    if (refused)
    {
      console.error(`portal: the sign-in of ${login} is refused: ${refused}`);
      throw new SignInError(signInFailed, 401);
    }
    const kind: SessionKind = attributes?.rolcreaterole ? 'logins' : 'event';
    const database = kind === 'logins' ? this.config.loginsDatabase : this.config.eventDatabase;
    // The first connection proved the password. Thus each failure of the second one gets the
    // answer of a refused sign-in, else a 503 would tell that the password is correct.
    const roles = kind === 'logins' ? [] : await connectOnce(this.config, database, login, password, client => currentPermissionRoles(client)).catch((error: unknown) =>
    {
      if (error instanceof SignInError && error.status === 503) throw new SignInError(signInFailed, 401);
      throw error;
    });
    const session: Session = { id: randomBytes(32).toString('base64url'), login, kind, roles, pool: newPool(this.config, database, login, password) };
    this.sessions.set(session.id, session);
    return session;
  }

  // The rights of a login can change after its sign-in. Before each request, the server reads
  // the attributes and the permission roles again on the pool of the session. It ends the session when the login now
  // has rights that the portal refuses, when its kind changed, or when its password or the
  // login itself is gone (SQLSTATE 28P01 or 28000). Thus a login that got CREATEROLE stops
  // using the event database at its next request.
  async verify(session: Session): Promise<void>
  {
    let attributes: Attributes | null;
    try
    {
      attributes = await readAttributes(session.pool, session.login, this.config.eventDatabase);
      // The permission roles can change too. The menu and the parts follow them.
      if (session.kind === 'event' && attributes) session.roles = await currentPermissionRoles(session.pool);
    }
    catch (error)
    {
      // 28P01 and 28000: the password or the login is gone at a new connection. 42704: an
      // open connection of a removed login.
      const code = (error as { code?: unknown } | null)?.code;
      if (code === '28P01' || code === '28000' || code === '42704')
      {
        await this.signOut(session.id);
        throw new SignInError('the session ended: sign in again', 401);
      }
      throw error;
    }
    const refused = refusal(attributes) ?? (attributes?.rolcreaterole !== (session.kind === 'logins') ? 'the attributes of the login changed' : null);
    if (refused)
    {
      await this.signOut(session.id);
      throw new SignInError(`the session ended: ${refused}`, 401);
    }
  }

  // Checks the current password with a new connection. A wrong password is an error of the
  // request, not the end of the session, and it counts in the sign-in limit, so a stolen
  // session cannot guess the password fast.
  async checkPassword(session: Session, password: string, address: string): Promise<void>
  {
    const database = session.kind === 'logins' ? this.config.loginsDatabase : this.config.eventDatabase;
    const release = this.limit.begin(`${address} ${session.login}`);
    try
    {
      await connectOnce(this.config, database, session.login, password, async () => undefined);
      release();
    }
    catch (error)
    {
      // Too many connections of the login also gives 401, so the message names both causes.
      if (error instanceof SignInError && error.status === 401) throw new SignInError('the current password is not correct, or the login has no free connection: try again', 403);
      release();
      throw error;
    }
  }

  async replacePassword(session: Session, password: string): Promise<void>
  {
    const database = session.kind === 'logins' ? this.config.loginsDatabase : this.config.eventDatabase;
    const old = session.pool;
    session.pool = newPool(this.config, database, session.login, password);
    await old.end().catch(() => undefined);
  }

  async signOut(id: string): Promise<void>
  {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    await session.pool.end().catch(() => undefined);
  }

  async closeAll(): Promise<void>
  {
    await Promise.all([...this.sessions.keys()].map(id => this.signOut(id)));
  }
}
