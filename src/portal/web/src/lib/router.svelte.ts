// The routes of the browser part are paths. The server part returns index.html for each of
// them, so a reload keeps the screen.

export const routes = ['/overview', '/aggregates', '/consumers', '/dead-letters', '/projections', '/logins', '/profile', '/timeline'] as const;

export type Route = typeof routes[number];

function read(): { path: Route | '/'; query: URLSearchParams }
{
  const path = (routes as readonly string[]).includes(location.pathname) ? location.pathname as Route : '/';
  return { path, query: new URLSearchParams(location.search) };
}

export const router = $state(read());

export function navigate(path: string, replace = false): void
{
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  Object.assign(router, read());
}

addEventListener('popstate', () => Object.assign(router, read()));

export function timelinePath(aggregate: string, root: string): string
{
  return `/timeline?${new URLSearchParams({ aggregate, root })}`;
}
