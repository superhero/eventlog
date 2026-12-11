// Calls of the JSON API of the server part. A change request is a POST with a JSON body. The
// browser sends the Origin header itself, and the server checks it (RFC 0051).

export class ApiError extends Error
{
  constructor(message: string, readonly status: number, readonly code?: string)
  {
    super(message);
  }
}

// The server part ends a session at sign-out or at a restart. Then each call returns 401, and
// the app shows the sign-in.
let onSignedOut: () => void = () => undefined;

export function whenSignedOut(handler: () => void): void
{
  onSignedOut = handler;
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T>
{
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    ...body === undefined ? {} : { body: JSON.stringify(body) },
  });
  const value = await response.json().catch(() => ({ error: `the server returned ${response.status}` })) as { error?: string; code?: string };
  if (!response.ok)
  {
    if (response.status === 401 && path !== '/api/sign-in') onSignedOut();
    throw new ApiError(value.error ?? `the server returned ${response.status}`, response.status, value.code);
  }
  return value as T;
}

export const get = <T>(path: string, query: Record<string, string | number | boolean | undefined> = {}): Promise<T> =>
{
  const parameters = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) if (value !== undefined && value !== '') parameters.set(name, String(value));
  const text = parameters.toString();
  return call<T>('GET', text ? `${path}?${text}` : path);
};

export const post = <T = Record<string, never>>(path: string, body: unknown = {}): Promise<T> => call<T>('POST', path, body);

export const message = (error: unknown): string => error instanceof Error ? error.message : String(error);
