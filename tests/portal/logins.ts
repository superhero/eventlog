// The logins of the portal tests. Each password is "qa-only". The administrator has CREATEROLE
// and the ADMIN option on the permission roles, without their rights (RFC 0051).
export const permissionRoles = [
  'deriver_log', 'indexer_log', 'limiter_consumer_group', 'pacer_consumer_group', 'publisher_log', 'reader_aggregate',
  'reader_consumer_queue', 'reader_log', 'reader_statistics', 'reader_structure', 'scheduler_log', 'writer_log', 'writer_profile', 'writer_setting',
];

export const logins = {
  admin: { name: 'portal_admin', roles: [] as string[] },
  operator: { name: 'portal_operator', roles: permissionRoles },
  reader: { name: 'portal_reader', roles: ['reader_log'] },
  setup: { name: 'portal_setup', roles: [] as string[] },
  member: { name: 'portal_member', roles: ['reader_log'] },
  monitor: { name: 'portal_monitor', roles: ['reader_log'] },
} as const;

export type PortalLogin = keyof typeof logins;

// The statements that create the logins, run as the setup administrator.
export function loginStatements(): string[]
{
  return [
    // Only the permission roles give CONNECT on the event database. The administrator has
    // them with ADMIN only, without their rights, so each of its connections there fails.
    'REVOKE CONNECT ON DATABASE eventlog FROM PUBLIC',
    `GRANT CONNECT ON DATABASE eventlog TO ${permissionRoles.join(', ')}`,
    'CREATE ROLE portal_admin LOGIN CREATEROLE PASSWORD \'qa-only\'',
    `GRANT ${permissionRoles.join(', ')} TO portal_admin WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`,
    `CREATE ROLE portal_operator LOGIN PASSWORD 'qa-only' IN ROLE ${permissionRoles.join(', ')}`,
    'CREATE ROLE portal_reader LOGIN PASSWORD \'qa-only\' IN ROLE reader_log',
    // As the setup administrator on Amazon RDS: no superuser, CREATEROLE and SET on the owner.
    'CREATE ROLE portal_setup LOGIN CREATEROLE PASSWORD \'qa-only\'',
    'GRANT owner_log TO portal_setup WITH INHERIT FALSE, SET TRUE',
    // A login without attributes that is a member of a role with CREATEROLE.
    'CREATE ROLE portal_creators NOLOGIN CREATEROLE',
    'CREATE ROLE portal_member LOGIN PASSWORD \'qa-only\' IN ROLE reader_log, portal_creators',
    // A monitoring login: pg_monitor shows the queries of the whole instance (RFC 0049).
    'CREATE ROLE portal_monitor LOGIN PASSWORD \'qa-only\' IN ROLE reader_log, pg_monitor',
  ];
}
