import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';

export class HttpError extends Error
{
  constructor(readonly status: number, message: string, readonly code?: string)
  {
    super(message);
  }
}

// The browser part loads only its own files. Svelte and ECharts set style attributes, so the
// styles allow inline values. Scripts do not.
const securityHeaders: Record<string, string> = {
  'Content-Security-Policy': 'default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob:; font-src \'self\'; connect-src \'self\'; object-src \'none\'; frame-ancestors \'none\'; base-uri \'none\'; form-action \'self\'',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void
{
  const text = JSON.stringify(body);
  response.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  response.end(text);
}

const maximumBody = 1024 * 1024;

// A change request must come from the portal itself: a JSON body, and an Origin header with
// the host of the request. A TLS proxy must thus pass the Host header of the browser, for
// example nginx with "proxy_set_header Host $http_host" ($host drops the port). With the
// SameSite=Strict cookie, this stops cross-site requests (RFC 0051).
export async function readJson(request: IncomingMessage): Promise<Record<string, unknown>>
{
  const origin = request.headers.origin;
  const host = request.headers.host;
  let originHost: string | undefined;
  try
  {
    originHost = origin === undefined ? undefined : new URL(origin).host;
  }
  catch
  {
    originHost = undefined;
  }
  if (!host || originHost !== host) throw new HttpError(403, 'the request does not come from the portal');
  if (!/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type'] ?? '')) throw new HttpError(415, 'the request body must be JSON');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>)
  {
    size += chunk.length;
    if (size > maximumBody) throw new HttpError(413, 'the request body is larger than 1 MiB');
    chunks.push(chunk);
  }
  let value: unknown;
  try
  {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  catch
  {
    throw new HttpError(400, 'the request body is not valid JSON');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'the request body must be a JSON object');
  return value as Record<string, unknown>;
}

export function parseCookies(header: string | undefined): Map<string, string>
{
  const cookies = new Map<string, string>();
  for (const part of (header ?? '').split(';'))
  {
    const index = part.indexOf('=');
    if (index > 0) cookies.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return cookies;
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

// The static files of the browser part. Each other path gets index.html, because the browser
// part has its own routes.
export async function sendStatic(response: ServerResponse, root: string, path: string): Promise<void>
{
  let file = resolve(root, `.${decodeURIComponent(path)}`);
  if (file !== root && !file.startsWith(root + sep)) throw new HttpError(404, 'not found');
  let found = await stat(file).catch(() => null);
  if (!found?.isFile() || !(extname(file) in contentTypes))
  {
    file = resolve(root, 'index.html');
    found = await stat(file).catch(() => null);
    if (!found?.isFile()) throw new HttpError(404, 'the browser part is not built: run make portal');
  }
  // Vite puts a hash in the name of each file in assets/, so these files never change.
  const cache = file.startsWith(resolve(root, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache';
  response.writeHead(200, { ...securityHeaders, 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream', 'Content-Length': String(found.size), 'Cache-Control': cache });
  // pipeline closes the file when the client goes away, and keeps a read error from stopping
  // the server.
  pipeline(createReadStream(file), response, error =>
  {
    if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(`portal: ${file} failed: ${error.message}`);
  });
}
