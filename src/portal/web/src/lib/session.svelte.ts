// The signed-in login, its kind of session and its permission roles (RFC 0051).

export interface SessionInfo
{
  login: string;
  kind: 'event' | 'logins';
  roles: string[];
}

export const session = $state<{ current: SessionInfo | null; loaded: boolean }>({ current: null, loaded: false });

// True when the login has one of the roles. The database still decides: the browser part only
// hides what the login cannot do.
export function can(...roles: string[]): boolean
{
  return roles.some(role => session.current?.roles.includes(role) ?? false);
}

export const canWriteLog = (): boolean => can('writer_log', 'publisher_log');
