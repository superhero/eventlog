import { Buffer } from 'node:buffer';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import type { Queryable } from './routines.js';
import { query } from './serial.js';

// Login administration (RFC 0051). Logins belong to the cluster, so these functions run
// CREATE ROLE, GRANT, REVOKE and DROP ROLE as the caller. PostgreSQL decides: a login with
// CREATEROLE grants only the roles that it holds with the ADMIN option. A login with
// CREATEROLE must never connect to the event database, because a structure event can run code
// with the rights of the connected role (RFC 0049). Call these functions on a connection to
// another database of the cluster. Only changeOwnPassword and currentPermissionRoles run on the
// event database.

// The permission roles of sql/0-roles.sql (ADR C04). owner_log is not a permission role.
export const permissionRoles = [
  'deriver_log', 'indexer_log', 'limiter_consumer_group', 'pacer_consumer_group', 'publisher_log', 'reader_aggregate',
  'reader_consumer_queue', 'reader_log', 'reader_statistics', 'reader_structure', 'scheduler_log', 'writer_log', 'writer_profile', 'writer_setting',
] as const;

export type PermissionRole = typeof permissionRoles[number];

export interface Login
{
  login: string;
  // The permission roles whose rights the login has.
  roles: PermissionRole[];
}

// Lowercase, so the name needs no quotes in SQL and has one spelling.
const loginPattern = /^[a-z][a-z0-9_]{0,62}$/u;

function checkReserved(login: string): void
{
  if (login === 'owner_log' || login.startsWith('pg_') || (permissionRoles as readonly string[]).includes(login)) throw new Error(`login "${login}" is a reserved name`);
}

// A new login gets a name without quotes.
function checkNewLogin(login: string): string
{
  if (!loginPattern.test(login)) throw new Error(`login "${login}" must be 1 to 63 lowercase letters, digits or "_", and start with a letter`);
  checkReserved(login);
  return `"${login}"`;
}

// A login that exists can have another name, for example one with capitals that a login
// outside the portal made. The name is quoted as an identifier.
function checkLogin(login: string): string
{
  if (!login || Buffer.byteLength(login, 'utf8') > 63 || login.includes('\0')) throw new Error(`login "${login}" is not a name of PostgreSQL`);
  checkReserved(login);
  return `"${login.replaceAll('"', '""')}"`;
}

function checkRole(role: string): string
{
  if (!(permissionRoles as readonly string[]).includes(role)) throw new Error(`"${role}" is not a permission role`);
  return role;
}

// A SCRAM-SHA-256 verifier, as PostgreSQL stores it (RFC 5803). PostgreSQL takes a verifier in
// place of a password, so the password is not in the statement and not in a server log. The
// password is not normalized with SASLprep, so use ASCII passwords, as the portal generates.
export function scramVerifier(password: string, iterations = 4096): string
{
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

// The verifier has only base64 characters, "$" and ":", so it needs no escape in a literal.
// The verifier skips SASLprep, so a password with other characters than printable ASCII could
// work here and fail in libpq.
function passwordLiteral(password: string): string
{
  if (!/^[\x21-\x7e]{32,}$/u.test(password)) throw new Error('a password must be at least 32 printable ASCII characters, without spaces');
  return `'${scramVerifier(password)}'`;
}

// The logins that can sign in, without the superusers and the owner. The roles are the
// memberships that give rights, with INHERIT or with SET (SET ROLE). An ADMIN-only
// membership of an administrator does not count. Since PostgreSQL 16, each grantor has its
// own membership row, so a role can show more than once without DISTINCT.
export async function listLogins(db: Queryable): Promise<Login[]>
{
  const result = await query<{ login: string; roles: PermissionRole[] }>(db, `SELECT r.rolname AS login,
      ARRAY (SELECT DISTINCT g.rolname::TEXT FROM pg_catalog.pg_auth_members AS m JOIN pg_catalog.pg_roles AS g ON g.oid = m.roleid
        WHERE m.member = r.oid AND (m.inherit_option OR m.set_option) AND g.rolname = ANY ($1::TEXT[]) ORDER BY 1) AS roles
    FROM pg_catalog.pg_roles AS r
    WHERE r.rolcanlogin AND NOT r.rolsuper AND r.rolname <> 'owner_log' AND r.rolname !~ '^pg_'
    ORDER BY r.rolname`, [[...permissionRoles]]);
  return result.rows;
}

export async function createLogin(db: Queryable, login: { login: string; password: string; roles: string[] }): Promise<void>
{
  const roles = login.roles.map(checkRole);
  await query(db, `CREATE ROLE ${checkNewLogin(login.login)} LOGIN PASSWORD ${passwordLiteral(login.password)}${roles.length ? ` IN ROLE ${roles.join(', ')}` : ''}`);
}

export async function setLoginPassword(db: Queryable, login: string, password: string): Promise<void>
{
  await query(db, `ALTER ROLE ${checkLogin(login)} PASSWORD ${passwordLiteral(password)}`);
}

export async function grantPermissionRole(db: Queryable, login: string, role: string): Promise<void>
{
  await query(db, `GRANT ${checkRole(role)} TO ${checkLogin(login)}`);
}

// Since PostgreSQL 16, REVOKE removes only the grant of the caller, or of a role whose rights
// the caller has. Another grant stays, and PostgreSQL gives only a warning. Thus the function
// checks the membership after the revoke.
export async function revokePermissionRole(db: Queryable, login: string, role: string): Promise<void>
{
  await query(db, `REVOKE ${checkRole(role)} FROM ${checkLogin(login)}`);
  const left = await query<{ grantor: string }>(db, `SELECT g.rolname AS grantor FROM pg_catalog.pg_auth_members AS m
      JOIN pg_catalog.pg_roles AS r ON r.oid = m.roleid JOIN pg_catalog.pg_roles AS u ON u.oid = m.member JOIN pg_catalog.pg_roles AS g ON g.oid = m.grantor
    WHERE r.rolname = $1 AND u.rolname = $2 AND (m.inherit_option OR m.set_option) ORDER BY g.rolname`, [role, login]);
  if (left.rows.length) throw new Error(`${login} keeps ${role}, because ${left.rows.map(row => row.grantor).join(', ')} granted it: that grantor must revoke it`);
}

export async function removeLogin(db: Queryable, login: string): Promise<void>
{
  await query(db, `DROP ROLE ${checkLogin(login)}`);
}

// Each login can change its own password, also on the event database.
export async function changeOwnPassword(db: Queryable, password: string): Promise<void>
{
  await query(db, `ALTER ROLE CURRENT_USER PASSWORD ${passwordLiteral(password)}`);
}

// The permission roles whose rights the caller has, for example to hide what it cannot do.
export async function currentPermissionRoles(db: Queryable): Promise<PermissionRole[]>
{
  const result = await query<{ role: PermissionRole }>(db, `SELECT g.rolname AS role FROM pg_catalog.pg_roles AS g
    WHERE g.rolname = ANY ($1::TEXT[]) AND pg_catalog.pg_has_role(CURRENT_USER, g.oid, 'USAGE') ORDER BY g.rolname`, [[...permissionRoles]]);
  return result.rows.map(row => row.role);
}
